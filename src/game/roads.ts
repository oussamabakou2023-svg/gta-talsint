import { dist2d, type P2 } from "./util";
import type { MapData } from "./world";

export interface Node {
  i: number;
  x: number;
  z: number;
  adj: number[];
  main: boolean;
}

export class RoadGraph {
  nodes: Node[] = [];

  constructor(data: MapData) {
    const ids = new Map<string, number>();
    const get = ([x, z]: P2) => {
      const k = x + "," + z;
      let i = ids.get(k);
      if (i === undefined) {
        i = this.nodes.length;
        this.nodes.push({ i, x, z, adj: [], main: false });
        ids.set(k, i);
      }
      return i;
    };
    for (const r of data.roads) {
      for (let s = 0; s < r.p.length - 1; s++) {
        const p = r.p[s];
        const q = r.p[s + 1];
        if (Math.max(Math.abs(p[0]), Math.abs(p[1]), Math.abs(q[0]), Math.abs(q[1])) > 1800) continue;
        const a = get(p);
        const b = get(q);
        if (a === b) continue;
        this.nodes[a].adj.push(b);
        this.nodes[b].adj.push(a);
        if (r.k !== "track") this.nodes[a].main = this.nodes[b].main = true;
      }
    }
    // keep only the largest connected network
    const seen = new Array<number>(this.nodes.length).fill(-1);
    const sizes: number[] = [];
    this.nodes.forEach((n) => {
      if (seen[n.i] >= 0) return;
      const id = sizes.length;
      let count = 0;
      const stack = [n.i];
      seen[n.i] = id;
      while (stack.length) {
        const v = stack.pop()!;
        count++;
        for (const w of this.nodes[v].adj)
          if (seen[w] < 0) {
            seen[w] = id;
            stack.push(w);
          }
      }
      sizes.push(count);
    });
    const big = sizes.indexOf(Math.max(...sizes));
    this.nodes.forEach((n) => {
      if (seen[n.i] !== big) n.main = false;
    });
  }

  nearest(x: number, z: number) {
    let best = this.nodes[0];
    let d = 1e18;
    for (const n of this.nodes) {
      if (!n.main) continue;
      const dd = (n.x - x) ** 2 + (n.z - z) ** 2;
      if (dd < d) {
        d = dd;
        best = n;
      }
    }
    return best;
  }

  randomRing(x: number, z: number, min: number, max: number) {
    const list = this.nodes.filter((n) => {
      if (!n.main) return false;
      const d = dist2d(n.x, n.z, x, z);
      return d > min && d < max;
    });
    return list.length ? list[Math.floor(Math.random() * list.length)] : null;
  }

  /** A* shortest path, returned as nodes */
  path(from: Node, to: Node): Node[] {
    const g = new Map<number, number>([[from.i, 0]]);
    const prev = new Map<number, number>();
    const heap: [number, number][] = [[0, from.i]];
    const done = new Set<number>();
    const pop = () => {
      const top = heap[0];
      const last = heap.pop()!;
      if (heap.length) {
        heap[0] = last;
        let i = 0;
        for (;;) {
          let m = i;
          for (const c of [i * 2 + 1, i * 2 + 2]) if (c < heap.length && heap[c][0] < heap[m][0]) m = c;
          if (m === i) break;
          [heap[i], heap[m]] = [heap[m], heap[i]];
          i = m;
        }
      }
      return top;
    };
    while (heap.length) {
      const [, v] = pop();
      if (v === to.i) break;
      if (done.has(v)) continue;
      done.add(v);
      const n = this.nodes[v];
      for (const w of n.adj) {
        const m = this.nodes[w];
        const cost = g.get(v)! + dist2d(n.x, n.z, m.x, m.z);
        if (cost < (g.get(w) ?? 1e18)) {
          g.set(w, cost);
          prev.set(w, v);
          heap.push([cost + dist2d(m.x, m.z, to.x, to.z), w]);
          let i = heap.length - 1;
          while (i) {
            const p = (i - 1) >> 1;
            if (heap[p][0] <= heap[i][0]) break;
            [heap[i], heap[p]] = [heap[p], heap[i]];
            i = p;
          }
        }
      }
    }
    const out: Node[] = [to];
    let c = to.i;
    while (prev.has(c)) {
      c = prev.get(c)!;
      out.push(this.nodes[c]);
    }
    return out.reverse();
  }
}
