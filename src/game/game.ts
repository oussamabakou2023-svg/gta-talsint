import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { Actor, loadActors, ANIMS, CHARS, type CharId } from "./actors";
import { GameAudio, lineInfo, type LineId } from "./audio";
import { Football } from "./football";
import { RoadGraph, type Node } from "./roads";
import { Car, type CarKind } from "./vehicles";
import { buildWorld, HOME, PITCH, ROAD_W, type MapData, type World } from "./world";
import { angleDiff, clamp, dist2d, lerp } from "./util";
import { MISSIONS } from "./missions";

export type Phase = "title" | "cinematic" | "play" | "paused";

export interface Hud {
  phase: Phase;
  mission: string;
  objective: string;
  subtitle: { name: string; text: string } | null;
  banner: { title: string; sub: string; kind: "pass" | "fail" | "info" } | null;
  prompt: string;
  money: number;
  wanted: number;
  speed: number | null;
  clock: string;
  zone: string;
  score: { us: number; them: number } | null;
  timer: string;
  charge: number;
  distance: number;
  balls: number;
  fade: boolean;
}

export interface Settings {
  music: number;
  sfx: number;
  voice: number;
  quality: "high" | "medium" | "low";
  sensitivity: number;
}

export const SAVE_KEY = "talsint-save-v1";

interface Waiter {
  done: () => boolean;
  res: () => void;
  rej: (e: unknown) => void;
}
interface Walker {
  actor: Actor;
  a: Node;
  b: Node;
  t: number;
  down: number;
  greeted: number;
}
interface Traffic {
  car: Car;
  a: Node;
  b: Node;
  t: number;
  cruise: number;
}

const up = new THREE.Vector3(0, 1, 0);

export class Game {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(60, 1, 0.2, 9000);
  audio = new GameAudio();
  world!: World;
  data!: MapData;
  graph!: RoadGraph;
  football!: Football;
  private composer!: EffectComposer;
  private bloom!: UnrealBloomPass;
  private baseCars = 0;
  settings: Settings = { music: 0.6, sfx: 0.8, voice: 1, quality: "high", sensitivity: 1 };
  phase: Phase = "title";

  player!: Actor;
  px = HOME.x;
  pz = HOME.z;
  private vx = 0;
  private vz = 0;
  car: Car | null = null;
  parked: Car[] = [];
  private traffic: Traffic[] = [];
  private walkers: Walker[] = [];
  npcs: Actor[] = [];
  police: Car | null = null;
  private policePath: Node[] = [];
  private policeTimer = 0;
  private caught = 0;
  private lost = 0;
  wanted = 0;
  money = 150;
  hour = 9;

  yaw = 0;
  private pitch = 0.22;
  private lastMouse = 0;
  private keys = new Set<string>();
  private pressed = new Set<string>();
  touch = { x: 0, y: 0 };
  private charge = 0;

  time = 0;
  private last = 0;
  private raf = 0;
  private hudTimer = 0;
  private mapTimer = 0;
  private stepTimer = 0;
  private gpsTimer = 0;
  private gps: Node[] = [];
  private waiters: Waiter[] = [];
  gen = 0;
  missionIndex = 0;
  missionRunning = false;

  objective = "";
  missionName = "";
  subtitle: Hud["subtitle"] = null;
  banner: Hud["banner"] = null;
  private prompt = "";
  timerText = "";
  target: { x: number; z: number } | null = null;
  waypoint: { x: number; z: number } | null = null;
  private marker: THREE.Group;
  private fade = false;
  private cine: { t: number; keys: { p: THREE.Vector3; l: THREE.Vector3 }[]; dur: number; done: () => void } | null = null;
  private balls: THREE.Mesh[] = [];
  private fireworks: { pts: THREE.Points; v: Float32Array; life: number }[] = [];
  fireworksUntil = 0;
  private mapImage: HTMLCanvasElement | null = null;
  minimap: HTMLCanvasElement | null = null;
  private cleanup: (() => void)[] = [];
  onHud: (h: Hud) => void = () => {};

  constructor(private canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;

    this.marker = new THREE.Group();
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(2, 2, 40, 24, 1, true), new THREE.MeshBasicMaterial({ color: 0xffd23c, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false }));
    beam.position.y = 20;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(2.2, 0.12, 8, 40), new THREE.MeshBasicMaterial({ color: 0xffd23c }));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.3;
    this.marker.add(beam, ring);
    this.marker.visible = false;
    this.scene.add(this.marker);
  }

  /* ================= loading ================= */
  async load(progress: (f: number, label: string) => void) {
    const textures = ["ground", "ground_n", "asphalt", "asphalt_n", "plaster", "plaster_n", "gravel", "rocks", "stone", "door"];
    const total = textures.length + 1 + CHARS.length + ANIMS.length + GameAudio.fileCount;
    let n = 0;
    let label = "";
    const step = () => progress(++n / total, label);
    label = "تحميل خريطة تالسينت";
    this.data = await (await fetch("./map.json")).json();
    step();
    label = "تحميل الأخامات";
    const loader = new THREE.TextureLoader();
    const tex: Record<string, THREE.Texture> = {};
    await Promise.all(
      textures.map(async (t) => {
        tex[t] = await loader.loadAsync(`./tex/${t}.jpg`);
        if (!t.endsWith("_n")) tex[t].colorSpace = THREE.SRGBColorSpace;
        step();
      }),
    );
    label = "تحميل الشخصيات والأصوات";
    await Promise.all([loadActors(step), this.audio.load(step)]);
    progress(1, "بناء المدينة");
    await new Promise((r) => setTimeout(r, 80));

    this.world = buildWorld(this.scene, this.renderer, this.data, tex);
    this.graph = new RoadGraph(this.data);
    this.football = new Football(this.scene, this.world, this.audio);
    this.football.onGoal = (ours) => {
      if (ours && this.football.mode !== "free") this.audio.voice("goal");
      else if (ours) {
        this.money += 10;
        this.flash("هدف!", "+10 دراهم");
      } else this.audio.voice("conceded");
    };
    let lastSave = 0;
    this.football.onSave = () => {
      if (this.football.mode === "training" && this.time - lastSave > 8 && !this.subtitle) {
        lastSave = this.time;
        this.audio.voice("save");
      }
    };
    this.player = new Actor("osama", this.scene);
    this.spawnCars();
    this.baseCars = this.parked.length;
    this.spawnBalls();
    this.buildMapImage();
    this.setupPost();
    this.bindInput();
    this.enterTitle();
    this.last = performance.now();
    this.loop(this.last);
  }

  private setupPost() {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(this.renderer, rt);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(512, 512), 0.35, 0.4, 1.2);
    this.bloom.enabled = false;
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.composer.addPass(
      new ShaderPass({
        uniforms: { tDiffuse: { value: null } },
        vertexShader: "varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }",
        fragmentShader: `uniform sampler2D tDiffuse; varying vec2 vUv;
          void main(){ vec3 c=texture2D(tDiffuse,vUv).rgb;
            float l=dot(c,vec3(0.299,0.587,0.114));
            c=mix(vec3(l),c,1.16);
            c=mix(c,c*c*(3.0-2.0*c),0.22);
            c*=mix(vec3(0.94,0.99,1.06),vec3(1.06,1.01,0.93),smoothstep(0.1,0.8,l));
            float d=distance(vUv,vec2(0.5));
            c*=1.0-smoothstep(0.45,0.85,d)*0.38;
            gl_FragColor=vec4(c,1.0); }`,
      }),
    );
    this.applySettings(this.settings);
  }

  applySettings(s: Settings) {
    this.settings = s;
    this.audio.setVolumes(s.music, s.sfx, s.voice);
    const ratio = s.quality === "high" ? Math.min(devicePixelRatio, 1.5) : s.quality === "medium" ? 1 : 0.75;
    this.renderer.setPixelRatio(ratio);
    const shadows = s.quality !== "low";
    if (this.world && this.world.sun.castShadow !== shadows) this.world.sun.castShadow = shadows;
    this.resize();
  }

  resize = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.composer?.setPixelRatio(this.renderer.getPixelRatio());
    this.composer?.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  };

  setHour(h: number) {
    this.hour = h;
    this.world.setTime(h);
    // bloom only for night lights: the daytime sun would wash out the picture
    if (this.bloom) this.bloom.enabled = h >= 18.8 || h < 6.5;
  }

  /* ================= spawning ================= */
  spawnCar(kind: CarKind, color: number, x: number, z: number, heading: number) {
    const c = new Car(kind, color, this.scene);
    c.place(x, z, heading);
    c.sync(0, this.world, 0, false);
    this.parked.push(c);
    return c;
  }

  removeCar(c: Car) {
    if (this.car === c) this.exitCar();
    this.parked = this.parked.filter((p) => p !== c);
    c.dispose();
  }

  /** parking place at the roadside next to a point */
  roadside(x: number, z: number) {
    const n = this.graph.nearest(x, z);
    const m = this.graph.nodes[n.adj[0]];
    const h = Math.atan2(m.x - n.x, m.z - n.z);
    const len = dist2d(n.x, n.z, m.x, m.z);
    const t = Math.min(7, len / 2);
    return { x: n.x + Math.sin(h) * t - Math.cos(h) * 2.2, z: n.z + Math.cos(h) * t + Math.sin(h) * 2.2, h, node: n };
  }

  private spawnCars() {
    const spots: [number, number, CarKind, number][] = [
      [HOME.x, HOME.z, "sedan", 0x1f5f9e],
      [-357, 16, "taxi", 0xd8c48a],
      [-402, 41, "hatch", 0xe8e8e8],
      [-690, -35, "police", 0xf2f2f2],
      [17, 11, "pickup", 0x7a2b22],
      [-541, -35, "sedan", 0x23272e],
      [268, -283, "pickup", 0xd9d4c4],
      [PITCH.x + 40, PITCH.z, "hatch", 0x2f7d55],
      [-1058, 129, "taxi", 0xd8c48a],
      [500, 100, "sedan", 0x8b8f94],
    ];
    for (const [x, z, k, c] of spots) {
      const s = this.roadside(x, z);
      this.spawnCar(k, c, s.x, s.z, s.h);
    }
    const colors = [0xd8c48a, 0x394a63, 0xb9bcc0, 0x6b1f1f, 0xf0efe9, 0x2b4f3a];
    for (let i = 0; i < 9; i++) {
      const a = this.graph.randomRing(HOME.x, HOME.z, 60, 600)!;
      const b = this.graph.nodes[a.adj[0]];
      const car = new Car(i % 3 === 0 ? "taxi" : i % 3 === 1 ? "sedan" : "pickup", i % 3 === 0 ? 0xd8c48a : colors[i % 6], this.scene);
      this.traffic.push({ car, a, b, t: 0, cruise: 6 + Math.random() * 4 });
    }
    const chars: CharId[] = ["man1", "man2", "woman", "child", "man1", "woman", "man2", "man1", "woman", "child", "man2", "woman"];
    for (const id of chars) {
      const a = this.graph.randomRing(HOME.x, HOME.z, 10, 180)!;
      this.walkers.push({ actor: new Actor(id, this.scene), a, b: this.graph.nodes[a.adj[0]], t: Math.random() * 5, down: 0, greeted: -99 });
    }
  }

  private spawnBalls() {
    const spots = [[-239, 20], [-402, 80], [-690, -70], [280, -300], [20, 40], [-1058, 150], [380, -650], [-850, -480], [760, 120], [120, 330]];
    const m = new THREE.MeshStandardMaterial({ color: 0xffc62b, metalness: 1, roughness: 0.2, emissive: 0x7a4d00 });
    for (const [x, z] of spots) {
      const b = new THREE.Mesh(new THREE.IcosahedronGeometry(0.35, 1), m);
      const s = this.roadside(x, z);
      b.position.set(s.x, this.world.H(s.x, s.z) + 1, s.z);
      this.scene.add(b);
      this.balls.push(b);
    }
  }

  npc(id: CharId, x: number, z: number, faceX?: number, faceZ?: number) {
    const a = new Actor(id, this.scene);
    a.root.position.set(x, this.world.H(x, z) + 0.1, z);
    a.heading = Math.atan2((faceX ?? this.px) - x, (faceZ ?? this.pz) - z);
    this.npcs.push(a);
    return a;
  }

  removeNpcs() {
    this.npcs.forEach((n) => n.dispose());
    this.npcs = [];
  }

  /* ================= input ================= */
  private bindInput() {
    const on = <K extends keyof WindowEventMap>(t: K, f: (e: WindowEventMap[K]) => void, el: Window | Document | HTMLElement = window) => {
      el.addEventListener(t, f as EventListener);
      this.cleanup.push(() => el.removeEventListener(t, f as EventListener));
    };
    on("resize", this.resize);
    on("keydown", (e) => {
      if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.code)) e.preventDefault();
      if (!e.repeat) this.pressed.add(e.code);
      this.keys.add(e.code);
    });
    on("keyup", (e) => {
      this.keys.delete(e.code);
      if (e.code === "Space") this.releaseShot();
    });
    on("blur", () => this.keys.clear());
    let dragging = false;
    on(
      "mousedown",
      (e) => {
        if (this.phase !== "play") return;
        dragging = true;
        if (document.pointerLockElement !== this.canvas) {
          try {
            void Promise.resolve(this.canvas.requestPointerLock()).catch(() => {});
          } catch {
            /* pointer lock not available */
          }
        } else if ((e as MouseEvent).button === 0) this.keys.add("Mouse0");
      },
      this.canvas,
    );
    on("mouseup", () => {
      dragging = false;
      if (this.keys.delete("Mouse0")) this.releaseShot();
    });
    on("mousemove", (e) => {
      if (this.phase !== "play" || (!dragging && document.pointerLockElement !== this.canvas)) return;
      this.look(e.movementX, e.movementY);
    });
    let touchId = -1;
    let tx = 0;
    let ty = 0;
    on(
      "touchstart",
      (e) => {
        const t = e.changedTouches[0];
        touchId = t.identifier;
        tx = t.clientX;
        ty = t.clientY;
      },
      this.canvas,
    );
    on(
      "touchmove",
      (e) => {
        for (const t of Array.from(e.changedTouches))
          if (t.identifier === touchId) {
            this.look((t.clientX - tx) * 1.6, (t.clientY - ty) * 1.6);
            tx = t.clientX;
            ty = t.clientY;
          }
      },
      this.canvas,
    );
  }

  private look(dx: number, dy: number) {
    const s = 0.0026 * this.settings.sensitivity;
    this.yaw -= dx * s;
    this.pitch = clamp(this.pitch + dy * s, -0.15, 1.1);
    this.lastMouse = this.time;
  }

  press(code: string) {
    this.pressed.add(code);
    this.keys.add(code);
  }
  release(code: string) {
    this.keys.delete(code);
    if (code === "Space") this.releaseShot();
  }

  private releaseShot() {
    if (this.charge > 0 && !this.car && this.phase === "play") this.football.shoot(this.player, this.yaw, clamp(this.charge, 0.15, 1));
    this.charge = 0;
  }

  /* ================= flow ================= */
  private abort() {
    this.gen++;
    const w = this.waiters;
    this.waiters = [];
    w.forEach((x) => x.rej("abort"));
    this.subtitle = null;
    this.banner = null;
    this.objective = "";
    this.missionName = "";
    this.timerText = "";
    this.target = null;
    this.cine = null;
    this.missionRunning = false;
    this.audio.stopVoice();
  }

  until(done: () => boolean) {
    const gen = this.gen;
    return new Promise<void>((res, rej) => {
      if (gen !== this.gen) rej("abort");
      else this.waiters.push({ done, res, rej });
    });
  }

  wait(seconds: number) {
    const end = this.time + seconds;
    return this.until(() => this.time >= end);
  }

  async say(...ids: LineId[]) {
    for (const id of ids) {
      const info = lineInfo(id);
      const dur = this.audio.voice(id);
      this.subtitle = { name: info.name, text: info.text };
      const end = this.time + dur + 0.35;
      const start = this.time;
      this.pressed.delete("Enter");
      await this.until(() => this.time >= end || (this.time > start + 0.4 && this.pressed.has("Enter")));
      this.pressed.delete("Enter");
    }
    this.audio.stopVoice();
    this.subtitle = null;
  }

  flash(title: string, sub = "", kind: "pass" | "fail" | "info" = "info", seconds = 3) {
    const b = { title, sub, kind };
    this.banner = b;
    setTimeout(() => {
      if (this.banner === b) this.banner = null;
    }, seconds * 1000);
  }

  async teleport(x: number, z: number, faceYaw: number) {
    this.fade = true;
    await this.wait(0.5);
    this.exitCar();
    this.px = x;
    this.pz = z;
    this.yaw = faceYaw;
    this.player.heading = faceYaw;
    this.wanted = 0;
    await this.wait(0.3);
    this.fade = false;
  }

  enterTitle() {
    this.abort();
    this.phase = "title";
    this.exitCar();
    this.wanted = 0;
    this.resetWorld();
    this.football.start("free");
    this.setHour(17.6);
    this.px = PITCH.x - 12;
    this.pz = PITCH.z + 3;
    this.player.heading = -0.9;
  }

  private resetWorld() {
    this.removeNpcs();
    MISSIONS.forEach((m) => m.clean?.(this));
    this.parked.slice(this.baseCars).forEach((c) => this.removeCar(c));
    this.police?.dispose();
    this.police = null;
    this.fireworksUntil = 0;
    this.fade = false;
    this.waypoint = null;
  }

  async startGame(cont: boolean) {
    this.abort();
    this.audio.resume();
    this.audio.startMusic();
    const gen = this.gen;
    let index = 0;
    this.money = 150;
    this.balls.forEach((b) => (b.visible = true));
    if (cont) {
      try {
        const s = JSON.parse(localStorage.getItem(SAVE_KEY) || "{}");
        index = s.mission ?? 0;
        this.money = s.money ?? 150;
        (s.balls ?? []).forEach((i: number) => (this.balls[i].visible = false));
      } catch {
        /* corrupted save: start over */
      }
    }
    this.resetWorld();
    this.football.start("free");
    this.px = HOME.x;
    this.pz = HOME.z;
    const s = this.roadside(HOME.x, HOME.z);
    this.px = s.x - Math.cos(s.h) * 1.6;
    this.pz = s.z + Math.sin(s.h) * 1.6;
    try {
      if (!cont) await this.intro();
      if (gen !== this.gen) return;
      this.phase = "play";
      await this.runMissions(index);
    } catch (e) {
      if (e !== "abort") console.error(e);
    }
  }

  private async intro() {
    this.phase = "cinematic";
    this.setHour(7.6);
    const v = (x: number, y: number, z: number) => new THREE.Vector3(x, this.world.H(x, z) + y, z);
    const shots: { keys: [THREE.Vector3, THREE.Vector3][]; dur: number; line?: LineId; title?: [string, string] }[] = [
      { keys: [[v(1100, 260, 500), v(0, 0, -200)], [v(420, 130, 260), v(-200, 0, -100)]], dur: 8.5, line: "intro1" },
      { keys: [[v(-900, 75, 150), v(-500, 0, 0)], [v(-320, 38, 80), v(-100, 0, -80)]], dur: 7 },
      { keys: [[v(230, 26, -200), v(0, 0, -250)], [v(45, 11, -215), v(0, 1, -250)], [v(-40, 14, -310), v(HOME.x, 3, HOME.z)]], dur: 9, line: "intro2" },
      { keys: [[v(this.px + 22, 20, this.pz + 18), v(this.px, 2, this.pz)], [v(this.px + 3, 2, this.pz + 3.5), v(this.px, 1.4, this.pz)]], dur: 5, title: ["أسامة باكو", "أسطورة تالسينت"] },
    ];
    this.pressed.clear();
    let skipped = false;
    for (const shot of shots) {
      let finished = false;
      this.cine = { t: 0, dur: shot.dur, keys: shot.keys.map(([p, l]) => ({ p, l })), done: () => (finished = true) };
      if (shot.line) {
        this.audio.voice(shot.line);
        const info = lineInfo(shot.line);
        this.subtitle = { name: info.name, text: info.text };
      } else this.subtitle = null;
      if (shot.title) this.flash(shot.title[0], shot.title[1], "info", shot.dur);
      await this.until(() => finished || (skipped = this.pressed.has("Enter") || this.pressed.has("Escape")));
      if (skipped) break;
    }
    this.pressed.clear();
    this.cine = null;
    this.subtitle = null;
    this.banner = null;
    this.audio.stopVoice();
  }

  private async runMissions(index: number) {
    const gen = this.gen;
    let restart = true;
    this.missionRunning = true;
    while (index < MISSIONS.length && gen === this.gen) {
      this.missionIndex = index;
      this.save();
      const m = MISSIONS[index];
      this.missionName = m.name;
      try {
        await m.run(this, restart);
        this.money += m.reward;
        this.target = null;
        this.objective = "";
        this.timerText = "";
        index++;
        this.missionIndex = index;
        this.save();
        this.audio.play("chime", 0.8);
        this.flash("نجحت المهمة", `${m.name}  •  +${m.reward} درهم`, "pass", 4);
        await this.wait(4);
        restart = false;
      } catch (e) {
        if (e !== "fail") throw e;
        this.audio.voice("fail");
        this.flash("فشلت المهمة", "سنعيد المحاولة", "fail", 3.5);
        this.target = null;
        this.timerText = "";
        this.objective = "";
        await this.wait(3.5);
        m.clean?.(this);
        restart = true;
      }
    }
    if (gen !== this.gen) return;
    this.missionRunning = false;
    this.missionName = "";
    this.objective = "تجول بحرية: سجل الأهداف واجمع الكرات الذهبية";
    await this.wait(9);
    this.objective = "";
  }

  save() {
    localStorage.setItem(SAVE_KEY, JSON.stringify({ mission: this.missionIndex, money: this.money, balls: this.balls.map((b, i) => (b.visible ? -1 : i)).filter((i) => i >= 0) }));
  }

  setPaused(p: boolean) {
    if (p && this.phase === "play") {
      this.phase = "paused";
      this.keys.clear();
      this.charge = 0;
      this.audio.suspend();
      document.exitPointerLock?.();
    } else if (!p && this.phase === "paused") {
      this.pressed.clear();
      this.phase = "play";
      this.audio.resume();
    }
    this.emit();
  }

  /* ================= vehicles / player ================= */
  enterCar(c: Car) {
    this.car = c;
    this.player.root.visible = false;
    this.audio.play("thud", 0.7);
  }

  exitCar() {
    const c = this.car;
    if (!c) return;
    this.car = null;
    c.speed = 0;
    const p = { x: c.x + Math.cos(c.heading) * 1.8, z: c.z - Math.sin(c.heading) * 1.8 };
    this.world.colliders.resolve(p, 0.4);
    this.px = p.x;
    this.pz = p.z;
    this.player.heading = c.heading;
    this.player.root.visible = true;
    this.audio.setEngine(false);
    this.audio.play("thud", 0.5);
  }

  playerPos() {
    return this.car ? { x: this.car.x, z: this.car.z } : { x: this.px, z: this.pz };
  }

  private updatePlayer(dt: number) {
    const k = (...c: string[]) => c.some((x) => this.keys.has(x));
    let ix = (k("KeyD", "ArrowRight") ? 1 : 0) - (k("KeyA", "ArrowLeft") ? 1 : 0) + this.touch.x;
    let iy = (k("KeyW", "ArrowUp") ? 1 : 0) - (k("KeyS", "ArrowDown") ? 1 : 0) + this.touch.y;
    ix = clamp(ix, -1, 1);
    iy = clamp(iy, -1, 1);
    const locked = this.subtitle !== null && this.football.mode === "free" && !this.car;
    this.prompt = "";
    const use = this.pressed.has("KeyF") || this.pressed.has("KeyE");

    if (this.car) {
      const c = this.car;
      const onRoad = this.roadNear(c.x, c.z);
      const impact = c.drive(dt, iy, ix, k("Space"), this.world, !onRoad);
      if (impact > 6) {
        this.audio.play("crash", clamp(impact / 25, 0.2, 1));
        this.audio.play("thud", 1, 0.6);
      }
      this.px = c.x;
      this.pz = c.z;
      this.audio.setEngine(true, c.speed, Math.abs(iy));
      if (this.pressed.has("KeyH")) this.audio.play("horn", 0.7);
      if (this.pressed.has("KeyR")) {
        const s = this.roadside(c.x, c.z);
        c.place(s.x, s.z, s.h);
      }
      if (use) {
        if (Math.abs(c.speed) < 6) this.exitCar();
        else this.flash("خفف السرعة أولا", "", "info", 1.5);
      }
    } else {
      const moving = !locked && Math.hypot(ix, iy) > 0.1;
      let speed = 0;
      if (moving) {
        speed = k("ShiftLeft", "ShiftRight") ? 6.6 : k("ControlLeft", "KeyC") ? 1.6 : 4.2;
        speed *= Math.min(1, Math.hypot(ix, iy));
        const dir = this.yaw + Math.atan2(-ix, iy);
        this.player.turnTo(dir, dt * 11);
      }
      const tvx = Math.sin(this.player.heading) * speed;
      const tvz = Math.cos(this.player.heading) * speed;
      const a = Math.min(1, dt * 10);
      this.vx = lerp(this.vx, tvx, a);
      this.vz = lerp(this.vz, tvz, a);
      const p = { x: this.px + this.vx * dt, z: this.pz + this.vz * dt };
      this.world.colliders.resolve(p, 0.38);
      for (const c of this.allCars()) {
        for (const off of [1.2, -1.2]) {
          const cx = c.x + Math.sin(c.heading) * off;
          const cz = c.z + Math.cos(c.heading) * off;
          const d = dist2d(p.x, p.z, cx, cz);
          if (d < 1.3 && d > 0.001) {
            p.x = cx + ((p.x - cx) / d) * 1.3;
            p.z = cz + ((p.z - cz) / d) * 1.3;
          }
        }
      }
      const real = Math.min(speed, Math.hypot(p.x - this.px, p.z - this.pz) / dt + 0.3);
      this.px = clamp(p.x, -1850, 1850);
      this.pz = clamp(p.z, -1850, 1850);
      this.player.locomote(real);
      if (real > 1) {
        this.stepTimer -= dt * real;
        if (this.stepTimer < 0) {
          this.stepTimer = 1.5;
          this.audio.step_(real > 3);
        }
      }
      // shooting
      if (k("Space", "Mouse0") && !locked) this.charge = Math.min(1, this.charge + dt * 1.25);

      const car = this.parked.find((c) => dist2d(this.px, this.pz, c.x, c.z) < 3.4);
      const walker = this.walkers.find((w) => w.down <= 0 && dist2d(this.px, this.pz, w.actor.root.position.x, w.actor.root.position.z) < 2.2);
      if (car) {
        this.prompt = "اضغط F لركوب السيارة";
        if (use) this.enterCar(car);
      } else if (walker && this.time - walker.greeted > 12 && !this.subtitle) {
        this.prompt = "اضغط F للسلام";
        if (use) {
          walker.greeted = this.time;
          walker.down = -2.5;
          this.audio.voice(walker.actor.id === "woman" ? "hi2" : "hi1");
        }
      } else if (this.football.near(this.px, this.pz)) this.prompt = "اضغط مطولا على المسافة (Space) ثم اتركها للتسديد";
    }
  }

  private roadNear(x: number, z: number) {
    return this.data.roads.some((r) => {
      const w = (ROAD_W[r.k] ?? 5) / 2 + 2;
      for (let i = 0; i < r.p.length - 1; i++) {
        const [ax, az] = r.p[i];
        const [bx, bz] = r.p[i + 1];
        if (x < Math.min(ax, bx) - w || x > Math.max(ax, bx) + w || z < Math.min(az, bz) - w || z > Math.max(az, bz) + w) continue;
        const dx = bx - ax;
        const dz = bz - az;
        const t = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1), 0, 1);
        if (Math.hypot(x - ax - dx * t, z - az - dz * t) < w) return true;
      }
      return false;
    });
  }

  private allCars() {
    const list = [...this.parked, ...this.traffic.map((t) => t.car)];
    if (this.police) list.push(this.police);
    return list;
  }

  /* ================= world life ================= */
  private nextNode(a: Node, b: Node) {
    const options = b.adj.filter((i) => i !== a.i && this.graph.nodes[i].main);
    return options.length ? this.graph.nodes[options[Math.floor(Math.random() * options.length)]] : a;
  }

  private updateTraffic(dt: number) {
    const p = this.playerPos();
    const night = this.hour >= 18.5 || this.hour < 6.5;
    for (const t of this.traffic) {
      if (dist2d(t.car.x, t.car.z, p.x, p.z) > 380 || (t.car.x === 0 && t.car.z === 0)) {
        const a = this.graph.randomRing(p.x, p.z, 90, 300);
        if (a) {
          t.a = a;
          t.b = this.graph.nodes[a.adj.find((i) => this.graph.nodes[i].main) ?? a.adj[0]];
          t.t = 0;
          t.car.place(a.x, a.z, Math.atan2(t.b.x - a.x, t.b.z - a.z));
        }
      }
      const len = dist2d(t.a.x, t.a.z, t.b.x, t.b.z) || 1;
      const fx = Math.sin(t.car.heading);
      const fz = Math.cos(t.car.heading);
      const blocked = [p, ...this.traffic.filter((o) => o !== t).map((o) => o.car)].some((o) => {
        const dx = o.x - t.car.x;
        const dz = o.z - t.car.z;
        const ahead = dx * fx + dz * fz;
        return ahead > 0.5 && ahead < 9 && Math.abs(dx * fz - dz * fx) < 1.9;
      });
      t.car.speed = lerp(t.car.speed, blocked ? 0 : t.cruise, Math.min(1, dt * (blocked ? 5 : 1)));
      t.t += (t.car.speed * dt) / len;
      while (t.t >= 1) {
        const c = this.nextNode(t.a, t.b);
        const extra = (t.t - 1) * len;
        t.a = t.b;
        t.b = c;
        t.t = extra / (dist2d(t.a.x, t.a.z, c.x, c.z) || 1);
      }
      const h = Math.atan2(t.b.x - t.a.x, t.b.z - t.a.z);
      const tx = lerp(t.a.x, t.b.x, t.t) - Math.cos(h) * 1.6;
      const tz = lerp(t.a.z, t.b.z, t.t) + Math.sin(h) * 1.6;
      const s = Math.min(1, dt * 6);
      t.car.x = lerp(t.car.x, tx, s);
      t.car.z = lerp(t.car.z, tz, s);
      const turn = angleDiff(t.car.heading, h);
      t.car.heading += turn * Math.min(1, dt * 5);
      t.car.steer = clamp(-turn, -1, 1);
      t.car.sync(dt, this.world, this.time, night);
    }
    for (const c of this.parked) c.sync(dt, this.world, this.time, night && c === this.car);
    // car-to-car bumps
    const me = this.car;
    if (me)
      for (const o of this.allCars()) {
        if (o === me) continue;
        const d = dist2d(me.x, me.z, o.x, o.z);
        if (d < 2.7 && d > 0.01) {
          const push = 2.7 - d;
          me.x += ((me.x - o.x) / d) * push;
          me.z += ((me.z - o.z) / d) * push;
          if (Math.abs(me.speed) > 5) {
            this.audio.play("crash", clamp(Math.abs(me.speed) / 25, 0.2, 0.9));
            this.audio.play("thud", 1, 0.7);
          }
          me.speed *= 0.55;
        }
      }
  }

  private updateWalkers(dt: number) {
    const p = this.playerPos();
    for (const w of this.walkers) {
      const pos = w.actor.root.position;
      if (dist2d(pos.x, pos.z, p.x, p.z) > 220) {
        const a = this.graph.randomRing(p.x, p.z, 60, 190);
        if (a) {
          w.a = a;
          w.b = this.graph.nodes[a.adj[0]];
          w.t = 0;
          w.down = 0;
        }
      }
      let speed = w.actor.id === "child" ? 1.5 : 1.15;
      if (w.down > 0) {
        w.down -= dt;
        speed = 0;
      } else if (w.down < 0) {
        w.down = Math.min(0, w.down + dt);
        speed = 0;
      }
      const len = dist2d(w.a.x, w.a.z, w.b.x, w.b.z) || 1;
      w.t += (speed * dt) / len;
      if (w.t >= 1) {
        const c = this.nextNode(w.a, w.b);
        w.a = w.b;
        w.b = c;
        w.t = 0;
      }
      const h = Math.atan2(w.b.x - w.a.x, w.b.z - w.a.z);
      const q = { x: lerp(w.a.x, w.b.x, w.t) - Math.cos(h) * 3.9, z: lerp(w.a.z, w.b.z, w.t) + Math.sin(h) * 3.9 };
      this.world.colliders.resolve(q, 0.35);
      if (w.down <= 0) pos.set(q.x, this.world.H(q.x, q.z) + 0.1, q.z);
      w.actor.turnTo(w.down < 0 ? Math.atan2(p.x - q.x, p.z - q.z) : h, dt * 6);
      if (w.down < 0) w.actor.play("talk");
      else w.actor.locomote(speed);
      const near = dist2d(pos.x, pos.z, p.x, p.z);
      w.actor.root.visible = near < 160;
      if (w.actor.root.visible) {
        w.actor.update(dt);
        if (w.down > 0) w.actor.root.rotation.x = -1.45;
      }
      if (this.car && w.down <= 0 && near < 1.9 && Math.abs(this.car.speed) > 3.5) {
        w.down = 4;
        this.audio.play("thud", 1, 0.8);
        this.audio.voice(w.actor.id === "woman" ? "bump3" : "bump2");
        this.car.speed *= 0.6;
        this.wanted = Math.min(3, this.wanted + 1);
      }
    }
  }

  private updatePolice(dt: number) {
    const p = this.playerPos();
    if (!this.wanted) {
      if (this.police) {
        this.police.dispose();
        this.police = null;
      }
      this.audio.setSiren(0);
      return;
    }
    if (!this.police) {
      const a = this.graph.randomRing(p.x, p.z, 70, 160);
      if (!a) return;
      this.police = new Car("police", 0xf2f2f2, this.scene);
      this.police.place(a.x, a.z, Math.atan2(p.x - a.x, p.z - a.z));
      this.policePath = [];
      this.policeTimer = this.caught = this.lost = 0;
    }
    const c = this.police;
    const d = dist2d(c.x, c.z, p.x, p.z);
    this.policeTimer -= dt;
    if (this.policeTimer < 0) {
      this.policeTimer = 1.2;
      this.policePath = this.graph.path(this.graph.nearest(c.x, c.z), this.graph.nearest(p.x, p.z));
      // do not turn back to a node that is already behind
      const [n0, n1] = this.policePath;
      if (n1 && dist2d(c.x, c.z, n1.x, n1.z) < dist2d(n0.x, n0.z, n1.x, n1.z)) this.policePath.shift();
    }
    while (this.policePath.length && dist2d(c.x, c.z, this.policePath[0].x, this.policePath[0].z) < 3) this.policePath.shift();
    // follow the streets; leave the road only for the last few metres
    const goal = d < 14 || !this.policePath.length ? p : this.policePath[0];
    const diff = angleDiff(c.heading, Math.atan2(goal.x - c.x, goal.z - c.z));
    const want = d < 5 ? 0 : Math.abs(diff) > 0.8 ? 7 : 12 + this.wanted * 3;
    c.speed = lerp(c.speed, want, Math.min(1, dt * 1.6));
    const stepLen = Math.min(c.speed * dt, dist2d(c.x, c.z, goal.x, goal.z));
    c.x += Math.sin(c.heading + diff) * stepLen;
    c.z += Math.cos(c.heading + diff) * stepLen;
    c.heading += diff * Math.min(1, dt * 7);
    if (d < 14) {
      const q = { x: c.x, z: c.z };
      this.world.colliders.resolve(q, 1);
      c.x = q.x;
      c.z = q.z;
    }
    c.sync(dt, this.world, this.time, true);
    this.audio.setSiren(clamp(0.16 - d / 1500, 0.02, 0.14));
    const slow = !this.car || Math.abs(this.car.speed) < 3;
    this.caught = d < 8 && slow ? this.caught + dt : 0;
    this.lost = d > 130 ? this.lost + dt : 0;
    if (this.caught > 2) {
      this.wanted = 0;
      this.money = Math.max(0, this.money - 100);
      this.audio.voice("bump1");
      this.flash("توقف!", "دفعت غرامة 100 درهم", "fail");
    } else if (this.lost > 7) {
      this.wanted = 0;
      this.flash("أفلتّ من الشرطة", "", "info");
    }
  }

  private updateExtras(dt: number) {
    const p = this.playerPos();
    for (const [i, b] of this.balls.entries()) {
      if (!b.visible) continue;
      b.rotation.y += dt * 2;
      b.position.y = this.world.H(b.position.x, b.position.z) + 1 + Math.sin(this.time * 2 + i) * 0.15;
      if (dist2d(p.x, p.z, b.position.x, b.position.z) < 1.8) {
        b.visible = false;
        this.money += 50;
        this.audio.play("chime", 0.6);
        this.flash("كرة ذهبية!", `${this.balls.filter((x) => !x.visible).length} / ${this.balls.length}  •  +50 درهم`);
        this.save();
      }
    }
    if (this.time < this.fireworksUntil && Math.random() < dt * 3) {
      const n = 220;
      const pos = new Float32Array(n * 3);
      const v = new Float32Array(n * 3);
      const cx = PITCH.x + (Math.random() - 0.5) * 70;
      const cz = PITCH.z + (Math.random() - 0.5) * 50;
      const cy = this.world.H(cx, cz) + 18 + Math.random() * 18;
      for (let i = 0; i < n; i++) {
        const d = new THREE.Vector3().randomDirection().multiplyScalar(8 + Math.random() * 4);
        pos.set([cx, cy, cz], i * 3);
        v.set([d.x, d.y, d.z], i * 3);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      const color = new THREE.Color().setHSL(Math.random(), 1, 0.6).multiplyScalar(5);
      const pts = new THREE.Points(g, new THREE.PointsMaterial({ color, size: 0.55, transparent: true, fog: false }));
      pts.frustumCulled = false;
      this.scene.add(pts);
      this.fireworks.push({ pts, v, life: 1.8 });
      this.audio.play("pop", 0.8, 0.6 + Math.random() * 0.5);
    }
    this.fireworks = this.fireworks.filter((f) => {
      f.life -= dt;
      const a = f.pts.geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < a.count; i++) {
        f.v[i * 3 + 1] -= 6 * dt;
        a.setXYZ(i, a.getX(i) + f.v[i * 3] * dt, a.getY(i) + f.v[i * 3 + 1] * dt, a.getZ(i) + f.v[i * 3 + 2] * dt);
      }
      a.needsUpdate = true;
      (f.pts.material as THREE.PointsMaterial).opacity = clamp(f.life, 0, 1);
      if (f.life > 0) return true;
      f.pts.removeFromParent();
      f.pts.geometry.dispose();
      return false;
    });
    // ambience
    const a = this.audio;
    a.loop("ambient", this.phase === "title" ? 0.25 : 0.4);
    a.loop("wind", clamp((this.world.H(p.x, p.z) - 5) / 60, 0.03, 0.25));
    a.loop("cafe", clamp(1 - dist2d(p.x, p.z, -239, 6) / 45, 0, 1) * 0.5);
    a.loop("farm", clamp(1 - dist2d(p.x, p.z, 700, 200) / 500, 0, 1) * 0.3);
    a.loop("crowd", this.football.mode === "match" ? 0.4 : 0);
    a.intensity = this.wanted || this.timerText || this.football.mode === "match" ? 1 : 0;
  }

  /* ================= camera ================= */
  private updateCamera(dt: number) {
    const cam = this.camera;
    if (this.cine) {
      const c = this.cine;
      c.t += dt;
      const f = clamp(c.t / c.dur, 0, 1);
      const e = f * f * (3 - 2 * f) * 0.6 + f * 0.4;
      const n = c.keys.length - 1;
      const i = Math.min(n - 1, Math.floor(e * n));
      const u = e * n - i;
      cam.position.lerpVectors(c.keys[i].p, c.keys[i + 1].p, u);
      cam.lookAt(new THREE.Vector3().lerpVectors(c.keys[i].l, c.keys[i + 1].l, u));
      if (f >= 1) c.done();
      return;
    }
    if (this.phase === "title") {
      const a = -1.1 + Math.sin(this.time * 0.07) * 0.8;
      const y = this.world.H(this.px, this.pz);
      cam.position.set(this.px + Math.sin(a) * 4.6, y + 1.35 + Math.sin(this.time * 0.11) * 0.25, this.pz + Math.cos(a) * 4.6);
      const side = new THREE.Vector3(1.5, 0, 0).applyAxisAngle(up, a);
      cam.lookAt(this.px + side.x, y + 1.25, this.pz + side.z);
      return;
    }
    const c = this.car;
    if (c && this.time - this.lastMouse > 1.4 && Math.abs(c.speed) > 1) this.yaw += angleDiff(this.yaw, c.speed > -2 ? c.heading : c.heading + Math.PI) * Math.min(1, dt * 3);
    const x = c ? c.x : this.px;
    const z = c ? c.z : this.pz;
    const ty = this.world.H(x, z) + (c ? 1.5 : 1.55);
    const dist = c ? 7.2 + Math.abs(c.speed) * 0.07 : this.football.mode !== "free" ? 6 : 4.2;
    const pitch = this.pitch + (c ? 0.03 : 0);
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    // shoulder offset when on foot
    const off = c ? 0 : 0.45;
    const ox = x - fz * off;
    const oz = z + fx * off;
    let d = 0.4;
    for (; d < dist; d += 0.3) {
      const cx = ox - fx * Math.cos(pitch) * d;
      const cz = oz - fz * Math.cos(pitch) * d;
      if (this.world.colliders.inside(cx, cz, ty + Math.sin(pitch) * d, this.world.H(cx, cz))) break;
    }
    d = Math.max(0.7, Math.min(d, dist) - 0.15);
    const cx = ox - fx * Math.cos(pitch) * d;
    const cz = oz - fz * Math.cos(pitch) * d;
    const cy = Math.max(ty + Math.sin(pitch) * d, this.world.H(cx, cz) + 0.4);
    cam.position.set(cx, cy, cz);
    cam.lookAt(ox, ty + (c ? 0 : 0.05), oz);
    const fov = 60 + (c ? clamp(Math.abs(c.speed) / 31, 0, 1) * 16 : 0);
    if (Math.abs(cam.fov - fov) > 0.1) {
      cam.fov = lerp(cam.fov, fov, Math.min(1, dt * 4));
      cam.updateProjectionMatrix();
    }
  }

  /* ================= map ================= */
  private buildMapImage() {
    const S = 2048;
    const c = document.createElement("canvas");
    c.width = c.height = S;
    const g = c.getContext("2d")!;
    const k = S / 3200;
    g.fillStyle = "#2b2a28";
    g.fillRect(0, 0, S, S);
    g.setTransform(k, 0, 0, k, S / 2, S / 2);
    const line = (p: [number, number][], w: number, color: string) => {
      g.strokeStyle = color;
      g.lineWidth = w;
      g.lineCap = g.lineJoin = "round";
      g.beginPath();
      p.forEach(([x, z], i) => (i ? g.lineTo(x, z) : g.moveTo(x, z)));
      g.stroke();
    };
    for (const l of this.data.land) {
      g.fillStyle = l.k === "residential" ? "#3a3733" : "#2f4030";
      g.beginPath();
      l.p.forEach(([x, z], i) => (i ? g.lineTo(x, z) : g.moveTo(x, z)));
      g.fill();
    }
    for (const w of this.data.water) line(w.p, 18, "#3d6e8f");
    for (const r of this.data.roads) line(r.p, r.k === "primary" ? 13 : r.k === "track" ? 3 : 7, r.k === "primary" || r.k === "secondary" ? "#e8d9a8" : r.k === "track" ? "#8d7a5e" : "#b9b6ae");
    g.fillStyle = "#4f9d5a";
    g.fillRect(PITCH.x - PITCH.hx, PITCH.z - PITCH.hz, PITCH.hx * 2, PITCH.hz * 2);
    this.mapImage = c;
  }

  private blip(g: CanvasRenderingContext2D, x: number, y: number, color: string, r = 6) {
    g.fillStyle = color;
    g.strokeStyle = "#000";
    g.lineWidth = 2;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
    g.stroke();
  }

  private drawMinimap() {
    const m = this.minimap;
    if (!m || !this.mapImage) return;
    const g = m.getContext("2d")!;
    const W = m.width;
    const H = m.height;
    const p = this.playerPos();
    const k = this.mapImage.width / 3200;
    const zoom = this.car ? 1.05 : 1.7;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = "#2b2a28";
    g.fillRect(0, 0, W, H);
    g.translate(W / 2, H / 2);
    g.rotate(this.yaw - Math.PI);
    g.scale(zoom, zoom);
    g.drawImage(this.mapImage, -(p.x * k + this.mapImage.width / 2), -(p.z * k + this.mapImage.height / 2));
    const to = (x: number, z: number): [number, number] => [(x - p.x) * k, (z - p.z) * k];
    if (this.gps.length) {
      g.strokeStyle = this.target ? "#ffd23c" : "#c86bff";
      g.lineWidth = 5;
      g.beginPath();
      g.moveTo(0, 0);
      for (const n of this.gps) g.lineTo(...to(n.x, n.z));
      g.stroke();
    }
    g.setTransform(1, 0, 0, 1, 0, 0);
    const a = this.yaw - Math.PI;
    const screen = (x: number, z: number): [number, number] => {
      const [u, v] = to(x, z);
      let sx = (u * Math.cos(a) - v * Math.sin(a)) * zoom;
      let sy = (u * Math.sin(a) + v * Math.cos(a)) * zoom;
      const lim = Math.min(W, H) / 2 - 9;
      const l = Math.hypot(sx, sy);
      if (l > lim) {
        sx *= lim / l;
        sy *= lim / l;
      }
      return [W / 2 + sx, H / 2 + sy];
    };
    for (const c of this.parked) if (dist2d(c.x, c.z, p.x, p.z) < 120 && c !== this.car) this.blip(g, ...screen(c.x, c.z), "#5fb4ff", 3.5);
    if (this.police) this.blip(g, ...screen(this.police.x, this.police.z), Math.floor(this.time * 4) % 2 ? "#f33" : "#36f", 7);
    if (this.waypoint) this.blip(g, ...screen(this.waypoint.x, this.waypoint.z), "#c86bff", 7);
    if (this.target) this.blip(g, ...screen(this.target.x, this.target.z), "#ffd23c", 8);
    this.blip(g, ...screen(p.x, p.z - 100000), "#fff", 7);
    g.fillStyle = "#000";
    g.font = "bold 10px sans-serif";
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText("N", ...screen(p.x, p.z - 100000));
    g.translate(W / 2, H / 2);
    g.rotate(this.yaw - (this.car ? this.car.heading : this.player.heading));
    g.fillStyle = "#fff";
    g.strokeStyle = "#000";
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(0, -10);
    g.lineTo(7, 8);
    g.lineTo(0, 4);
    g.lineTo(-7, 8);
    g.closePath();
    g.fill();
    g.stroke();
  }

  /** full map view: covers x -1500..700, z -900..700 */
  private bigView = { x: -450, z: -150, w: 2200 };

  drawBigMap(c: HTMLCanvasElement) {
    if (!this.mapImage) return;
    const g = c.getContext("2d")!;
    const k = this.mapImage.width / 3200;
    const s = c.width / this.bigView.w;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = "#2b2a28";
    g.fillRect(0, 0, c.width, c.height);
    g.setTransform(s, 0, 0, s, c.width / 2 - this.bigView.x * s, c.height / 2 - this.bigView.z * s);
    g.drawImage(this.mapImage, -1600, -1600, this.mapImage.width / k, this.mapImage.height / k);
    g.setTransform(1, 0, 0, 1, 0, 0);
    const to = (x: number, z: number): [number, number] => [c.width / 2 + (x - this.bigView.x) * s, c.height / 2 + (z - this.bigView.z) * s];
    g.font = "bold 14px Tahoma, sans-serif";
    g.textAlign = "center";
    const labels = [...this.world.signs, { x: PITCH.x, z: PITCH.z, name: "ملعب الحي" }, { x: -1060, z: 130, name: "المسجد" }, { x: 268, z: -283, name: "المسجد" }];
    const used: [number, number, number][] = [];
    for (const l of labels) {
      const [x, y] = to(l.x, l.z);
      const half = g.measureText(l.name).width / 2 + 3;
      let ly = y - 9;
      const clash = () => used.some(([ux, uy, uh]) => Math.abs(ux - x) < uh + half && Math.abs(uy - ly) < 16);
      for (let k = 1; k < 8 && clash(); k++) ly = y - 9 + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 17 + (k % 2 ? 8 : 0);
      used.push([x, ly, half]);
      this.blip(g, x, y, "#ffb347", 4);
      g.lineWidth = 3;
      g.strokeStyle = "#000";
      g.strokeText(l.name, x, ly);
      g.fillStyle = "#fff";
      g.fillText(l.name, x, ly);
    }
    for (const b of this.balls) if (b.visible) this.blip(g, ...to(b.position.x, b.position.z), "#ffe14d", 3);
    if (this.target) this.blip(g, ...to(this.target.x, this.target.z), "#ffd23c", 10);
    if (this.waypoint) this.blip(g, ...to(this.waypoint.x, this.waypoint.z), "#c86bff", 8);
    const p = this.playerPos();
    this.blip(g, ...to(p.x, p.z), "#3cf", 8);
  }

  clickBigMap(c: HTMLCanvasElement, u: number, v: number) {
    const s = c.width / this.bigView.w;
    const x = this.bigView.x + (u * c.width - c.width / 2) / s;
    const z = this.bigView.z + (v * c.height - c.height / 2) / s;
    this.waypoint = this.waypoint && dist2d(x, z, this.waypoint.x, this.waypoint.z) < 50 ? null : { x, z };
    this.gpsTimer = 0;
    this.updateGps(0);
    this.drawBigMap(c);
  }

  private updateGps(dt: number) {
    this.gpsTimer -= dt;
    const dest = this.target ?? this.waypoint;
    const p = this.playerPos();
    if (this.waypoint && dist2d(p.x, p.z, this.waypoint.x, this.waypoint.z) < 15) this.waypoint = null;
    if (!dest) this.gps = [];
    else if (this.gpsTimer <= 0) {
      this.gpsTimer = 1;
      this.gps = this.graph.path(this.graph.nearest(p.x, p.z), this.graph.nearest(dest.x, dest.z));
      if (this.gps.length > 1 && dist2d(p.x, p.z, this.gps[1].x, this.gps[1].z) < dist2d(this.gps[0].x, this.gps[0].z, this.gps[1].x, this.gps[1].z)) this.gps.shift();
      this.gps.push({ i: -1, x: dest.x, z: dest.z, adj: [], main: false });
    }
  }

  /* ================= loop ================= */
  private zone(x: number, z: number) {
    const s = this.world.signs.find((s) => dist2d(x, z, s.x, s.z) < 35);
    if (s) return s.name;
    if (dist2d(x, z, PITCH.x, PITCH.z) < 60) return "ملعب الحي";
    if (z < -150 && x > -500 && x < 700) return "الحي الجديد";
    if (z >= -150 && z < 180 && x > -900 && x < 200) return "وسط تالسينت";
    if (z > 180) return "ضفة الوادي";
    if (x < -900) return "المدخل الغربي";
    return "تالسينت";
  }

  private emit() {
    const p = this.playerPos();
    const h = Math.floor(this.hour);
    const m = Math.floor((this.hour - h) * 60);
    const fb = this.football;
    this.onHud({
      phase: this.phase,
      mission: this.missionName,
      objective: this.objective,
      subtitle: this.subtitle,
      banner: this.banner,
      prompt: this.prompt,
      money: this.money,
      wanted: this.wanted,
      speed: this.car ? Math.round(Math.abs(this.car.speed) * 3.6) : null,
      clock: `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`,
      zone: this.zone(p.x, p.z),
      score: fb.mode === "free" ? null : { us: fb.us, them: fb.them },
      timer: this.timerText,
      charge: this.charge,
      distance: this.target ? Math.round(dist2d(p.x, p.z, this.target.x, this.target.z)) : 0,
      balls: this.balls.filter((b) => !b.visible).length,
      fade: this.fade,
    });
  }

  private loop = (now: number) => {
    this.raf = requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    if (this.pressed.has("Escape") || this.pressed.has("KeyP")) {
      if (this.phase === "play") {
        this.pressed.clear();
        this.setPaused(true);
      }
    }
    if (this.phase === "paused") {
      this.pressed.clear();
      return;
    }
    if (dt <= 0) return;
    this.time += dt;

    if (this.phase === "play") {
      this.updatePlayer(dt);
      this.updateGps(dt);
    }
    const p = this.playerPos();
    const onFoot = !this.car;
    if (this.phase !== "play") {
      this.vx = this.vz = 0;
      this.player.locomote(0);
      this.audio.setEngine(false);
      this.audio.setSiren(0);
    }
    this.player.root.visible = onFoot;
    this.player.root.position.set(this.px, this.world.H(this.px, this.pz) + 0.1, this.pz);
    this.player.update(dt);
    const ballVisible = dist2d(p.x, p.z, PITCH.x, PITCH.z) < 300 || !!this.cine;
    this.football.update(dt, { x: this.px, z: this.pz, vx: this.vx, vz: this.vz, onFoot: onFoot && this.phase === "play", heading: this.player.heading }, ballVisible);
    this.updateTraffic(dt);
    this.updateWalkers(dt);
    if (this.phase === "play") this.updatePolice(dt);
    for (const n of this.npcs) n.update(dt);
    this.updateExtras(dt);

    if (this.target && this.phase === "play") {
      this.marker.visible = true;
      this.marker.position.set(this.target.x, this.world.H(this.target.x, this.target.z), this.target.z);
      this.marker.rotation.y += dt;
    } else this.marker.visible = false;

    // mission waiters
    for (const w of [...this.waiters]) {
      if (!this.waiters.includes(w)) continue;
      try {
        if (w.done()) {
          this.waiters.splice(this.waiters.indexOf(w), 1);
          w.res();
        }
      } catch (e) {
        this.waiters.splice(this.waiters.indexOf(w), 1);
        w.rej(e);
      }
    }

    this.updateCamera(dt);
    this.world.update(this.time, this.phase === "title" || this.cine ? this.camera.position : new THREE.Vector3(p.x, this.world.H(p.x, p.z), p.z));
    if (this.settings.quality === "low") this.renderer.render(this.scene, this.camera);
    else this.composer.render(dt);

    this.mapTimer -= dt;
    if (this.mapTimer < 0 && this.phase === "play") {
      this.mapTimer = 0.04;
      this.drawMinimap();
    }
    this.hudTimer -= dt;
    if (this.hudTimer < 0) {
      this.hudTimer = 0.07;
      this.emit();
    }
    // keep Enter for the awaiting dialogue, drop everything else
    this.pressed.clear();
  };

  dispose() {
    cancelAnimationFrame(this.raf);
    this.cleanup.forEach((f) => f());
    this.audio.dispose();
    this.renderer.dispose();
  }
}
