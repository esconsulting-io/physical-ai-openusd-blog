// A small software 3D renderer: perspective camera, z-buffer, flat shading,
// 2x supersampling, and an outline around one highlighted object.
//
// It streams: create a renderer, draw each mesh as you read it from the stage
// (with all of that mesh's instances), then finish into a canvas. Nothing is
// kept between meshes, and nothing is allocated per vertex or per triangle,
// so memory stays at the image buffers (about 50 bytes per output pixel) plus
// one mesh's transformed vertices. A full-scene render of the warehouse
// (27,389 instances, 154 M triangles) adds well under 100 MB to the stage.
import { mix, hex } from "./raster.js";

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
 * Start a render.
 *   const R = createRenderer(cam, { highlight: 1 });
 *   R.drawMesh(positions, indices, [{ matrix, color: [r, g, b], id }, ...]);  // per mesh
 *   const { triangles, project } = R.finish(canvas);
 * positions: local-space xyz (Float32Array); indices: triangles; matrix:
 * column-major 4x4 local-to-world. drawMesh does not keep its arguments, so
 * they may be views of WASM memory (lib/stage.js withMesh / forEachGeometry).
 * `id` is matched against `highlight` to outline one object.
 */
export function createRenderer(cam, { light = [0.45, -0.35, 0.82], background = null, highlight = -1, outline = [30, 34, 40], fog = [246, 244, 238], fogStart = 6, fogEnd = 30 } = {}) {
  const S = 2;
  const W = cam.w * S, H = cam.h * S;
  const k = cam.k * S;
  const near = 0.1;
  const zbuf = new Float32Array(W * H).fill(Infinity);
  const color = new Uint8ClampedArray(W * H * 3);
  const ids = new Int32Array(W * H).fill(-1);
  // Background: vertical gradient.
  for (let y = 0; y < H; y++) {
    const c = background ?? mix([236, 238, 242], [250, 249, 245], y / H);
    for (let x = 0; x < W; x++) { const i = 3 * (y * W + x); color[i] = c[0]; color[i + 1] = c[1]; color[i + 2] = c[2]; }
  }
  const L = norm(light);
  const [ex, ey, ez] = cam.eye, [rx, ry, rz] = cam.r, [ux, uy, uz] = cam.u, [fx, fy, fz] = cam.f;
  // Transformed vertices of the current instance, reused (grown as needed).
  let wv = new Float64Array(0), cv = new Float64Array(0);
  let drawn = 0;

  /**
   * Is the local box lb = [x0,y0,z0,x1,y1,z1], placed by matrix m, possibly
   * in view? Conservative: false only when all 8 corners are behind the
   * camera, or all in front and off the same side of the image.
   */
  function inView(lb, m) {
    let behind = 0, left = 0, right = 0, above = 0, below = 0;
    for (let c = 0; c < 8; c++) {
      const x = c & 1 ? lb[3] : lb[0], y = c & 2 ? lb[4] : lb[1], z = c & 4 ? lb[5] : lb[2];
      const dx = m[0] * x + m[4] * y + m[8] * z + m[12] - ex;
      const dy = m[1] * x + m[5] * y + m[9] * z + m[13] - ey;
      const dz = m[2] * x + m[6] * y + m[10] * z + m[14] - ez;
      const cz = dx * fx + dy * fy + dz * fz;
      if (cz < near) { behind++; continue; }
      const sx = W / 2 + (k * (dx * rx + dy * ry + dz * rz)) / cz;
      const sy = H / 2 - (k * (dx * ux + dy * uy + dz * uz)) / cz;
      if (sx < 0) left++; else if (sx > W) right++;
      if (sy < 0) above++; else if (sy > H) below++;
    }
    if (behind === 8) return false;
    if (behind) return true;
    return !(left === 8 || right === 8 || above === 8 || below === 8);
  }

  let skipped = 0;
  /** Draw one mesh's instances. `bounds` (the mesh's local box) enables culling. */
  function drawMesh(pos, idx, instances, bounds = null) {
    const n = pos.length / 3;
    if (wv.length < n * 3) { wv = new Float64Array(n * 3); cv = new Float64Array(n * 3); }
    for (const { matrix: m, color: base, id } of instances) {
      if (bounds && !inView(bounds, m)) { skipped++; continue; }
      for (let v = 0, o = 0; v < n; v++, o += 3) {
        const x = pos[o], y = pos[o + 1], z = pos[o + 2];
        const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
        const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
        const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
        wv[o] = wx; wv[o + 1] = wy; wv[o + 2] = wz;
        const dx = wx - ex, dy = wy - ey, dz = wz - ez;
        cv[o] = dx * rx + dy * ry + dz * rz;
        cv[o + 1] = dx * ux + dy * uy + dz * uz;
        cv[o + 2] = dx * fx + dy * fy + dz * fz;
      }
      const b0 = base[0], b1 = base[1], b2 = base[2];
      for (let t = 0; t < idx.length; t += 3) {
        const a3 = 3 * idx[t], b3 = 3 * idx[t + 1], c3 = 3 * idx[t + 2];
        const za = cv[a3 + 2], zb = cv[b3 + 2], zc = cv[c3 + 2];
        if (za < near || zb < near || zc < near) continue;
        // Screen positions.
        const ax = W / 2 + (k * cv[a3]) / za, ay = H / 2 - (k * cv[a3 + 1]) / za;
        const bx = W / 2 + (k * cv[b3]) / zb, by = H / 2 - (k * cv[b3 + 1]) / zb;
        const cx = W / 2 + (k * cv[c3]) / zc, cy = H / 2 - (k * cv[c3 + 1]) / zc;
        const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
        if (Math.abs(area) < 1e-6) continue;
        const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx))), maxX = Math.min(W - 1, Math.ceil(Math.max(ax, bx, cx)));
        const minY = Math.max(0, Math.floor(Math.min(ay, by, cy))), maxY = Math.min(H - 1, Math.ceil(Math.max(ay, by, cy)));
        if (minX > maxX || minY > maxY) continue;
        // Flat shading from the world-space face normal (double-sided).
        const e1x = wv[b3] - wv[a3], e1y = wv[b3 + 1] - wv[a3 + 1], e1z = wv[b3 + 2] - wv[a3 + 2];
        const e2x = wv[c3] - wv[a3], e2y = wv[c3 + 1] - wv[a3 + 1], e2z = wv[c3 + 2] - wv[a3 + 2];
        const nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
        const nl = Math.hypot(nx, ny, nz) || 1;
        const lit = 0.5 + 0.5 * Math.abs((nx / nl) * L[0] + (ny / nl) * L[1] + (nz / nl) * L[2]);
        const zMid = (za + zb + zc) / 3;
        const ft = Math.max(0, Math.min(0.85, (zMid - fogStart) / (fogEnd - fogStart)));
        const cr = b0 * lit + (fog[0] - b0 * lit) * ft, cg = b1 * lit + (fog[1] - b1 * lit) * ft, cb = b2 * lit + (fog[2] - b2 * lit) * ft;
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
            color[3 * i] = cr; color[3 * i + 1] = cg; color[3 * i + 2] = cb;
          }
        }
        drawn++;
      }
    }
  }

  /** Project a world point to canvas pixels (or null if behind the camera). */
  function project(p) {
    const dx = p[0] - ex, dy = p[1] - ey, dz = p[2] - ez;
    const cz = dx * fx + dy * fy + dz * fz;
    if (cz < near) return null;
    return [cam.w / 2 + (cam.k * (dx * rx + dy * ry + dz * rz)) / cz, cam.h / 2 - (cam.k * (dx * ux + dy * uy + dz * uz)) / cz];
  }

  function finish(canvas) {
    // Outline: pixels of the highlighted object next to other pixels, plus
    // depth discontinuities everywhere (soft), for a clean illustrated look.
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const z = zbuf[i];
      if (z === Infinity) continue;
      const isH = ids[i] === highlight;
      let edgeH = false, depthEdge = 0;
      for (let q = 0; q < 4; q++) {
        const j = q === 0 ? i - 1 : q === 1 ? i + 1 : q === 2 ? i - W : i + W;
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
    const out = [0, 0, 0];
    for (let y = 0; y < cam.h; y++) for (let x = 0; x < cam.w; x++) {
      let r = 0, g = 0, b = 0;
      for (let dy = 0; dy < S; dy++) for (let dx = 0; dx < S; dx++) {
        const i = 3 * ((y * S + dy) * W + (x * S + dx));
        r += color[i]; g += color[i + 1]; b += color[i + 2];
      }
      out[0] = r / 4; out[1] = g / 4; out[2] = b / 4;
      canvas.set(x, y, out);
    }
    return { triangles: drawn, culledInstances: skipped, project };
  }

  return { drawMesh, finish, project, inView };
}

/** Flat colour for a placed asset from the index (null: structure, walls, roof). */
export function assetColor(asset) {
  if (!asset) return hex("#9aa1a8");
  if (asset.box) return asset.mass >= 10 ? hex("#b8834b") : hex("#d4ad7a");
  if (asset.kind === "rack") return hex("#4f74a8");
  if (asset.kind === "pallet") return hex("#a5835a");
  if (asset.kind === "forklift") return hex("#e07a2e");
  if (asset.kind === "tape") return hex("#e9c13b");
  return hex("#a8b3ab");
}

/**
 * Render a list of meshes in one call (all held in memory first).
 * meshes: [{ positions, indices, matrix, color: [r,g,b], id }]
 * Prefer createRenderer and draw each mesh as you read it.
 */
export function render(canvas, cam, meshes, opts = {}) {
  const R = createRenderer(cam, opts);
  for (const m of meshes) R.drawMesh(m.positions, m.indices, [m]);
  return R.finish(canvas);
}
