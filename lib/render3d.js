// A small software 3D renderer: perspective camera, z-buffer, flat shading,
// 2x supersampling, and an outline around one highlighted object.
// Enough to show "this box, on this rack" from the meshes of the OpenUSD stage.
import { mix } from "./raster.js";

function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function norm(a) { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }

/**
 * Camera looking from `eye` at `target`, Z up, vertical field of view `fov`
 * (degrees), for an image of w x h pixels.
 */
export function camera(eye, target, fov, w, h) {
  const f = norm(sub(target, eye));
  const r = norm(cross(f, [0, 0, 1]));
  const u = cross(r, f);
  const k = h / 2 / Math.tan((fov * Math.PI) / 360);
  return { eye, f, r, u, k, w, h };
}

/**
 * Render meshes into an RGB canvas (lib/raster.js Canvas).
 * meshes: [{ positions: Float32Array, indices, matrix: number[16], color: [r,g,b], id: number }]
 * highlight: the id to outline.
 */
export function render(canvas, cam, meshes, { light = [0.45, -0.35, 0.82], background = null, highlight = -1, outline = [30, 34, 40], fog = [246, 244, 238], fogStart = 6, fogEnd = 30 } = {}) {
  const S = 2;
  const W = cam.w * S, H = cam.h * S;
  const k = cam.k * S;
  const zbuf = new Float32Array(W * H).fill(Infinity);
  const color = new Uint8ClampedArray(W * H * 3);
  const ids = new Int32Array(W * H).fill(-1);
  // Background: vertical gradient.
  for (let y = 0; y < H; y++) {
    const c = background ?? mix([236, 238, 242], [250, 249, 245], y / H);
    for (let x = 0; x < W; x++) { const i = 3 * (y * W + x); color[i] = c[0]; color[i + 1] = c[1]; color[i + 2] = c[2]; }
  }
  const L = norm(light);
  const near = 0.1;
  const toCam = (p) => {
    const d = sub(p, cam.eye);
    return [dot(d, cam.r), dot(d, cam.u), dot(d, cam.f)];
  };
  let drawn = 0;
  for (const mesh of meshes) {
    const { positions: pos, indices: idx, matrix: m, color: base, id } = mesh;
    const n = pos.length / 3;
    const wv = new Float64Array(n * 3);
    const cv = new Float64Array(n * 3);
    for (let v = 0; v < n; v++) {
      const x = pos[3 * v], y = pos[3 * v + 1], z = pos[3 * v + 2];
      const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
      const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
      const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
      wv[3 * v] = wx; wv[3 * v + 1] = wy; wv[3 * v + 2] = wz;
      const c = toCam([wx, wy, wz]);
      cv[3 * v] = c[0]; cv[3 * v + 1] = c[1]; cv[3 * v + 2] = c[2];
    }
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t], b = idx[t + 1], c = idx[t + 2];
      const za = cv[3 * a + 2], zb = cv[3 * b + 2], zc = cv[3 * c + 2];
      if (za < near || zb < near || zc < near) continue;
      // Screen positions.
      const ax = W / 2 + (k * cv[3 * a]) / za, ay = H / 2 - (k * cv[3 * a + 1]) / za;
      const bx = W / 2 + (k * cv[3 * b]) / zb, by = H / 2 - (k * cv[3 * b + 1]) / zb;
      const cx = W / 2 + (k * cv[3 * c]) / zc, cy = H / 2 - (k * cv[3 * c + 1]) / zc;
      const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      if (Math.abs(area) < 1e-6) continue;
      const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx))), maxX = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
      const minY = Math.max(0, Math.floor(Math.min(ay, by, cy))), maxY = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
      if (minX > maxX || minY > maxY) continue;
      // Flat shading from the world-space face normal (double-sided).
      const nrm = norm(cross(
        [wv[3 * b] - wv[3 * a], wv[3 * b + 1] - wv[3 * a + 1], wv[3 * b + 2] - wv[3 * a + 2]],
        [wv[3 * c] - wv[3 * a], wv[3 * c + 1] - wv[3 * a + 1], wv[3 * c + 2] - wv[3 * a + 2]]));
      const lit = 0.5 + 0.5 * Math.abs(dot(nrm, L));
      const zMid = (za + zb + zc) / 3;
      const fogT = Math.max(0, Math.min(0.85, (zMid - fogStart) / (fogEnd - fogStart)));
      const col = mix([base[0] * lit, base[1] * lit, base[2] * lit], fog, fogT);
      // Perspective-correct depth via 1/z interpolation.
      const iza = 1 / za, izb = 1 / zb, izc = 1 / zc;
      for (let y = minY; y <= maxY; y++) {
        const py = y + 0.5;
        for (let x = minX; x <= maxX; x++) {
          const px = x + 0.5;
          const w0 = ((bx - px) * (cy - py) - (cx - px) * (by - py)) / area;
          const w1 = ((cx - px) * (ay - py) - (ax - px) * (cy - py)) / area;
          const w2 = 1 - w0 - w1;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          const z = 1 / (w0 * iza + w1 * izb + w2 * izc);
          const i = y * W + x;
          if (z >= zbuf[i]) continue;
          zbuf[i] = z;
          ids[i] = id;
          color[3 * i] = col[0]; color[3 * i + 1] = col[1]; color[3 * i + 2] = col[2];
        }
      }
      drawn++;
    }
  }
  // Outline: pixels of the highlighted object next to other pixels, plus
  // depth discontinuities everywhere (soft), for a clean illustrated look.
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x;
    const z = zbuf[i];
    if (z === Infinity) continue;
    const isH = ids[i] === highlight;
    let edgeH = false, depthEdge = 0;
    for (const j of [i - 1, i + 1, i - W, i + W]) {
      if (isH && ids[j] !== highlight) edgeH = true;
      const dz = zbuf[j] === Infinity ? 1 : Math.abs(zbuf[j] - z) / z;
      if (dz > depthEdge) depthEdge = dz;
    }
    if (edgeH) {
      color[3 * i] = outline[0]; color[3 * i + 1] = outline[1]; color[3 * i + 2] = outline[2];
    } else if (depthEdge > 0.04) {
      const t = Math.min(0.5, depthEdge * 3);
      color[3 * i] *= 1 - t; color[3 * i + 1] *= 1 - t; color[3 * i + 2] *= 1 - t;
    }
  }
  // Downsample 2x2 into the canvas.
  for (let y = 0; y < cam.h; y++) for (let x = 0; x < cam.w; x++) {
    let r = 0, g = 0, b = 0;
    for (let dy = 0; dy < S; dy++) for (let dx = 0; dx < S; dx++) {
      const i = 3 * ((y * S + dy) * W + (x * S + dx));
      r += color[i]; g += color[i + 1]; b += color[i + 2];
    }
    canvas.set(x, y, [r / 4, g / 4, b / 4]);
  }
  /** Project a world point to canvas pixels (or null if behind the camera). */
  const project = (p) => {
    const c = toCam(p);
    if (c[2] < near) return null;
    return [cam.w / 2 + (cam.k * c[0]) / c[2], cam.h / 2 - (cam.k * c[1]) / c[2]];
  };
  return { triangles: drawn, project };
}
