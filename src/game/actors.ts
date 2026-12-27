import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/examples/jsm/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/examples/jsm/utils/SkeletonUtils.js";
import { angleDiff, clamp } from "./util";

export const CHARS = ["osama", "player2", "player3", "man1", "man2", "woman", "police", "child"] as const;
export type CharId = (typeof CHARS)[number];
export const ANIMS = ["idle", "talk", "cheer", "walk", "run", "sprint", "fidle", "fwalk"] as const;
export type AnimId = "idle" | "talk" | "cheer" | "walk" | "run" | "sprint";

const models = new Map<string, GLTF>();
const clips = new Map<string, THREE.AnimationClip>();

export async function loadActors(onStep: () => void) {
  const loader = new GLTFLoader();
  await Promise.all([
    ...CHARS.map(async (c) => {
      models.set(c, await loader.loadAsync(`./models/${c}.glb`));
      onStep();
    }),
    ...ANIMS.map(async (a) => {
      clips.set(a, (await loader.loadAsync(`./models/a_${a}.glb`)).animations[0]);
      onStep();
    }),
  ]);
}

const tmpQ = new THREE.Quaternion();
const tmpQ2 = new THREE.Quaternion();
const axis = new THREE.Vector3();

export class Actor {
  root = new THREE.Group();
  private mixer: THREE.AnimationMixer;
  private actions = new Map<AnimId, THREE.AnimationAction>();
  private current: AnimId = "idle";
  private bones: Record<string, THREE.Object3D> = {};
  heading = 0;
  kickT = -1;
  diveT = -1;
  diveSide = 1;

  constructor(public id: CharId, scene: THREE.Scene, tint?: THREE.ColorRepresentation) {
    const model = SkeletonUtils.clone(models.get(id)!.scene);
    model.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        const m = o as THREE.Mesh;
        m.castShadow = true;
        m.receiveShadow = true;
        m.frustumCulled = false;
        if (tint) {
          const mat = m.material as THREE.MeshStandardMaterial;
          if (mat.name.includes("body")) {
            const c = mat.clone();
            c.color.set(tint);
            m.material = c;
          }
        }
      }
      if (o.name.startsWith("Bip01")) this.bones[o.name] = o;
    });
    this.root.add(model);
    scene.add(this.root);
    this.mixer = new THREE.AnimationMixer(model);
    const restY = this.bones["Bip01"]?.position.y || 0.9;
    const female = id === "woman";
    for (const a of ["idle", "talk", "cheer", "walk", "run", "sprint"] as AnimId[]) {
      const source = female && a === "idle" ? "fidle" : female && a === "walk" ? "fwalk" : a;
      const clip = clips.get(source)!.clone();
      // fit hip height to this skeleton
      for (const t of clip.tracks)
        if (t.name === "Bip01.position") for (let i = 0; i < t.values.length; i++) t.values[i] *= restY / 0.898;
        else if (t.name.endsWith(".position") && id === "child") for (let i = 0; i < t.values.length; i++) t.values[i] *= restY / 0.898;
      this.actions.set(a, this.mixer.clipAction(clip));
    }
    const first = this.actions.get("idle")!;
    first.play();
    first.time = Math.random() * 5;
  }

  play(a: AnimId, speed = 1) {
    const next = this.actions.get(a)!;
    next.timeScale = speed;
    if (a === this.current) return;
    next.reset().play();
    this.actions.get(this.current)!.crossFadeTo(next, 0.22, false);
    this.current = a;
  }

  /** choose the locomotion clip that matches a ground speed (m/s) */
  locomote(speed: number) {
    if (speed < 0.2) this.play("idle");
    else if (speed < 2) this.play("walk", clamp(speed / 1.05, 0.8, 1.7));
    else if (speed < 5.2) this.play("run", clamp(speed / 3.3, 0.8, 1.4));
    else this.play("sprint", clamp(speed / 6.2, 0.8, 1.15));
  }

  turnTo(target: number, rate: number) {
    this.heading += clamp(angleDiff(this.heading, target), -rate, rate);
  }

  private swing(bone: string, angle: number) {
    const b = this.bones[bone];
    if (!b?.parent) return;
    axis.set(Math.cos(this.heading), 0, -Math.sin(this.heading));
    b.parent.getWorldQuaternion(tmpQ);
    tmpQ2.setFromAxisAngle(axis, angle);
    const parentInv = tmpQ.clone().invert();
    b.quaternion.premultiply(parentInv.multiply(tmpQ2).multiply(tmpQ));
  }

  update(dt: number) {
    this.mixer.update(dt);
    this.root.rotation.set(0, this.heading, 0, "YXZ");
    if (this.kickT >= 0) {
      this.kickT += dt;
      const k = this.kickT / 0.45;
      if (k >= 1) this.kickT = -1;
      else {
        const thigh = k < 0.35 ? (k / 0.35) * 0.8 : k < 0.65 ? 0.8 - ((k - 0.35) / 0.3) * 2.1 : -1.3 * (1 - (k - 0.65) / 0.35);
        this.root.updateMatrixWorld(true);
        this.swing("Bip01_R_Thigh", thigh);
        this.root.updateMatrixWorld(true);
        this.swing("Bip01_R_Calf", k < 0.5 ? 1.1 * Math.sin(k * Math.PI * 2) : 0);
      }
    }
    if (this.diveT >= 0) {
      this.diveT += dt;
      const k = this.diveT / 1.1;
      if (k >= 1) this.diveT = -1;
      else this.root.rotation.z = Math.sin(k * Math.PI) * 1.15 * this.diveSide;
    }
  }

  dispose() {
    this.root.removeFromParent();
    this.mixer.stopAllAction();
  }
}
