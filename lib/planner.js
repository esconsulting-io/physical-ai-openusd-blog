// Grid path planning for a forklift on the warehouse floor.
//
// "Safe" is spelled out here, and the blog post repeats it:
//   * The occupancy grid marks every 0.1 m cell where something a forklift
//     could hit is (geometry between 0.10 m and 2.30 m above the floor).
//   * Clearance is the exact Euclidean distance from a cell to the nearest
//     occupied cell (a distance transform).
//   * A cell is drivable when its clearance is at least half the vehicle's
//     footprint width plus a safety margin: the truck's centre line keeps that
//     far from everything.
//   * Among drivable routes we prefer short ones that keep away from
//     obstacles: each step costs its length times (1 + 2 * closeness), where
//     closeness goes from 1 at the clearance floor to 0 a metre beyond it.

const SQRT2 = Math.SQRT2;
const DIRS = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, SQRT2], [1, -1, SQRT2], [-1, 1, SQRT2], [-1, -1, SQRT2]];

/** 1D squared distance transform (Felzenszwalb & Huttenlocher). */
function edt1d(f, n, d, v, z) {
  let k = 0;
  v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s;
    for (;;) {
      const p = v[k];
      s = (f[q] + q * q - (f[p] + p * p)) / (2 * q - 2 * p);
      if (s <= z[k]) { k--; if (k < 0) { k = 0; break; } } else break;
    }
    k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const p = v[k];
    d[q] = (q - p) * (q - p) + f[p];
  }
}

/** Clearance in metres for every cell of an occupancy grid. */
export function clearance(occ, w, h, res) {
  const INF = 1e20;
  const g = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = occ[i] ? 0 : INF;
  const n = Math.max(w, h);
  const f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = g[y * w + x];
    edt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) g[y * w + x] = d[y];
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = g[y * w + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) out[y * w + x] = Math.sqrt(d[x]) * res;
  }
  return out;
}

/** Binary min-heap over (priority, cell) pairs, typed-array backed. */
class Heap {
  constructor(cap = 1 << 16) { this.p = new Float64Array(cap); this.c = new Int32Array(cap); this.n = 0; }
  push(pri, cell) {
    if (this.n === this.p.length) {
      const p = new Float64Array(this.n * 2), c = new Int32Array(this.n * 2);
      p.set(this.p); c.set(this.c); this.p = p; this.c = c;
    }
    let i = this.n++;
    while (i > 0) {
      const j = (i - 1) >> 1;
      if (this.p[j] <= pri) break;
      this.p[i] = this.p[j]; this.c[i] = this.c[j]; i = j;
    }
    this.p[i] = pri; this.c[i] = cell;
  }
  pop() {
    const top = this.c[0];
    const pri = this.p[--this.n], cell = this.c[this.n];
    let i = 0;
    for (;;) {
      let j = 2 * i + 1;
      if (j >= this.n) break;
      if (j + 1 < this.n && this.p[j + 1] < this.p[j]) j++;
      if (this.p[j] >= pri) break;
      this.p[i] = this.p[j]; this.c[i] = this.c[j]; i = j;
    }
    this.p[i] = pri; this.c[i] = cell;
    return top;
  }
}

/**
 * A planning world: a grid, its clearance, and helpers to go between metres
 * and cells. `occ` is copied, so callers can clear areas without side effects.
 */
export class World {
  constructor(grid, occ = grid.occ) {
    this.w = grid.w; this.h = grid.h; this.res = grid.res; this.x0 = grid.x0; this.y0 = grid.y0;
    this.occ = new Uint8Array(occ);
    this._clr = null;
  }
  get clr() { return this._clr ?? (this._clr = clearance(this.occ, this.w, this.h, this.res)); }
  cell(x, y) {
    const cx = Math.floor((x - this.x0) / this.res), cy = Math.floor((y - this.y0) / this.res);
    return cx < 0 || cy < 0 || cx >= this.w || cy >= this.h ? -1 : cy * this.w + cx;
  }
  xy(c) { return [this.x0 + ((c % this.w) + 0.5) * this.res, this.y0 + (Math.floor(c / this.w) + 0.5) * this.res]; }
  /** Clear (or fill) an oriented rectangle: centre, size along/across heading. */
  setRect(cx, cy, length, width, heading, value) {
    const cu = Math.cos(heading), su = Math.sin(heading), r = Math.hypot(length, width) / 2;
    for (let y = cy - r; y <= cy + r; y += this.res / 2) for (let x = cx - r; x <= cx + r; x += this.res / 2) {
      const dx = x - cx, dy = y - cy;
      if (Math.abs(dx * cu + dy * su) <= length / 2 && Math.abs(-dx * su + dy * cu) <= width / 2) {
        const c = this.cell(x, y);
        if (c >= 0) this.occ[c] = value;
      }
    }
    this._clr = null;
  }
  /** Clearance at a point in metres. */
  clearanceAt(x, y) { const c = this.cell(x, y); return c < 0 ? 0 : this.clr[c]; }
}

/**
 * Dijkstra (goal = -1) or A* (goal >= 0) from `sources` (cells).
 * opts.req: clearance floor in metres; opts.penalty: optional Float32Array of
 * cost multipliers; opts.comfort: metres beyond req at which the closeness
 * cost fades out; opts.allow: Uint8Array of cells passable whatever their
 * clearance (the vehicle's own parking spot, the pick and drop approach).
 * Returns { dist, parent, visited, cost } (cost of the goal for A*).
 */
export function search(world, sources, { goal = -1, req, penalty = null, comfort = 1.0, allow = null, closeness = 2 }) {
  const { w, h, res } = world;
  const clr = world.clr;
  const N = w * h;
  const dist = new Float64Array(N).fill(Infinity);
  const parent = new Int32Array(N).fill(-1);
  const visited = new Uint8Array(N);
  const heap = new Heap();
  const gx = goal >= 0 ? goal % w : 0, gy = goal >= 0 ? Math.floor(goal / w) : 0;
  const hfun = goal >= 0 ? (c) => Math.hypot((c % w) - gx, Math.floor(c / w) - gy) * res : () => 0;
  const passable = (c) => clr[c] >= req || (allow && allow[c]);
  for (const s of sources) { if (s < 0) continue; dist[s] = 0; heap.push(hfun(s), s); }
  while (heap.n) {
    const c = heap.pop();
    if (visited[c]) continue;
    visited[c] = 1;
    if (c === goal) break;
    const cx = c % w, cy = (c / w) | 0;
    for (let k = 0; k < 8; k++) {
      const nx = cx + DIRS[k][0], ny = cy + DIRS[k][1];
      if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
      const n = ny * w + nx;
      if (visited[n] || !passable(n)) continue;
      // Diagonal moves may not cut a blocked corner.
      if (k >= 4 && (!passable(cy * w + nx) || !passable(ny * w + cx))) continue;
      const near = Math.max(0, Math.min(1, 1 - (clr[n] - req) / comfort));
      let step = DIRS[k][2] * res * (1 + closeness * near);
      if (penalty) step *= penalty[n];
      const nd = dist[c] + step;
      if (nd < dist[n]) { dist[n] = nd; parent[n] = c; heap.push(nd + hfun(n), n); }
    }
  }
  return { dist, parent, visited, cost: goal >= 0 ? dist[goal] : undefined };
}

/** Follow parent pointers from `cell` back to a source; returns cells source-first. */
export function trace(parent, cell) {
  const out = [];
  for (let c = cell; c >= 0; c = parent[c]) out.push(c);
  return out.reverse();
}

/** Is the straight segment a-b (metres) at least `req` clear everywhere? */
export function lineClear(world, [ax, ay], [bx, by], req, allow = null) {
  const steps = Math.ceil(Math.hypot(bx - ax, by - ay) / (world.res / 2));
  for (let i = 0; i <= steps; i++) {
    const t = steps ? i / steps : 0;
    const c = world.cell(ax + (bx - ax) * t, ay + (by - ay) * t);
    if (c < 0) return false;
    if (world.clr[c] < req && !(allow && allow[c])) return false;
  }
  return true;
}

/** Shortcut a cell path into straight segments that keep the clearance floor. */
export function smooth(world, cells, req, allow = null) {
  const pts = cells.map((c) => world.xy(c));
  if (pts.length < 3) return pts;
  const out = [pts[0]];
  let i = 0;
  while (i < pts.length - 1) {
    let j = pts.length - 1;
    // Look ahead in bounded windows: much faster than testing every pair.
    j = Math.min(j, i + 400);
    while (j > i + 1 && !lineClear(world, pts[i], pts[j], req, allow)) j = i + 1 + Math.floor((j - i - 1) * 0.8);
    out.push(pts[j]);
    i = j;
  }
  return out;
}

export function pathLength(pts) {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return L;
}

/** Minimum clearance along a polyline (metres), and where it happens. */
export function minClearance(world, pts, skip = null) {
  let best = Infinity, at = null;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / world.res));
    for (let s = 0; s <= steps; s++) {
      const x = ax + ((bx - ax) * s) / steps, y = ay + ((by - ay) * s) / steps;
      const c = world.cell(x, y);
      if (c < 0 || (skip && skip[c])) continue;
      if (world.clr[c] < best) { best = world.clr[c]; at = [x, y]; }
    }
  }
  return { clearance: best, at };
}

/** Cost multipliers that push a new search away from earlier routes. */
export function avoidPenalty(world, routes, radius = 2.0, factor = 5) {
  const pen = new Float32Array(world.w * world.h).fill(1);
  const r = Math.ceil(radius / world.res);
  for (const pts of routes) {
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
      const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / world.res));
      for (let s = 0; s <= steps; s++) {
        const c = world.cell(ax + ((bx - ax) * s) / steps, ay + ((by - ay) * s) / steps);
        if (c < 0) continue;
        const cx = c % world.w, cy = Math.floor(c / world.w);
        for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
          if (dx * dx + dy * dy > r * r) continue;
          const x = cx + dx, y = cy + dy;
          if (x >= 0 && y >= 0 && x < world.w && y < world.h) pen[y * world.w + x] = factor;
        }
      }
    }
  }
  return pen;
}
