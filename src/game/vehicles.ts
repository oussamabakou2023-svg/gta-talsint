import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { canvasTexture, clamp, lerp } from "./util";
import type { World } from "./world";

export type CarKind = "sedan" | "hatch" | "pickup" | "police" | "taxi";

const glass = new THREE.MeshStandardMaterial({ color: 0x0e1a24, roughness: 0.04, metalness: 0.9 });
const black = new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.9 });
const chrome = new THREE.MeshStandardMaterial({ color: 0xd8dde0, roughness: 0.15, metalness: 1 });
const plate = () =>
  new THREE.MeshStandardMaterial({
    map: canvasTexture(128, 32, (g) => {
      g.fillStyle = "#f3f3f3";
      g.fillRect(0, 0, 128, 32);
      g.fillStyle = "#111";
      g.font = "bold 22px sans-serif";
      g.textAlign = "center";
      g.fillText(`${10000 + Math.floor(Math.random() * 89999)} | أ | 48`, 64, 24);
    }),
  });

/** extrude a side profile (z forward, y up) across the car width */
function extrude(points: [number, number][], width: number, bevel: number) {
  const s = new THREE.Shape(points.map(([z, y]) => new THREE.Vector2(z, y)));
  const g = new THREE.ExtrudeGeometry(s, { depth: width - bevel * 2, bevelEnabled: true, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 3, steps: 1 });
  g.translate(0, 0, -(width - bevel * 2) / 2);
  g.rotateY(-Math.PI / 2);
  return g;
}

export class Car {
  root = new THREE.Group();
  private body = new THREE.Group();
  private wheels: THREE.Object3D[] = [];
  private steerPivots: THREE.Object3D[] = [];
  private tail: THREE.MeshStandardMaterial;
  private head: THREE.MeshStandardMaterial;
  private beacons: THREE.MeshStandardMaterial[] = [];
  speed = 0;
  heading = 0;
  steer = 0;
  x = 0;
  z = 0;
  private spin = 0;

  constructor(public kind: CarKind, color: number, scene: THREE.Scene) {
    const paint = new THREE.MeshPhysicalMaterial({ color, roughness: 0.3, metalness: 0.5, clearcoat: 1, clearcoatRoughness: 0.08 });
    const add = (g: THREE.BufferGeometry, m: THREE.Material, x = 0, y = 0, z = 0, parent: THREE.Object3D = this.body) => {
      const o = new THREE.Mesh(g, m);
      o.position.set(x, y, z);
      o.castShadow = true;
      parent.add(o);
      return o;
    };
    // lower body with wheel arches
    const lower: [number, number][] = [[-2.15, 0.42], [-1.77, 0.34]];
    const arch = (cz: number) => {
      for (let i = 0; i <= 8; i++) {
        const a = Math.PI - (i / 8) * Math.PI;
        lower.push([cz + Math.cos(a) * 0.43, 0.34 + Math.sin(a) * 0.43]);
      }
    };
    arch(-1.34);
    arch(1.36);
    lower.push([2.12, 0.4], [2.18, 0.68], [2.02, 0.84], [0.9, 0.98], [-1.55, 1.0], [-2.1, 0.94], [-2.2, 0.68]);
    add(extrude(lower, 1.8, 0.09), paint);
    // cabin
    const cab: [number, number][] =
      kind === "hatch" ? [[0.95, 0.95], [0.25, 1.52], [-1.55, 1.52], [-2.05, 0.95]] : kind === "pickup" ? [[1.0, 0.95], [0.45, 1.66], [-0.55, 1.66], [-0.68, 0.95]] : [[0.95, 0.95], [0.28, 1.5], [-0.95, 1.5], [-1.6, 0.95]];
    add(extrude(cab, 1.62, 0.07), glass);
    const roofZ0 = cab[1][0];
    const roofZ1 = cab[2][0];
    const roofY = cab[1][1];
    add(new RoundedBoxGeometry(1.64, 0.09, roofZ0 - roofZ1 + 0.14, 2, 0.04), kind === "taxi" ? new THREE.MeshStandardMaterial({ color: 0xe9d9ae, roughness: 0.4 }) : paint, 0, roofY + 0.06, (roofZ0 + roofZ1) / 2);
    for (const sx of [-0.815, 0.815]) {
      add(new THREE.BoxGeometry(0.06, roofY - 0.95, 0.09), paint, sx, (roofY + 0.95) / 2, (roofZ0 + roofZ1) / 2);
      add(new THREE.BoxGeometry(0.2, 0.12, 0.14), paint, sx * 1.2, 1.05, cab[0][0] - 0.1);
      add(new THREE.BoxGeometry(0.02, 0.04, 0.18), chrome, sx * 1.11, 0.86, -0.3);
    }
    if (kind === "pickup") for (const sx of [-0.86, 0.86]) add(new THREE.BoxGeometry(0.08, 0.32, 1.45), paint, sx, 1.14, -1.42);
    add(new RoundedBoxGeometry(1.86, 0.2, 0.22, 2, 0.08), black, 0, 0.47, 2.15);
    add(new RoundedBoxGeometry(1.86, 0.2, 0.22, 2, 0.08), black, 0, 0.5, -2.17);
    add(new THREE.BoxGeometry(0.72, 0.2, 0.05), black, 0, 0.72, 2.24);
    for (let i = -2; i <= 2; i++) add(new THREE.BoxGeometry(0.68, 0.012, 0.02), chrome, 0, 0.72 + i * 0.04, 2.27);
    this.head = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff1c8, emissiveIntensity: 0.3, roughness: 0.1 });
    this.tail = new THREE.MeshStandardMaterial({ color: 0x8a0d0d, emissive: 0xff1500, emissiveIntensity: 0.3 });
    for (const sx of [-0.62, 0.62]) {
      add(new RoundedBoxGeometry(0.36, 0.17, 0.08, 2, 0.04), this.head, sx, 0.72, 2.22);
      add(new RoundedBoxGeometry(0.4, 0.16, 0.08, 2, 0.04), this.tail, sx, 0.8, -2.25);
    }
    const pm = plate();
    add(new THREE.PlaneGeometry(0.6, 0.15), pm, 0, 0.48, 2.27);
    add(new THREE.PlaneGeometry(0.6, 0.15), pm, 0, 0.72, -2.3).rotation.y = Math.PI;
    if (kind === "police") {
      for (const sx of [-0.91, 0.91]) add(new THREE.BoxGeometry(0.02, 0.2, 2.2), new THREE.MeshStandardMaterial({ color: 0x1450a8 }), sx, 0.7, 0);
      for (const sx of [-0.32, 0.32]) {
        const m = new THREE.MeshStandardMaterial({ color: sx < 0 ? 0xff2020 : 0x2050ff, emissive: sx < 0 ? 0xff0000 : 0x0040ff, emissiveIntensity: 0.2 });
        this.beacons.push(m);
        add(new RoundedBoxGeometry(0.5, 0.16, 0.28, 2, 0.05), m, sx, roofY + 0.18, -0.3);
      }
    }
    if (kind === "taxi") add(new RoundedBoxGeometry(0.6, 0.2, 0.24, 2, 0.05), new THREE.MeshStandardMaterial({ color: 0xffd24a, emissive: 0x664400 }), 0, roofY + 0.2, -0.3);
    this.root.add(this.body);
    // wheels
    const tyre = new THREE.TorusGeometry(0.26, 0.11, 10, 24);
    tyre.rotateY(Math.PI / 2);
    const rim = new THREE.CylinderGeometry(0.21, 0.21, 0.16, 18);
    rim.rotateZ(Math.PI / 2);
    for (const [wx, wz] of [[-0.83, 1.36], [0.83, 1.36], [-0.83, -1.34], [0.83, -1.34]]) {
      const pivot = new THREE.Group();
      pivot.position.set(wx, 0.37, wz);
      const wheel = new THREE.Group();
      add(tyre, black, 0, 0, 0, wheel);
      add(rim, chrome, 0, 0, 0, wheel);
      for (let i = 0; i < 3; i++) add(new THREE.BoxGeometry(0.17, 0.05, 0.4), black, 0, 0, 0, wheel).rotation.x = (i * Math.PI) / 3;
      pivot.add(wheel);
      this.root.add(pivot);
      this.wheels.push(wheel);
      if (wz > 0) this.steerPivots.push(pivot);
    }
    this.root.rotation.order = "YXZ";
    scene.add(this.root);
  }

  place(x: number, z: number, heading: number) {
    this.x = x;
    this.z = z;
    this.heading = heading;
    this.speed = 0;
  }

  /** arcade driving; throttle/steer in -1..1. Returns impact speed if something was hit. */
  drive(dt: number, throttle: number, steer: number, brake: boolean, world: World, offroad: boolean) {
    const max = (this.kind === "police" ? 29 : 31) * (offroad ? 0.65 : 1);
    if (throttle > 0) this.speed += (this.speed < 0 ? 22 : 11 * (1 - Math.max(0, this.speed) / (max * 1.15))) * throttle * dt;
    else if (throttle < 0) this.speed += (this.speed > 0 ? 22 : 7) * throttle * dt;
    else this.speed -= Math.sign(this.speed) * Math.min(Math.abs(this.speed), 3 * dt);
    if (brake) this.speed -= Math.sign(this.speed) * Math.min(Math.abs(this.speed), 26 * dt);
    if (this.speed > max) this.speed = Math.max(max, this.speed - 12 * dt);
    this.speed = Math.max(this.speed, -9);
    this.steer = lerp(this.steer, steer, Math.min(1, dt * 8));
    const grip = clamp(Math.abs(this.speed) / 6, 0, 1) * (brake ? 1.5 : 1);
    const rate = lerp(2.2, 0.85, clamp(Math.abs(this.speed) / 30, 0, 1));
    this.heading -= this.steer * grip * rate * Math.sign(this.speed) * dt;
    this.x += Math.sin(this.heading) * this.speed * dt;
    this.z += Math.cos(this.heading) * this.speed * dt;
    let impact = 0;
    for (const off of [1.35, -1.35]) {
      const p = { x: this.x + Math.sin(this.heading) * off, z: this.z + Math.cos(this.heading) * off };
      const ox = p.x;
      const oz = p.z;
      if (world.colliders.resolve(p, 1.0)) {
        this.x += p.x - ox;
        this.z += p.z - oz;
        const nl = Math.hypot(p.x - ox, p.z - oz) || 1;
        const into = Math.abs(((p.x - ox) * Math.sin(this.heading) + (p.z - oz) * Math.cos(this.heading)) / nl);
        impact = Math.max(impact, Math.abs(this.speed) * into);
        this.speed *= 1 - 0.75 * into;
        // glance off walls
        this.heading += ((p.x - ox) * Math.cos(this.heading) - (p.z - oz) * Math.sin(this.heading)) * Math.sign(off) * Math.sign(this.speed) * 0.08;
      }
    }
    this.x = clamp(this.x, -1850, 1850);
    this.z = clamp(this.z, -1850, 1850);
    this.tail.emissiveIntensity = brake || throttle < 0 ? 3 : 0.3;
    return impact;
  }

  sync(dt: number, world: World, t: number, night: boolean) {
    const s = Math.sin(this.heading);
    const c = Math.cos(this.heading);
    const f = world.H(this.x + s * 1.35, this.z + c * 1.35);
    const b = world.H(this.x - s * 1.35, this.z - c * 1.35);
    const l = world.H(this.x + c * 0.83, this.z - s * 0.83);
    const r = world.H(this.x - c * 0.83, this.z + s * 0.83);
    this.root.position.set(this.x, (f + b) / 2 + 0.13, this.z);
    this.root.rotation.set(-Math.atan2(f - b, 2.7), this.heading, Math.atan2(l - r, 1.66));
    this.body.rotation.z = lerp(this.body.rotation.z, this.steer * clamp(this.speed / 30, -1, 1) * 0.07, Math.min(1, dt * 6));
    this.spin += (this.speed / 0.37) * dt;
    for (const w of this.wheels) w.rotation.x = this.spin;
    for (const p of this.steerPivots) p.rotation.y = -this.steer * 0.45;
    this.head.emissiveIntensity = night ? 4 : 0.3;
    this.beacons.forEach((m, i) => (m.emissiveIntensity = Math.floor(t * 6) % 2 === i ? 6 : 0.1));
  }

  dispose() {
    this.root.removeFromParent();
  }
}
