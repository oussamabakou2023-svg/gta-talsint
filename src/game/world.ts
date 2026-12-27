import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { Sky } from "three/examples/jsm/objects/Sky.js";
import { canvasTexture, clamp, dist2d, lerp, rng, segDist, type P2 } from "./util";

export interface MapData {
  roads: { k: string; p: P2[]; n: string }[];
  buildings: { p: P2[]; n: string; a: string }[];
  water: { k: string; p: P2[] }[];
  land: { k: string; p: P2[] }[];
  pois: { x: number; z: number; name: string; t: string }[];
  terrain: { size: number; n: number; base: number; h: number[] };
}

export interface Box {
  x: number;
  z: number;
  hx: number;
  hz: number;
  a: number;
}

export const ROAD_W: Record<string, number> = { primary: 10, secondary: 8, tertiary: 7, unclassified: 6.5, residential: 6, track: 3.4 };
export const PITCH = { x: 0, z: -250, hx: 34, hz: 22 };
export const HOME = { x: -62, z: -420 };
const LIMIT = 1900;
const CHUNK = 220;

export class Colliders {
  private grid = new Map<string, Box[]>();
  add(b: Box) {
    const r = Math.hypot(b.hx, b.hz);
    for (let i = Math.floor((b.x - r) / 20); i <= Math.floor((b.x + r) / 20); i++)
      for (let j = Math.floor((b.z - r) / 20); j <= Math.floor((b.z + r) / 20); j++) {
        const k = i + "," + j;
        if (!this.grid.has(k)) this.grid.set(k, []);
        this.grid.get(k)!.push(b);
      }
  }
  near(x: number, z: number) {
    return this.grid.get(Math.floor(x / 20) + "," + Math.floor(z / 20)) ?? [];
  }
  /** push a circle out of all boxes; returns true when something was hit */
  resolve(p: { x: number; z: number }, r: number) {
    let hit = false;
    for (let i = Math.floor((p.x - r) / 20); i <= Math.floor((p.x + r) / 20); i++)
      for (let j = Math.floor((p.z - r) / 20); j <= Math.floor((p.z + r) / 20); j++)
        for (const b of this.grid.get(i + "," + j) ?? []) {
          const c = Math.cos(b.a);
          const s = Math.sin(b.a);
          const dx = p.x - b.x;
          const dz = p.z - b.z;
          let lx = dx * c + dz * s;
          let lz = -dx * s + dz * c;
          const cx = clamp(lx, -b.hx, b.hx);
          const cz = clamp(lz, -b.hz, b.hz);
          const d = Math.hypot(lx - cx, lz - cz);
          if (d >= r) continue;
          hit = true;
          if (d > 1e-4) {
            lx = cx + ((lx - cx) / d) * r;
            lz = cz + ((lz - cz) / d) * r;
          } else if (b.hx - Math.abs(lx) < b.hz - Math.abs(lz)) lx = Math.sign(lx || 1) * (b.hx + r);
          else lz = Math.sign(lz || 1) * (b.hz + r);
          p.x = b.x + lx * c - lz * s;
          p.z = b.z + lx * s + lz * c;
        }
    return hit;
  }
  inside(x: number, z: number, y: number, ground: number) {
    if (y - ground > 7) return false;
    for (const b of this.near(x, z)) {
      const c = Math.cos(b.a);
      const s = Math.sin(b.a);
      const dx = x - b.x;
      const dz = z - b.z;
      if (Math.abs(dx * c + dz * s) < b.hx + 0.3 && Math.abs(-dx * s + dz * c) < b.hz + 0.3) return true;
    }
    return false;
  }
}

export type Textures = Record<string, THREE.Texture>;

export interface World {
  H: (x: number, z: number) => number;
  colliders: Colliders;
  sun: THREE.DirectionalLight;
  setTime: (hour: number) => void;
  update: (t: number, focus: THREE.Vector3) => void;
  goals: { x: number; z: number; dir: number }[];
  signs: { x: number; z: number; name: string }[];
}

export function buildWorld(scene: THREE.Scene, renderer: THREE.WebGLRenderer, data: MapData, tex: Textures): World {
  const rand = rng(1997);
  const T = data.terrain;
  const N = T.n;
  const cell = T.size / (N - 1);
  const h = T.h.slice();

  // flatten the football ground and the family house lot
  const flatten = (cx: number, cz: number, rx: number, rz: number) => {
    const ci = Math.round((cx + T.size / 2) / cell);
    const cj = Math.round((cz + T.size / 2) / cell);
    const level = h[cj * N + ci];
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        const x = i * cell - T.size / 2;
        const z = j * cell - T.size / 2;
        const d = Math.max(Math.abs(x - cx) - rx, Math.abs(z - cz) - rz, 0);
        if (d < 45) h[j * N + i] = lerp(level, h[j * N + i], d <= cell ? 0 : (d - cell) / (45 - cell));
      }
  };
  flatten(PITCH.x, PITCH.z, PITCH.hx + 6, PITCH.hz + 6);

  const H = (x: number, z: number) => {
    const fx = clamp((x + T.size / 2) / cell, 0, N - 1.001);
    const fz = clamp((z + T.size / 2) / cell, 0, N - 1.001);
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const u = fx - i;
    const v = fz - j;
    const a = h[j * N + i];
    const b = h[j * N + i + 1];
    const c = h[(j + 1) * N + i];
    const d = h[(j + 1) * N + i + 1];
    return u + v <= 1 ? a + (b - a) * u + (c - a) * v : d + (c - d) * (1 - u) + (b - d) * (1 - v);
  };

  const colliders = new Colliders();
  const tile = (t: THREE.Texture, rx: number, ry: number) => {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(rx, ry);
    t.anisotropy = 8;
    return t;
  };

  /* ---------- terrain ---------- */
  {
    const pos: number[] = [];
    const uv: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const c = new THREE.Color();
    for (let j = 0; j < N; j++)
      for (let i = 0; i < N; i++) {
        const x = i * cell - T.size / 2;
        const z = j * cell - T.size / 2;
        const y = h[j * N + i];
        pos.push(x, y, z);
        uv.push(x / 9, z / 9);
        const slope = Math.abs(h[j * N + Math.min(i + 1, N - 1)] - y) + Math.abs(h[Math.min(j + 1, N - 1) * N + i] - y);
        const n = 0.5 + 0.5 * Math.sin(x * 0.013 + Math.sin(z * 0.017) * 2) * Math.cos(z * 0.011);
        c.setRGB(1.25, 1.08, 0.9).lerp(new THREE.Color(1.55, 1.35, 1.05), n);
        if (slope > 3) c.lerp(new THREE.Color(1.0, 0.85, 0.72), clamp((slope - 3) / 6, 0, 1));
        col.push(c.r, c.g, c.b);
      }
    for (let j = 0; j < N - 1; j++)
      for (let i = 0; i < N - 1; i++) {
        const a = j * N + i;
        idx.push(a, a + N, a + 1, a + 1, a + N, a + N + 1);
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ map: tile(tex.ground, 1, 1), normalMap: tile(tex.ground_n, 1, 1), vertexColors: true, roughness: 1 }));
    m.receiveShadow = true;
    scene.add(m);
  }

  /* ---------- distant mountains ---------- */
  for (const [R, height, color] of [[2600, 190, 0x9a6f55], [3300, 360, 0x8b7a86]] as const) {
    const seg = 180;
    const rows = 6;
    const pos: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2;
      const peak = height * (0.55 + 0.25 * Math.sin(a * 5 + R) + 0.15 * Math.sin(a * 13) + 0.08 * Math.sin(a * 37));
      for (let k = 0; k < rows; k++) {
        const f = k / (rows - 1);
        const r = R + f * 500 + Math.sin(a * 29 + k * 2) * 40;
        const y = -40 + Math.sin(f * Math.PI * 0.62) * peak * (1 + 0.12 * Math.sin(a * 61 + k * 4));
        pos.push(Math.cos(a) * r, y, Math.sin(a) * r);
      }
    }
    for (let i = 0; i < seg; i++)
      for (let k = 0; k < rows - 1; k++) {
        const a = i * rows + k;
        idx.push(a, a + 1, a + rows, a + 1, a + rows + 1, a + rows);
      }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    const flat = g.toNonIndexed();
    flat.computeVertexNormals();
    scene.add(new THREE.Mesh(flat, new THREE.MeshStandardMaterial({ color, roughness: 1, side: THREE.DoubleSide })));
  }

  /* ---------- roads & wadi ---------- */
  const ribbon = (pts: P2[], width: number, lift: number, uvScale: number) => {
    const fine: P2[] = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const [ax, az] = pts[i];
      const [bx, bz] = pts[i + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 4));
      for (let k = 0; k < n; k++) fine.push([lerp(ax, bx, k / n), lerp(az, bz, k / n)]);
    }
    fine.push(pts[pts.length - 1]);
    const pos: number[] = [];
    const uv: number[] = [];
    const nor: number[] = [];
    const idx: number[] = [];
    let along = 0;
    const COLS = 5;
    for (let i = 0; i < fine.length; i++) {
      const p = fine[i];
      const a = fine[Math.max(0, i - 1)];
      const b = fine[Math.min(fine.length - 1, i + 1)];
      let tx = b[0] - a[0];
      let tz = b[1] - a[1];
      const l = Math.hypot(tx, tz) || 1;
      tx /= l;
      tz /= l;
      if (i) along += Math.hypot(p[0] - a[0], p[1] - a[1]);
      for (let c = 0; c < COLS; c++) {
        const o = (c / (COLS - 1) - 0.5) * width;
        const x = p[0] - tz * o;
        const z = p[1] + tx * o;
        pos.push(x, H(x, z) + lift, z);
        uv.push(c / (COLS - 1), along / uvScale);
        nor.push(0, 1, 0);
      }
      if (i)
        for (let c = 0; c < COLS - 1; c++) {
          const q = (i - 1) * COLS + c;
          idx.push(q, q + 1, q + COLS, q + 1, q + COLS + 1, q + COLS);
        }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(idx);
    return g;
  };

  const clipLine = (pts: P2[]) => {
    const out: P2[][] = [];
    let cur: P2[] = [];
    for (const p of pts) {
      if (Math.abs(p[0]) < LIMIT && Math.abs(p[1]) < LIMIT) cur.push(p);
      else {
        if (cur.length > 1) out.push(cur);
        cur = [];
      }
    }
    if (cur.length > 1) out.push(cur);
    return out;
  };

  const roadSegs: { a: P2; b: P2; w: number; k: string }[] = [];
  {
    const paved: THREE.BufferGeometry[] = [];
    const lines: THREE.BufferGeometry[] = [];
    const walks: THREE.BufferGeometry[] = [];
    const dirt: THREE.BufferGeometry[] = [];
    let n = 0;
    for (const r of data.roads) {
      const w = ROAD_W[r.k] ?? 5;
      for (const part of clipLine(r.p)) {
        for (let i = 0; i < part.length - 1; i++) roadSegs.push({ a: part[i], b: part[i + 1], w, k: r.k });
        const lift = 0.14 + (n++ % 7) * 0.006;
        if (r.k === "track") dirt.push(ribbon(part, w, lift - 0.04, 5));
        else paved.push(ribbon(part, w, lift + (r.k === "primary" ? 0.05 : 0), 7));
        if (r.k === "primary" || r.k === "secondary") {
          lines.push(ribbon(part, 0.18, lift + 0.1, 6));
          walks.push(ribbon(part, w + 4.4, 0.08, 4));
        }
      }
    }
    const mk = (list: THREE.BufferGeometry[], mat: THREE.Material) => {
      if (!list.length) return;
      const m = new THREE.Mesh(mergeGeometries(list), mat);
      m.receiveShadow = true;
      scene.add(m);
    };
    const off = (k: number) => ({ polygonOffset: true, polygonOffsetFactor: -k, polygonOffsetUnits: -k });
    mk(walks, new THREE.MeshStandardMaterial({ map: tile(tex.stone.clone(), 3, 1), color: 0xd9b8a0, roughness: 1, ...off(1) }));
    mk(dirt, new THREE.MeshStandardMaterial({ map: tile(tex.gravel.clone(), 1, 1), color: 0xd2ae86, roughness: 1, ...off(2) }));
    mk(paved, new THREE.MeshStandardMaterial({ map: tile(tex.asphalt, 1.5, 1.5), normalMap: tile(tex.asphalt_n, 1.5, 1.5), color: 0xa5a2a0, roughness: 0.92, ...off(3) }));
    const dashes = canvasTexture(8, 64, (g) => {
      g.fillStyle = "#e9e4d2";
      g.fillRect(0, 0, 8, 36);
    });
    dashes.wrapT = THREE.RepeatWrapping;
    mk(lines, new THREE.MeshStandardMaterial({ map: dashes, transparent: true, alphaTest: 0.5, roughness: 0.8, ...off(5) }));
  }

  const waterTex = canvasTexture(128, 128, (g) => {
    g.fillStyle = "#4d7f7a";
    g.fillRect(0, 0, 128, 128);
    for (let i = 0; i < 160; i++) {
      g.strokeStyle = `rgba(220,240,235,${rand() * 0.25})`;
      g.beginPath();
      const x = rand() * 128;
      const y = rand() * 128;
      g.moveTo(x, y);
      g.quadraticCurveTo(x + 5, y + 4, x + 2, y + 16);
      g.stroke();
    }
  });
  waterTex.wrapS = waterTex.wrapT = THREE.RepeatWrapping;
  {
    const beds: THREE.BufferGeometry[] = [];
    const streams: THREE.BufferGeometry[] = [];
    for (const w of data.water)
      for (const part of clipLine(w.p)) {
        beds.push(ribbon(part, 30, 0.04, 14));
        streams.push(ribbon(part, 9, 0.11, 10));
      }
    const bed = new THREE.Mesh(mergeGeometries(beds), new THREE.MeshStandardMaterial({ map: tile(tex.rocks, 3, 1), color: 0xd8bc98, roughness: 1, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
    bed.receiveShadow = true;
    scene.add(bed);
    scene.add(new THREE.Mesh(mergeGeometries(streams), new THREE.MeshStandardMaterial({ map: waterTex, roughness: 0.08, metalness: 0.5, transparent: true, opacity: 0.85, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })));
  }

  /* ---------- spatial helpers ---------- */
  const segGrid = new Map<string, typeof roadSegs>();
  for (const s of roadSegs) {
    const x0 = Math.floor((Math.min(s.a[0], s.b[0]) - 20) / 40);
    const x1 = Math.floor((Math.max(s.a[0], s.b[0]) + 20) / 40);
    const z0 = Math.floor((Math.min(s.a[1], s.b[1]) - 20) / 40);
    const z1 = Math.floor((Math.max(s.a[1], s.b[1]) + 20) / 40);
    for (let i = x0; i <= x1; i++)
      for (let j = z0; j <= z1; j++) {
        const k = i + "," + j;
        if (!segGrid.has(k)) segGrid.set(k, []);
        segGrid.get(k)!.push(s);
      }
  }
  const roadClear = (x: number, z: number, r: number) =>
    (segGrid.get(Math.floor(x / 40) + "," + Math.floor(z / 40)) ?? []).every((s) => segDist(x, z, s.a, s.b) > s.w / 2 + r);
  const waterSegs = data.water.flatMap((w) => w.p.slice(1).map((b, i) => [w.p[i], b] as [P2, P2]));
  const waterDist = (x: number, z: number) => waterSegs.reduce((m, [a, b]) => Math.min(m, segDist(x, z, a, b)), 1e9);

  const placed: { x: number; z: number; r: number }[] = [];
  const placedGrid = new Map<string, typeof placed>();
  const occupy = (x: number, z: number, r: number) => {
    const k = Math.floor(x / 30) + "," + Math.floor(z / 30);
    if (!placedGrid.has(k)) placedGrid.set(k, []);
    placedGrid.get(k)!.push({ x, z, r });
  };
  const free = (x: number, z: number, r: number) => {
    if (Math.abs(x - PITCH.x) < PITCH.hx + 14 + r && Math.abs(z - PITCH.z) < PITCH.hz + 14 + r) return false;
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++)
        for (const p of placedGrid.get(Math.floor(x / 30) + i + "," + (Math.floor(z / 30) + j)) ?? []) if (dist2d(x, z, p.x, p.z) < p.r + r) return false;
    return true;
  };

  /* ---------- building kit ---------- */
  const chunks = new Map<string, Record<string, THREE.BufferGeometry[]>>();
  const push = (x: number, z: number, mat: string, g: THREE.BufferGeometry) => {
    const k = Math.floor(x / CHUNK) + "," + Math.floor(z / CHUNK);
    if (!chunks.has(k)) chunks.set(k, {});
    const c = chunks.get(k)!;
    (c[mat] ??= []).push(g);
  };
  const paint = (g: THREE.BufferGeometry, color: THREE.ColorRepresentation) => {
    const c = new THREE.Color(color);
    const n = g.attributes.position.count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) arr.set([c.r, c.g, c.b], i * 3);
    g.setAttribute("color", new THREE.BufferAttribute(arr, 3));
    return g;
  };
  /** box with texture coordinates in metres */
  const box = (w: number, hh: number, d: number, color: THREE.ColorRepresentation) => {
    const g = new THREE.BoxGeometry(w, hh, d);
    const uv = g.attributes.uv;
    const dims = [[d, hh], [d, hh], [w, d], [w, d], [w, hh], [w, hh]];
    for (let f = 0; f < 6; f++) for (let v = 0; v < 4; v++) uv.setXY(f * 4 + v, (uv.getX(f * 4 + v) * dims[f][0]) / 3.5, (uv.getY(f * 4 + v) * dims[f][1]) / 3.5);
    return paint(g, color);
  };
  const plane = (w: number, hh: number) => paint(new THREE.PlaneGeometry(w, hh), 0xffffff);

  const WALLS = [0xe8b48e, 0xd99272, 0xf0d2a8, 0xc9785e, 0xf4e3c6, 0xe3a27f, 0xdcb996, 0xefbfa0, 0xf6ead8, 0xc98f6a];

  const house = (cx: number, cz: number, ang: number, w: number, d: number, floors: number, color: number, detail = true) => {
    // local +z is the front of the house
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    const fh = 3.1;
    const hh = floors * fh + rand() * 0.4;
    const base = Math.min(H(cx - w / 2, cz), H(cx + w / 2, cz), H(cx, cz - d / 2), H(cx, cz + d / 2), H(cx, cz));
    const at = (mat: string, g: THREE.BufferGeometry, lx: number, y: number, lz: number, ry = 0) => {
      g.rotateY(ry);
      g.translate(lx, y, lz);
      g.rotateY(-ang);
      g.translate(cx, base, cz);
      push(cx, cz, mat, g);
    };
    at("wall", box(w, hh + 1, d, color), 0, hh / 2 - 0.5, 0);
    at("roof", box(w - 0.3, 0.12, d - 0.3, 0xc7b2a0), 0, hh + 0.02, 0);
    const trim = new THREE.Color(color).multiplyScalar(0.72);
    at("wall", box(w + 0.2, 0.7, 0.25, trim), 0, hh + 0.3, d / 2);
    at("wall", box(w + 0.2, 0.7, 0.25, trim), 0, hh + 0.3, -d / 2);
    at("wall", box(0.25, 0.7, d, trim), w / 2, hh + 0.3, 0);
    at("wall", box(0.25, 0.7, d, trim), -w / 2, hh + 0.3, 0);
    at("wall", box(w + 0.1, 0.8, d + 0.1, trim), 0, 0.15, 0);
    colliders.add({ x: cx, z: cz, hx: w / 2 + 0.1, hz: d / 2 + 0.1, a: Math.atan2(s, c) });
    if (!detail) return;
    const doorX = (rand() - 0.5) * (w - 3);
    at("wall", box(1.9, 2.8, 0.12, 0xf3ead9), doorX, 1.35, d / 2 + 0.01);
    at(rand() < 0.5 ? "doorB" : "door", plane(1.35, 2.35), doorX, 1.18, d / 2 + 0.085);
    const win = rand() < 0.6 ? "winB" : "winG";
    const nx = Math.max(2, Math.floor(w / 3));
    for (let f = 0; f < floors; f++) {
      for (let i = 0; i < nx; i++) {
        const lx = -w / 2 + (w / nx) * (i + 0.5);
        if (f > 0 || Math.abs(lx - doorX) > 1.8) at(win, plane(1.2, 1.45), lx, f * fh + 1.75, d / 2 + 0.03);
        at(win, plane(1.0, 1.2), lx, f * fh + 1.75, -d / 2 - 0.03, Math.PI);
      }
      at(win, plane(1.0, 1.2), w / 2 + 0.03, f * fh + 1.75, 0, Math.PI / 2);
      at(win, plane(1.0, 1.2), -w / 2 - 0.03, f * fh + 1.75, 0, -Math.PI / 2);
      if (f > 0 && rand() < 0.45) {
        at("wall", box(w * 0.55, 0.18, 0.9, trim), 0, f * fh + 0.1, d / 2 + 0.45);
        at("metal", box(w * 0.55, 0.07, 0.05, 0x222222), 0, f * fh + 1.1, d / 2 + 0.88);
        for (let b = -w * 0.27; b <= w * 0.27; b += 0.4) at("metal", box(0.04, 0.95, 0.04, 0x222222), b, f * fh + 0.62, d / 2 + 0.88);
      }
    }
    if (rand() < 0.5) at("wall", box(3, 2.2, 3, color), -w / 2 + 1.8, hh + 1.1, -d / 2 + 1.8);
    if (rand() < 0.7) at("metal", paint(new THREE.SphereGeometry(0.55, 10, 6, 0, Math.PI * 2, 0, 0.9), 0xdddddd), w / 2 - 1, hh + 0.55, -d / 2 + 1);
    if (rand() < 0.35) at("metal", paint(new THREE.CylinderGeometry(0.55, 0.55, 1.2, 10), 0x2e5f8a), w / 2 - 1.2, hh + 0.65, d / 2 - 1.2);
  };

  /* ---------- landmarks ---------- */
  const signs: World["signs"] = [];
  const sign = (x: number, z: number, ang: number, text: string, y = 3.6, bg = "#155a3c", w = 6) => {
    const t = canvasTexture(512, 128, (g) => {
      g.fillStyle = bg;
      g.fillRect(0, 0, 512, 128);
      g.strokeStyle = "#f4e8c8";
      g.lineWidth = 8;
      g.strokeRect(8, 8, 496, 112);
      g.fillStyle = "#fff8e6";
      g.font = "bold 56px 'Noto Naskh Arabic', 'Segoe UI', Tahoma, sans-serif";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.direction = "rtl";
      g.fillText(text, 256, 68, 470);
    });
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, w / 4, 0.15), [0, 1, 2, 3, 4, 5].map((i) => new THREE.MeshStandardMaterial(i === 4 || i === 5 ? { map: t, roughness: 0.6 } : { color: 0x333333 })));
    m.position.set(x, H(x, z) + y, z);
    m.rotation.y = ang;
    m.castShadow = true;
    scene.add(m);
  };

  /** find a spot near (x,z) that is clear of roads, with a yaw facing the nearest road */
  const lot = (x: number, z: number, r: number) => {
    for (let ring = 0; ring < 60; ring += 3)
      for (let a = 0; a < Math.PI * 2; a += Math.PI / 8) {
        const px = x + Math.cos(a) * ring;
        const pz = z + Math.sin(a) * ring;
        if (!roadClear(px, pz, r) || !free(px, pz, r * 0.8)) continue;
        let best = 1e9;
        let ang = 0;
        for (const s of roadSegs) {
          const d = segDist(px, pz, s.a, s.b);
          if (d < best) {
            best = d;
            const dx = s.b[0] - s.a[0];
            const dz = s.b[1] - s.a[1];
            const l = Math.hypot(dx, dz) || 1;
            let nx = -dz / l;
            let nz = dx / l;
            if (nx * (s.a[0] - px) + nz * (s.a[1] - pz) < 0) {
              nx = -nx;
              nz = -nz;
            }
            ang = Math.atan2(nx, nz);
          }
        }
        return { x: px, z: pz, ang };
      }
    return { x, z, ang: 0 };
  };

  const landmark = (x: number, z: number, name: string, w: number, d: number, floors: number, color: number, bg?: string) => {
    const p = lot(x, z, Math.max(w, d) * 0.6);
    // house() uses a clockwise angle: world yaw = -ang
    house(p.x, p.z, -p.ang, w, d, floors, color);
    occupy(p.x, p.z, Math.max(w, d) * 0.7);
    const fx = p.x + Math.sin(p.ang) * (d / 2 + 0.25);
    const fz = p.z + Math.cos(p.ang) * (d / 2 + 0.25);
    sign(fx, fz, p.ang, name, 3.45, bg, Math.min(w - 1, 7));
    signs.push({ x: fx, z: fz, name });
    return p;
  };

  landmark(-239, 6, "مقهى الواحة", 11, 8, 2, 0xf4e3c6, "#8a2f1d");
  landmark(17, 14, "بريد المغرب", 10, 8, 1, 0xf6ead8, "#b98a12");
  landmark(-402, 48, "أوطيل روليه تالسينت", 17, 10, 3, 0xe8b48e, "#1d3f6e");
  landmark(-690, -40, "الدرك الملكي", 16, 10, 2, 0xf6ead8, "#14315c");
  landmark(-312, 96, "القيادة", 14, 9, 2, 0xf4e3c6);
  landmark(-541, -40, "الجماعة القروية تالسينت", 18, 10, 2, 0xf0d2a8);
  landmark(HOME.x, HOME.z, "دار أسامة باكو", 10, 8, 2, 0xd99272, "#5b3416");

  // petrol station
  {
    const p = lot(-357, 16, 9);
    occupy(p.x, p.z, 11);
    const y = H(p.x, p.z);
    const g = new THREE.Group();
    const white = new THREE.MeshStandardMaterial({ color: 0xf2f0ea, roughness: 0.5 });
    const red = new THREE.MeshStandardMaterial({ color: 0xb8271d, roughness: 0.4 });
    const add = (geo: THREE.BufferGeometry, m: THREE.Material, x: number, yy: number, z: number) => {
      const o = new THREE.Mesh(geo, m);
      o.position.set(x, yy, z);
      o.castShadow = o.receiveShadow = true;
      g.add(o);
    };
    add(new THREE.BoxGeometry(12, 0.5, 7), white, 0, 4.6, 0);
    add(new THREE.BoxGeometry(12.1, 0.18, 7.1), red, 0, 4.55, 0);
    for (const x of [-5, 5]) add(new THREE.CylinderGeometry(0.16, 0.16, 4.6, 8), white, x, 2.3, 0);
    for (const x of [-2, 2]) add(new THREE.BoxGeometry(0.6, 1.6, 0.45), red, x, 0.8, 0);
    g.position.set(p.x, y, p.z);
    g.rotation.y = p.ang;
    scene.add(g);
    sign(p.x + Math.sin(p.ang) * 3.65, p.z + Math.cos(p.ang) * 3.65, p.ang, "محطة زيز", 5.4, "#9c1f14", 5);
  }

  // mosques with square minarets
  for (const poi of data.pois.filter((p) => p.t === "place_of_worship")) {
    const p = lot(poi.x, poi.z, 12);
    house(p.x, p.z, -p.ang, 16, 13, 1, 0xf6ead8);
    occupy(p.x, p.z, 13);
    const tx = p.x + Math.cos(p.ang) * 10.4;
    const tz = p.z - Math.sin(p.ang) * 10.4;
    const y = H(tx, tz);
    const add = (w: number, hh: number, yy: number, color: number) => {
      const g = box(w, hh, w, color);
      g.translate(tx, y + yy, tz);
      push(tx, tz, "wall", g);
    };
    add(4.2, 21, 10, 0xe9c9a2);
    add(4.8, 0.8, 20.8, 0x2f7a5a);
    add(2.4, 3.6, 23, 0xf1ddbc);
    add(2.8, 0.5, 25, 0x2f7a5a);
    for (const [r, yy] of [[0.55, 26.4], [0.38, 27.4], [0.25, 28.1]]) {
      const g = paint(new THREE.SphereGeometry(r, 10, 8), 0xe2b23c);
      g.translate(tx, y + yy, tz);
      push(tx, tz, "gold", g);
    }
    colliders.add({ x: tx, z: tz, hx: 2.2, hz: 2.2, a: 0 });
    occupy(tx, tz, 4);
  }

  // town entrance
  {
    const p = lot(-1500, 90, 5);
    sign(p.x, p.z, p.ang + Math.PI / 2, "مرحبا بكم في تالسينت", 4.5, "#155a3c", 11);
  }

  /* ---------- mapped buildings (OpenStreetMap footprints) ---------- */
  for (const b of data.buildings) {
    let best = 0;
    let ang = 0;
    let cx = 0;
    let cz = 0;
    b.p.forEach((p, i) => {
      const q = b.p[(i + 1) % b.p.length];
      const l = dist2d(p[0], p[1], q[0], q[1]);
      if (l > best) {
        best = l;
        ang = Math.atan2(q[1] - p[1], q[0] - p[0]);
      }
      cx += p[0] / b.p.length;
      cz += p[1] / b.p.length;
    });
    if (Math.abs(cx) > LIMIT || Math.abs(cz) > LIMIT) continue;
    const c = Math.cos(ang);
    const s = Math.sin(ang);
    let w = 0;
    let d = 0;
    for (const [x, z] of b.p) {
      w = Math.max(w, Math.abs((x - cx) * c + (z - cz) * s) * 2);
      d = Math.max(d, Math.abs(-(x - cx) * s + (z - cz) * c) * 2);
    }
    if (w < 3 || d < 3 || !roadClear(cx, cz, Math.min(w, d) / 2 - 1.5) || !free(cx, cz, 2)) continue;
    house(cx, cz, ang, Math.min(w, 40), Math.min(d, 40), rand() < 0.6 ? 1 : 2, WALLS[Math.floor(rand() * WALLS.length)]);
    occupy(cx, cz, Math.max(w, d) * 0.55);
  }

  /* ---------- shop fronts ---------- */
  const SHOPS: [string, string][] = [["مخبزة الأطلس", "#7a3b12"], ["حانوت با علي", "#155a3c"], ["حلاق الشباب", "#1d3f6e"], ["صيدلية الواحة", "#0f6b4f"], ["جزارة البركة", "#8a1f1f"], ["خياطة الأصالة", "#5a2a6e"], ["مقهى الجبل", "#4a3020"], ["عطار تالسينت", "#9a6a10"]];
  const shopMats = SHOPS.map(([text, bg]) =>
    new THREE.MeshStandardMaterial({
      roughness: 0.6,
      map: canvasTexture(256, 56, (g) => {
        g.fillStyle = bg;
        g.fillRect(0, 0, 256, 56);
        g.fillStyle = "#fff6dc";
        g.font = "bold 30px 'Noto Naskh Arabic', Tahoma, sans-serif";
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.direction = "rtl";
        g.fillText(text, 128, 30, 240);
      }),
    }),
  );
  const shop = (cx: number, cz: number, ang: number, w: number, d: number) => {
    const i = Math.floor(rand() * SHOPS.length);
    const base = H(cx, cz);
    const place = (mat: string, g: THREE.BufferGeometry, y: number, out: number) => {
      g.translate(0, y, d / 2 + out);
      g.rotateY(-ang);
      g.translate(cx, base, cz);
      push(cx, cz, mat, g);
    };
    place("shop" + i, new THREE.PlaneGeometry(Math.min(w - 1.5, 4.5), 0.85), 2.95, 0.14);
    const awning = box(Math.min(w - 1, 5), 0.08, 1.3, SHOPS[i][1]);
    awning.rotateX(0.28);
    place("metal", awning, 2.35, 0.65);
  };

  /* ---------- houses lining the real streets ---------- */
  for (const s of roadSegs) {
    if (s.k === "track") continue;
    const dx = s.b[0] - s.a[0];
    const dz = s.b[1] - s.a[1];
    const len = Math.hypot(dx, dz);
    const ux = dx / len;
    const uz = dz / len;
    for (let t = 6; t < len - 4; ) {
      const w = 7.5 + rand() * 4;
      for (const side of [-1, 1]) {
        const d = 7 + rand() * 3;
        const off = s.w / 2 + (s.k === "primary" || s.k === "secondary" ? 3 : 1.6) + d / 2;
        const x = s.a[0] + ux * t - uz * off * side;
        const z = s.a[1] + uz * t + ux * off * side;
        const r = Math.min(w, d) / 2;
        const inTown = x > -1400 && x < 900 && z > -900 && z < 560;
        if (!inTown || rand() < 0.12 || waterDist(x, z) < 24 || !free(x, z, r)) continue;
        const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1], [0, 0], [0, -1], [0, 1]];
        if (!corners.every(([i, j]) => roadClear(x + (ux * i * w) / 2 - (uz * j * d) / 2, z + (uz * i * w) / 2 + (ux * j * d) / 2, 0.4))) continue;
        // front faces the street
        const ang = Math.atan2(uz, ux) + (side === 1 ? Math.PI : 0);
        const floors = s.k === "primary" ? 2 + (rand() < 0.3 ? 1 : 0) : rand() < 0.55 ? 1 : 2;
        house(x, z, ang, w, d, floors, WALLS[Math.floor(rand() * WALLS.length)]);
        if ((s.k === "primary" || s.k === "secondary") && rand() < 0.8) shop(x, z, ang, w, d);
        occupy(x, z, Math.max(w, d) * 0.5);
      }
      t += w + 0.6;
    }
  }

  /* ---------- building materials & chunk meshes ---------- */
  const windowTex = (shutter: string, lit: boolean) =>
    canvasTexture(128, 160, (g) => {
      g.fillStyle = lit ? "#000" : "#efe6d4";
      g.fillRect(0, 0, 128, 160);
      const gr = g.createLinearGradient(0, 0, 128, 160);
      gr.addColorStop(0, lit ? "#ffcf72" : "#5d7687");
      gr.addColorStop(1, lit ? "#c97b25" : "#1b2530");
      g.fillStyle = gr;
      g.fillRect(12, 12, 104, 136);
      g.fillStyle = lit ? "#000" : shutter;
      g.fillRect(12, 12, 22, 136);
      g.fillRect(94, 12, 22, 136);
      g.strokeStyle = lit ? "#000" : "#151515";
      g.lineWidth = 4;
      for (let x = 34; x <= 94; x += 20) g.strokeRect(x, 12, 0.1, 136);
      for (let y = 40; y < 148; y += 36) {
        g.beginPath();
        g.moveTo(34, y);
        g.lineTo(94, y);
        g.stroke();
      }
    });
  const doorTex = tex.door;
  const winMat = (color: string) => new THREE.MeshStandardMaterial({ map: windowTex(color, false), emissiveMap: windowTex(color, true), emissive: 0xffffff, emissiveIntensity: 0, roughness: 0.25, metalness: 0.2 });
  const mats: Record<string, THREE.MeshStandardMaterial> = {
    wall: new THREE.MeshStandardMaterial({ map: tile(tex.plaster, 1, 1), normalMap: tile(tex.plaster_n, 1, 1), vertexColors: true, roughness: 0.95 }),
    roof: new THREE.MeshStandardMaterial({ map: tile(tex.gravel, 1, 1), vertexColors: true, roughness: 1 }),
    door: new THREE.MeshStandardMaterial({ map: doorTex, roughness: 0.7 }),
    doorB: new THREE.MeshStandardMaterial({ map: doorTex, color: 0x6fa3c9, roughness: 0.6 }),
    winB: winMat("#1f5f91"),
    winG: winMat("#2c6e4c"),
    metal: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.4 }),
    gold: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.25, metalness: 0.9 }),
  };
  shopMats.forEach((m, i) => (mats["shop" + i] = m));
  for (const c of chunks.values())
    for (const [name, list] of Object.entries(c)) {
      const m = new THREE.Mesh(mergeGeometries(list), mats[name]);
      m.castShadow = name === "wall" || name === "metal";
      m.receiveShadow = true;
      scene.add(m);
    }

  /* ---------- vegetation ---------- */
  const leafTex = canvasTexture(256, 128, (g) => {
    g.strokeStyle = "#5f6b25";
    g.lineWidth = 5;
    g.beginPath();
    g.moveTo(0, 64);
    g.lineTo(250, 64);
    g.stroke();
    for (let x = 8; x < 245; x += 7)
      for (const s of [-1, 1]) {
        g.strokeStyle = `hsl(${78 + rand() * 22},${40 + rand() * 20}%,${24 + rand() * 14}%)`;
        g.lineWidth = 4;
        g.beginPath();
        g.moveTo(x, 64);
        g.quadraticCurveTo(x + 18, 64 + s * 30, x + 34, 64 + s * 58 * (1 - (x / 256) * 0.6));
        g.stroke();
      }
  });
  const palmTrunk: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 11; i++) {
    const g = new THREE.CylinderGeometry(0.24 - i * 0.006, 0.32 - i * 0.006, 0.62, 8);
    g.translate(Math.sin(i * 0.22) * 0.18, i * 0.6 + 0.3, 0);
    palmTrunk.push(g);
  }
  const fronds: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 14; i++) {
    const g = new THREE.PlaneGeometry(3.8, 1.5, 8, 1);
    g.rotateX(-Math.PI / 2);
    g.translate(1.9, 0, 0);
    const p = g.attributes.position;
    for (let v = 0; v < p.count; v++) {
      const u = p.getX(v) / 3.8;
      p.setY(v, Math.sin(u * 2.4) * (i % 3 === 0 ? 1.4 : 0.8) - u * u * 1.5 - Math.abs(p.getZ(v)) * 0.3);
    }
    g.computeVertexNormals();
    g.rotateY(i * 2.4);
    g.translate(Math.sin(2.2) * 0.18, 6.7, 0);
    fronds.push(g);
  }
  const blob = (r: number, x: number, y: number, z: number) => {
    const g = new THREE.IcosahedronGeometry(r, 1);
    const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const vx = p.getX(i);
      const vy = p.getY(i);
      const vz = p.getZ(i);
      const n = 1 + 0.22 * Math.sin(vx * 7 + vz * 3) * Math.cos(vy * 8) + 0.14 * Math.sin((vx - vz) * 13);
      p.setXYZ(i, vx * n + x, vy * n * 0.8 + y, vz * n + z);
    }
    g.computeVertexNormals();
    return g;
  };
  const olive = mergeGeometries([blob(1.5, 0, 2.6, 0), blob(1.1, 1.1, 2.2, 0.3), blob(1.1, -0.9, 2.4, -0.6)]);
  const trunk = new THREE.CylinderGeometry(0.18, 0.32, 2.2, 7);
  trunk.translate(0, 1.1, 0);

  const palms: THREE.Matrix4[] = [];
  const olives: THREE.Matrix4[] = [];
  const bushes: THREE.Matrix4[] = [];
  const rocks: THREE.Matrix4[] = [];
  const dummy = new THREE.Object3D();
  const matrix = (x: number, z: number, s: number, dy = 0) => {
    dummy.position.set(x, H(x, z) + dy, z);
    dummy.rotation.set(0, rand() * 6.3, 0);
    dummy.scale.setScalar(s);
    dummy.updateMatrix();
    return dummy.matrix.clone();
  };
  const tree = (list: THREE.Matrix4[], x: number, z: number, s: number) => {
    if (!roadClear(x, z, 1.5) || !free(x, z, 1.5)) return;
    list.push(matrix(x, z, s));
    colliders.add({ x, z, hx: 0.3, hz: 0.3, a: 0 });
    occupy(x, z, 1.5);
  };
  for (const w of data.water)
    for (const part of clipLine(w.p))
      for (let i = 0; i < part.length - 1; i++) {
        const [ax, az] = part[i];
        const [bx, bz] = part[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        for (let t = 0; t < len; t += 6)
          for (const side of [-1, 1]) {
            const off = 18 + rand() * 38;
            const x = lerp(ax, bx, t / len) - ((bz - az) / len) * off * side;
            const z = lerp(az, bz, t / len) + ((bx - ax) / len) * off * side;
            if (waterDist(x, z) < 16) continue;
            const near = Math.abs(x) < 1300 && Math.abs(z) < 900;
            if (rand() < (near ? 0.38 : 0.12)) tree(rand() < 0.65 ? palms : olives, x, z, 0.75 + rand() * 0.55);
          }
      }
  for (let i = 0; i < 2600; i++) tree(rand() < 0.3 ? palms : olives, -1300 + rand() * 2200, -900 + rand() * 1500, 0.6 + rand() * 0.45);
  // palms along the main avenue
  for (const s of roadSegs) {
    if (s.k !== "primary") continue;
    const len = dist2d(s.a[0], s.a[1], s.b[0], s.b[1]);
    for (let t = 5; t < len; t += 17)
      for (const side of [-1, 1]) {
        const off = s.w / 2 + 1.4;
        tree(palms, lerp(s.a[0], s.b[0], t / len) - ((s.b[1] - s.a[1]) / len) * off * side, lerp(s.a[1], s.b[1], t / len) + ((s.b[0] - s.a[0]) / len) * off * side, 0.85);
      }
  }
  for (let i = 0; i < 7000; i++) {
    const x = (rand() - 0.5) * 2900;
    const z = (rand() - 0.5) * 2600;
    if (roadClear(x, z, 1) && free(x, z, 1)) bushes.push(matrix(x, z, 0.2 + rand() * 0.55));
  }
  for (let i = 0; i < 2500; i++) {
    const x = (rand() - 0.5) * 3600;
    const z = (rand() - 0.5) * 3600;
    if (roadClear(x, z, 2) && free(x, z, 2)) rocks.push(matrix(x, z, 0.2 + rand() * rand() * 1.8));
  }

  const inst = (geo: THREE.BufferGeometry, mat: THREE.Material, list: THREE.Matrix4[], shadow = true) => {
    // split into chunks so off-screen vegetation is culled
    const groups = new Map<string, THREE.Matrix4[]>();
    const v = new THREE.Vector3();
    for (const m of list) {
      v.setFromMatrixPosition(m);
      const k = Math.floor(v.x / 450) + "," + Math.floor(v.z / 450);
      (groups.get(k) ?? groups.set(k, []).get(k)!).push(m);
    }
    for (const g of groups.values()) {
      const mesh = new THREE.InstancedMesh(geo, mat, g.length);
      g.forEach((m, i) => mesh.setMatrixAt(i, m));
      mesh.castShadow = shadow;
      mesh.receiveShadow = true;
      mesh.computeBoundingSphere();
      scene.add(mesh);
    }
  };
  inst(mergeGeometries(palmTrunk), new THREE.MeshStandardMaterial({ color: 0x8a6a48, roughness: 1 }), palms);
  inst(mergeGeometries(fronds), new THREE.MeshStandardMaterial({ map: leafTex, alphaTest: 0.35, side: THREE.DoubleSide, roughness: 0.8, color: 0xd8e6b0 }), palms);
  inst(trunk, new THREE.MeshStandardMaterial({ color: 0x6b5440, roughness: 1 }), olives);
  inst(olive, new THREE.MeshStandardMaterial({ color: 0x6f7f4a, roughness: 1 }), olives);
  inst(blob(1, 0, 0.3, 0), new THREE.MeshStandardMaterial({ color: 0x8a8750, roughness: 1 }), bushes, false);
  inst(new THREE.DodecahedronGeometry(1, 0), new THREE.MeshStandardMaterial({ map: tex.rocks, color: 0xc9a487, roughness: 1, flatShading: true }), rocks);

  /* ---------- street lamps ---------- */
  const poles: THREE.Matrix4[] = [];
  const bulbs: THREE.Matrix4[] = [];
  for (const s of roadSegs) {
    if (s.k !== "primary" && s.k !== "secondary") continue;
    const len = dist2d(s.a[0], s.a[1], s.b[0], s.b[1]);
    for (let t = 14; t < len; t += 34) {
      const off = s.w / 2 + 0.8;
      const x = lerp(s.a[0], s.b[0], t / len) - ((s.b[1] - s.a[1]) / len) * off;
      const z = lerp(s.a[1], s.b[1], t / len) + ((s.b[0] - s.a[0]) / len) * off;
      if (!roadClear(x, z, 0.3)) continue;
      poles.push(matrix(x, z, 1));
      bulbs.push(matrix(x, z, 1, 5.6));
      colliders.add({ x, z, hx: 0.15, hz: 0.15, a: 0 });
    }
  }
  const pole = new THREE.CylinderGeometry(0.07, 0.1, 5.6, 6);
  pole.translate(0, 2.8, 0);
  inst(pole, new THREE.MeshStandardMaterial({ color: 0x3a3f42, metalness: 0.6, roughness: 0.4 }), poles);
  const bulbMat = new THREE.MeshStandardMaterial({ color: 0xfff2cc, emissive: 0xffc766, emissiveIntensity: 0 });
  inst(new THREE.SphereGeometry(0.24, 8, 6), bulbMat, bulbs, false);

  /* ---------- football ground ---------- */
  const goals: World["goals"] = [];
  const floodMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff4d8, emissiveIntensity: 0.1 });
  {
    const { x: px, z: pz, hx, hz } = PITCH;
    const y = H(px, pz);
    const turf = canvasTexture(1024, 660, (g) => {
      for (let i = 0; i < 12; i++) {
        g.fillStyle = i % 2 ? "#5c7f39" : "#67893f";
        g.fillRect((i * 1024) / 12, 0, 1024 / 12 + 1, 660);
      }
      for (let i = 0; i < 9000; i++) {
        g.fillStyle = `rgba(${150 + rand() * 60},${110 + rand() * 40},${60},${rand() * 0.25})`;
        g.fillRect(rand() * 1024, rand() * 660, 3, 3);
      }
      g.strokeStyle = "rgba(255,255,255,0.92)";
      g.lineWidth = 5;
      g.strokeRect(30, 30, 964, 600);
      g.beginPath();
      g.moveTo(512, 30);
      g.lineTo(512, 630);
      g.stroke();
      g.beginPath();
      g.arc(512, 330, 90, 0, Math.PI * 2);
      g.stroke();
      for (const bx of [30, 844]) g.strokeRect(bx, 160, 150, 340);
      for (const bx of [30, 934]) g.strokeRect(bx, 245, 60, 170);
    });
    const m = new THREE.Mesh(new THREE.PlaneGeometry((hx + 2) * 2, (hz + 2) * 2), new THREE.MeshStandardMaterial({ map: turf, roughness: 1, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 }));
    m.rotation.x = -Math.PI / 2;
    m.position.set(px, y + 0.12, pz);
    m.receiveShadow = true;
    scene.add(m);

    const net = canvasTexture(64, 64, (g) => {
      g.strokeStyle = "#fff";
      g.lineWidth = 3;
      g.strokeRect(0, 0, 64, 64);
    });
    net.wrapS = net.wrapT = THREE.RepeatWrapping;
    net.repeat.set(16, 6);
    const netMat = new THREE.MeshBasicMaterial({ map: net, alphaTest: 0.3, side: THREE.DoubleSide, transparent: true });
    const white = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 });
    for (const dir of [-1, 1]) {
      const gx = px + dir * hx;
      goals.push({ x: gx, z: pz, dir });
      const bar = (w: number, hh: number, d: number, x: number, yy: number, z: number) => {
        const b = new THREE.Mesh(new THREE.BoxGeometry(w, hh, d), white);
        b.position.set(x, y + yy, z);
        b.castShadow = true;
        scene.add(b);
      };
      bar(0.14, 2.5, 0.14, gx, 1.25, pz - 3.7);
      bar(0.14, 2.5, 0.14, gx, 1.25, pz + 3.7);
      bar(0.14, 0.14, 7.54, gx, 2.5, pz);
      const addNet = (w: number, hh: number, x: number, yy: number, z: number, rx: number, ry: number) => {
        const n = new THREE.Mesh(new THREE.PlaneGeometry(w, hh), netMat);
        n.position.set(x, y + yy, z);
        n.rotation.order = "YXZ";
        n.rotation.set(rx, ry, 0);
        scene.add(n);
      };
      addNet(7.4, 2.5, gx + dir * 2, 1.25, pz, 0, Math.PI / 2);
      addNet(2, 2.5, gx + dir, 1.25, pz - 3.7, 0, 0);
      addNet(2, 2.5, gx + dir, 1.25, pz + 3.7, 0, 0);
      addNet(2, 7.4, gx + dir, 2.5, pz, -Math.PI / 2, 0);
    }
    // bleachers, spectators wall and floodlights
    const stone = new THREE.MeshStandardMaterial({ map: tex.stone, color: 0xd9b18c, roughness: 1 });
    for (let row = 0; row < 4; row++) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(46, 0.5 * (row + 1), 1.1), stone);
      b.position.set(px, y + 0.25 * (row + 1), pz - hz - 6 - row * 1.1);
      b.castShadow = b.receiveShadow = true;
      scene.add(b);
    }
    colliders.add({ x: px, z: pz - hz - 7.6, hx: 23, hz: 2.3, a: 0 });
    for (const sx of [-1, 1])
      for (const sz of [-1, 1]) {
        const x = px + sx * (hx + 5);
        const z = pz + sz * (hz + 5);
        const p = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.25, 13, 8), new THREE.MeshStandardMaterial({ color: 0x555a5e, metalness: 0.7, roughness: 0.4 }));
        p.position.set(x, y + 6.5, z);
        p.castShadow = true;
        scene.add(p);
        const l = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.8, 0.4), floodMat);
        l.position.set(x, y + 13, z);
        l.lookAt(px, y, pz);
        scene.add(l);
        colliders.add({ x, z, hx: 0.3, hz: 0.3, a: 0 });
      }
    sign(px, pz - hz - 10.5, 0, "ملعب شباب تالسينت", 4.2, "#155a3c", 12);
  }

  const pitchLights = [-1, 1].map((s) => {
    const l = new THREE.PointLight(0xfff1d6, 0, 90, 1.7);
    l.position.set(PITCH.x + s * 17, H(PITCH.x, PITCH.z) + 14, PITCH.z);
    scene.add(l);
    return l;
  });

  /* ---------- sky & light ---------- */
  const sky = new Sky();
  sky.scale.setScalar(20000);
  const U = sky.material.uniforms;
  U.turbidity.value = 3.5;
  U.mieCoefficient.value = 0.004;
  U.mieDirectionalG.value = 0.82;
  scene.add(sky);
  const stars = (() => {
    const p: number[] = [];
    for (let i = 0; i < 1500; i++) {
      const v = new THREE.Vector3(rand() - 0.5, rand() * 0.5 + 0.03, rand() - 0.5).normalize().multiplyScalar(4500);
      p.push(v.x, v.y, v.z);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
    const s = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, sizeAttenuation: false, fog: false, transparent: true }));
    scene.add(s);
    return s;
  })();
  const sun = new THREE.DirectionalLight(0xffffff, 3);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = sc.bottom = -70;
  sc.right = sc.top = 70;
  sc.near = 1;
  sc.far = 500;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.05;
  scene.add(sun, sun.target);
  const hemi = new THREE.HemisphereLight(0xcfe2ff, 0xb98a63, 1);
  scene.add(hemi);
  scene.fog = new THREE.Fog(0xd9c0a8, 420, 4600);

  const sunDir = new THREE.Vector3(0, 1, 0);
  const pmrem = new THREE.PMREMGenerator(renderer);
  let envRT: THREE.WebGLRenderTarget | null = null;
  const setTime = (hour: number) => {
    const day = clamp(Math.sin(((hour - 6) / 13.5) * Math.PI), -0.3, 1);
    const elev = day * 62;
    const az = ((hour - 6) / 13.5) * 180 + 80;
    sunDir.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - Math.max(elev, -6)), THREE.MathUtils.degToRad(az));
    U.sunPosition.value.copy(sunDir);
    const night = clamp((8 - elev) / 14, 0, 1);
    const gold = clamp(1 - elev / 35, 0, 1) * (1 - night);
    U.rayleigh.value = 1.4 + gold * 1.6;
    U.mieCoefficient.value = 0.004 - gold * 0.0025;
    U.turbidity.value = 3.5 - gold * 1.5;
    sun.color.set(0xfff3e0).lerp(new THREE.Color(0xff9a4a), gold).lerp(new THREE.Color(0x8fa8ff), night);
    sun.intensity = lerp(3.1 - gold * 0.7, 1.3, night);
    if (night > 0.6) sunDir.set(0.4, 0.75, 0.3).normalize();
    hemi.intensity = lerp(0.9, 1.15, night);
    hemi.color.set(0xcfe2ff).lerp(new THREE.Color(0x7388c8), night);
    (scene.fog as THREE.Fog).color.set(0xd7c4b2).lerp(new THREE.Color(0xe0a074), gold).lerp(new THREE.Color(0x121a30), night);
    stars.visible = night > 0.3;
    sky.visible = night < 0.85;
    scene.background = new THREE.Color(0x0b1124);
    mats.winB.emissiveIntensity = mats.winG.emissiveIntensity = night * 1.3 + gold * 0.15;
    bulbMat.emissiveIntensity = night * 5;
    floodMat.emissiveIntensity = 0.1 + night * 4;
    pitchLights.forEach((l) => (l.intensity = night * 900));
    // environment reflections from the sky
    const envScene = new THREE.Scene();
    const s2 = new Sky();
    s2.scale.setScalar(1000);
    for (const k of ["turbidity", "rayleigh", "mieCoefficient", "mieDirectionalG"]) s2.material.uniforms[k].value = U[k].value;
    s2.material.uniforms.sunPosition.value.copy(U.sunPosition.value);
    envScene.add(s2);
    envRT?.dispose();
    envRT = pmrem.fromScene(envScene);
    scene.environment = envRT.texture;
    scene.environmentIntensity = lerp(0.32, 0.12, night);
    renderer.toneMappingExposure = lerp(0.56, 1.0, night);
  };
  setTime(9);

  const update = (t: number, focus: THREE.Vector3) => {
    waterTex.offset.y = -t * 0.12;
    sun.target.position.copy(focus);
    sun.position.copy(focus).addScaledVector(sunDir, 200);
    stars.position.copy(focus);
  };

  return { H, colliders, sun, setTime, update, goals, signs };
}
