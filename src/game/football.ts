import * as THREE from "three";
import { Actor } from "./actors";
import type { GameAudio } from "./audio";
import { angleDiff, canvasTexture, clamp, dist2d } from "./util";
import { PITCH, type World } from "./world";

interface Player {
  actor: Actor;
  x: number;
  z: number;
  home: [number, number];
  cool: number;
}

export type MatchMode = "free" | "training" | "match";

export class Football {
  ball: THREE.Mesh;
  pos = new THREE.Vector3(PITCH.x, 0, PITCH.z);
  vel = new THREE.Vector3();
  mode: MatchMode = "free";
  us = 0;
  them = 0;
  private keeper: Player;
  private defenders: Player[] = [];
  private mates: Player[] = [];
  private noDribble = 0;
  private resetIn = -1;
  private pending: { t: number; v: THREE.Vector3 } | null = null;
  onGoal: (ours: boolean) => void = () => {};
  onSave: () => void = () => {};

  constructor(private scene: THREE.Scene, private world: World, private audio: GameAudio) {
    const tex = canvasTexture(256, 128, (g) => {
      g.fillStyle = "#f4f1ea";
      g.fillRect(0, 0, 256, 128);
      g.fillStyle = "#1d1d1f";
      for (let row = 0; row < 3; row++)
        for (let i = 0; i < 6; i++) {
          const x = i * 43 + (row % 2) * 21 + 10;
          const y = 22 + row * 42;
          g.beginPath();
          for (let k = 0; k < 5; k++) g.lineTo(x + Math.cos((k / 5) * 6.283) * 11, y + Math.sin((k / 5) * 6.283) * 11);
          g.fill();
        }
    });
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(0.13, 24, 16), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.45 }));
    this.ball.castShadow = true;
    scene.add(this.ball);
    this.keeper = this.make("player3", PITCH.x + PITCH.hx - 0.8, PITCH.z);
    this.kickoff();
  }

  private make(id: "player2" | "player3", x: number, z: number): Player {
    const actor = new Actor(id, this.scene);
    actor.heading = -Math.PI / 2;
    return { actor, x, z, home: [x, z], cool: 0 };
  }

  private setSquad(defenders: number, mates: boolean) {
    [...this.defenders, ...this.mates].forEach((p) => p.actor.dispose());
    this.defenders = [];
    this.mates = [];
    for (let i = 0; i < defenders; i++) this.defenders.push(this.make("player3", PITCH.x + 6 + i * 6, PITCH.z + (i % 2 ? 8 : -8)));
    if (mates) {
      this.mates.push(this.make("player2", PITCH.x - 4, PITCH.z - 11));
      this.mates.push(this.make("player2", PITCH.x - PITCH.hx + 0.8, PITCH.z)); // our keeper
    }
  }

  start(mode: MatchMode) {
    this.mode = mode;
    this.us = 0;
    this.them = 0;
    this.setSquad(mode === "match" ? 2 : 0, mode === "match");
    this.kickoff();
    if (mode !== "free") this.audio.whistle();
  }

  kickoff() {
    this.pos.set(PITCH.x + (this.mode === "training" ? 8 : 0), 0, PITCH.z + (this.mode === "training" ? (Math.random() - 0.5) * 12 : 0));
    this.pos.y = this.world.H(this.pos.x, this.pos.z) + 0.3;
    this.vel.set(0, 0, 0);
    this.pending = null;
    this.resetIn = -1;
    for (const p of [this.keeper, ...this.defenders, ...this.mates]) {
      p.x = p.home[0];
      p.z = p.home[1];
    }
  }

  near(x: number, z: number) {
    return dist2d(x, z, this.pos.x, this.pos.z) < 1.9 && this.pos.y - this.world.H(this.pos.x, this.pos.z) < 1.2;
  }

  /** player releases a shot; aim is a yaw angle */
  shoot(actor: Actor, aim: number, power: number) {
    actor.kickT = 0;
    const p = actor.root.position;
    if (!this.near(p.x, p.z)) return;
    let yaw = aim;
    // gentle aim assist toward the goal corners
    const gx = PITCH.x + (Math.sin(aim) >= 0 ? PITCH.hx : -PITCH.hx);
    const toGoal = Math.atan2(gx - this.pos.x, PITCH.z - this.pos.z);
    const off = angleDiff(toGoal, aim);
    const half = Math.atan2(3.1, Math.abs(gx - this.pos.x) + 0.1);
    if (Math.abs(off) < half + 0.45) yaw = toGoal + clamp(off * 2.2, -half, half);
    const sp = 10 + power * 17;
    this.pending = { t: 0.2, v: new THREE.Vector3(Math.sin(yaw) * sp, 0.8 + power * power * 5.2, Math.cos(yaw) * sp) };
    this.noDribble = 0.7;
  }

  private move(p: Player, tx: number, tz: number, speed: number, dt: number, face?: number) {
    const d = dist2d(p.x, p.z, tx, tz);
    let v = 0;
    if (d > 0.15) {
      v = Math.min(speed, d / dt);
      p.x += ((tx - p.x) / d) * v * dt;
      p.z += ((tz - p.z) / d) * v * dt;
    }
    p.actor.turnTo(face ?? (v > 0.5 ? Math.atan2(tx - p.x, tz - p.z) : Math.atan2(this.pos.x - p.x, this.pos.z - p.z)), dt * 9);
    p.actor.locomote(v);
    p.actor.root.position.set(p.x, this.world.H(p.x, p.z) + 0.12, p.z);
    p.actor.update(dt);
  }

  private keeperAI(k: Player, side: number, skill: number, dt: number) {
    const gx = PITCH.x + side * PITCH.hx;
    let tz = PITCH.z + clamp((this.pos.z - PITCH.z) * 0.22, -1.4, 1.4);
    const toward = this.vel.x * side;
    if (toward > 5) {
      const t = (gx - this.pos.x) / this.vel.x;
      if (t > 0 && t < 0.65) {
        tz = PITCH.z + clamp(this.pos.z + this.vel.z * t - PITCH.z, -3.4, 3.4);
        if (t < 0.4 && Math.abs(tz - k.z) > 0.9 && k.actor.diveT < 0) {
          k.actor.diveT = 0;
          k.actor.diveSide = Math.sign(tz - k.z) * side;
        }
      }
    }
    this.move(k, gx - side * 0.8, tz, k.actor.diveT >= 0 ? skill * 1.4 : skill, dt, (-side * Math.PI) / 2);
    const reach = k.actor.diveT >= 0 ? 0.9 : 0.65;
    const hy = this.pos.y - this.world.H(this.pos.x, this.pos.z);
    if (k.cool <= 0 && dist2d(k.x, k.z, this.pos.x, this.pos.z) < reach && hy < 2.3) {
      k.cool = 0.8;
      this.vel.set(-side * (5 + Math.random() * 5), 2 + Math.random() * 2, (this.pos.z - k.z) * 4 + (Math.random() - 0.5) * 5);
      this.audio.kick(0.7);
      if (toward > 5) this.onSave();
    }
    k.cool -= dt;
  }

  update(dt: number, player: { x: number; z: number; vx: number; vz: number; onFoot: boolean; heading: number }, visible: boolean) {
    this.ball.visible = visible;
    for (const p of [this.keeper, ...this.defenders, ...this.mates]) p.actor.root.visible = visible;
    if (!visible) return;
    const H = this.world.H;
    if (this.resetIn >= 0) {
      this.resetIn -= dt;
      if (this.resetIn < 0) this.kickoff();
    }
    this.noDribble -= dt;
    if (this.pending && (this.pending.t -= dt) <= 0) {
      this.vel.copy(this.pending.v);
      this.audio.kick(1);
      this.pending = null;
    }
    // dribbling
    const ground = H(this.pos.x, this.pos.z) + 0.25;
    const pd = dist2d(player.x, player.z, this.pos.x, this.pos.z);
    if (player.onFoot && this.noDribble <= 0 && pd < 0.85 && this.pos.y < ground + 0.6) {
      const sp = Math.hypot(player.vx, player.vz);
      if (sp > 0.4) {
        const tx = player.x + Math.sin(player.heading) * 0.75;
        const tz = player.z + Math.cos(player.heading) * 0.75;
        this.vel.x = player.vx + (tx - this.pos.x) * 6;
        this.vel.z = player.vz + (tz - this.pos.z) * 6;
      } else {
        this.vel.x *= 0.85;
        this.vel.z *= 0.85;
      }
    }
    // physics
    this.vel.y -= 9.8 * dt;
    const prevX = this.pos.x;
    this.pos.addScaledVector(this.vel, dt);
    const g = H(this.pos.x, this.pos.z) + 0.25;
    if (this.pos.y <= g) {
      this.pos.y = g;
      this.vel.y = this.vel.y < -1.2 ? -this.vel.y * 0.55 : 0;
      const f = Math.exp(-0.85 * dt);
      this.vel.x *= f;
      this.vel.z *= f;
    }
    const hy = this.pos.y - g;
    for (const side of [-1, 1]) {
      const gx = PITCH.x + side * PITCH.hx;
      for (const pz of [PITCH.z - 3.7, PITCH.z + 3.7]) {
        const d = dist2d(gx, pz, this.pos.x, this.pos.z);
        if (d < 0.2 && hy < 2.5) {
          this.vel.x *= -0.6;
          this.vel.z += ((this.pos.z - pz) / (d || 1)) * 4;
          this.pos.x = prevX;
          this.audio.play("thud", 0.8, 1.6);
        }
      }
      const crossed = side > 0 ? prevX <= gx && this.pos.x > gx : prevX >= gx && this.pos.x < gx;
      if (crossed && Math.abs(this.pos.z - PITCH.z) < 3.65 && hy < 2.4 && this.resetIn < 0) {
        this.resetIn = 3;
        const ours = side > 0;
        if (ours) this.us++;
        else this.them++;
        this.audio.play(ours ? "cheer" : "crowd", ours ? 0.9 : 0.5);
        this.audio.whistle();
        this.onGoal(ours);
      }
      // net catches the ball
      if (this.resetIn >= 0 && (this.pos.x - gx) * side > 1.8) {
        this.pos.x = gx + side * 1.8;
        this.vel.multiplyScalar(0.2);
      }
    }
    if (this.resetIn < 0) {
      for (const [axis, c, lim] of [["x", PITCH.x, PITCH.hx + 3], ["z", PITCH.z, PITCH.hz + 3]] as const)
        if (Math.abs(this.pos[axis] - c) > lim) {
          this.pos[axis] = c + Math.sign(this.pos[axis] - c) * lim;
          this.vel[axis] *= -0.6;
        }
    }
    // other players
    const live = this.resetIn < 0;
    this.keeperAI(this.keeper, 1, this.mode === "match" ? 1.7 : 1.3, dt);
    if (this.mates[1]) this.keeperAI(this.mates[1], -1, 2.8, dt);
    this.defenders.forEach((d, i) => {
      d.cool -= dt;
      const chase = live && d.cool <= 0 && (i === 0 || this.pos.x > PITCH.x - 4);
      const tx = chase ? clamp(this.pos.x, PITCH.x - PITCH.hx + 4, PITCH.x + PITCH.hx - 3) : d.home[0];
      const tz = chase ? this.pos.z : d.home[1];
      this.move(d, tx, tz, 3.3 + i * 0.3, dt);
      if (live && d.cool <= 0 && dist2d(d.x, d.z, this.pos.x, this.pos.z) < 0.8 && hy < 0.8) {
        d.cool = 2.2;
        d.actor.kickT = 0;
        const a = Math.atan2(PITCH.x - PITCH.hx - this.pos.x, PITCH.z - this.pos.z) + (Math.random() - 0.5) * 0.35;
        this.vel.set(Math.sin(a) * 15, 2, Math.cos(a) * 15);
        this.noDribble = 0.5;
        this.audio.kick(0.8);
      }
    });
    const mate = this.mates[0];
    if (mate) {
      mate.cool -= dt;
      const chase = live && mate.cool <= 0 && this.pos.x < PITCH.x + 2;
      this.move(mate, chase ? this.pos.x : clamp(this.pos.x + 8, PITCH.x - 8, PITCH.x + 22), chase ? this.pos.z : PITCH.z + (this.pos.z > PITCH.z ? -9 : 9), 3.5, dt);
      if (live && mate.cool <= 0 && dist2d(mate.x, mate.z, this.pos.x, this.pos.z) < 0.85 && hy < 0.8) {
        mate.cool = 2.5;
        mate.actor.kickT = 0;
        // pass to Osama
        const a = Math.atan2(player.x - this.pos.x, player.z - this.pos.z);
        const s = clamp(pd * 0.9, 6, 17);
        this.vel.set(Math.sin(a) * s, 1.5, Math.cos(a) * s);
        this.audio.kick(0.7);
      }
    }
    this.ball.position.copy(this.pos);
    this.ball.position.y -= 0.0;
    this.ball.rotation.x += this.vel.z * dt * 6;
    this.ball.rotation.z -= this.vel.x * dt * 6;
  }
}
