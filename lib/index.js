// The warehouse index: one composition pass over the full stage, turned into
// something the analysis scripts can use quickly.
//
//   assets  every placed catalog asset (box, rack, pallet, forklift, ...) with
//           its prim path, catalog label/Q-code/mass, zone and world AABB
//   docks   the truck bays, found from the docked trailers' floor meshes
//   grid    a top-down raster of the floor (0.1 m cells):
//             occ    1 where something a forklift could hit is (0.10–2.30 m up)
//             height tallest geometry in decimetres (capped at 7 m)
//             kind   what is on top: see KINDS
//
// Building it takes about a minute; scripts read the cached JSON afterwards.
import { composeStage, forEachGeometry, xform } from "./stage.js";
import { loadCatalog, assetKey, isBox } from "./catalog.js";
import { toBase64, fromBase64, writeJson } from "./util.js";

export const INDEX_PATH = "out/cache/warehouse-index.json";
export const ROOT_LAYER = "physical_ai_simready_warehouse_01.usd";

export const KINDS = ["floor", "structure", "rack", "box", "pallet", "forklift", "prop", "tape"];
const K = Object.fromEntries(KINDS.map((k, i) => [k, i]));

const RES = 0.1; // metres per cell
const OCC_LO = 0.1; // ignore floor and floor tape
const OCC_HI = 2.3; // a forklift's mast height, roughly
const H_CAP = 7.0; // above this is roof and ceiling lights

function kindOf(entry, path) {
  if (entry) {
    const l = entry.label.toLowerCase();
    const n = entry.name.toLowerCase();
    if (/tape/.test(l) && !/sealing/.test(l)) return K.tape;
    if (isBox(entry)) return K.box;
    if (/forklift/.test(l)) return K.forklift;
    if (/pallet/.test(l)) return K.pallet;
    if (/rack|shel/.test(l) || /rack|shelv/.test(n)) return K.rack;
    return K.prop;
  }
  if (/rack|shelv/i.test(path)) return K.rack;
  if (/tape/i.test(path)) return K.tape;
  return K.structure;
}

/** Build the index from the dataset and write it to INDEX_PATH. */
export function buildIndex({ dataDir = "data/warehouse", log = () => {} } = {}) {
  const catalog = loadCatalog(`${dataDir}/physical_ai_simready_warehouse_01.csv`);
  const { scene, meta, stats } = composeStage(ROOT_LAYER, { dataDir, log });
  log(`composed: ${meta.instances.length} mesh instances of ${meta.geometryCount} meshes in ${stats.seconds}s`);

  // Raster extent: the stage bounds, padded.
  const [bx0, by0, , bx1, by1] = meta.bounds;
  const x0 = Math.floor(bx0) - 1;
  const y0 = Math.floor(by0) - 1;
  const w = Math.ceil((bx1 + 1 - x0) / RES);
  const h = Math.ceil((by1 + 1 - y0) / RES);
  const occ = new Uint8Array(w * h);
  const height = new Uint8Array(w * h);
  const kind = new Uint8Array(w * h);

  // Asset root for each mesh instance: the innermost ancestor prim whose name
  // matches a catalog asset (skipping prims under Geometry/Materials, which
  // repeat the asset's name).
  const rootCache = new Map();
  function assetRootOf(path) {
    const parts = path.split("/");
    for (let i = parts.length - 1; i >= 2; i--) {
      const prefix = parts.slice(0, i).join("/");
      if (rootCache.has(prefix)) return rootCache.get(prefix);
      const parent = parts[i - 2];
      const seg = parts[i - 1];
      if (parent === "Geometry" || parent === "Materials" || parent === "Looks") continue;
      const entry = catalog.get(assetKey(seg));
      if (entry) {
        const r = { path: prefix, entry };
        rootCache.set(prefix, r);
        return r;
      }
    }
    return null;
  }

  const assets = new Map(); // root path -> asset record
  const docks = [];
  const byGeometry = Array.from({ length: meta.geometryCount }, () => []);
  for (const inst of meta.instances) {
    const root = assetRootOf(inst.path);
    let rec = null;
    if (root) {
      rec = assets.get(root.path);
      if (!rec) {
        const e = root.entry;
        rec = {
          path: root.path,
          name: e.name,
          label: e.label,
          qcode: e.qcode,
          mass: e.mass,
          box: isBox(e),
          zone: root.path.split("/")[2],
          aabb: [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity],
          k: kindOf(e, root.path),
        };
        assets.set(root.path, rec);
      }
    }
    const k = rec ? rec.k : kindOf(null, inst.path);
    const dock = /truckfloor/i.test(inst.path) ? { path: inst.path, aabb: [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity] } : null;
    if (dock) docks.push(dock);
    byGeometry[inst.geometry].push({ m: inst.matrix, rec, k, dock });
  }

  function mark(cx, cy, zlo, zhi, k) {
    if (cx < 0 || cy < 0 || cx >= w || cy >= h) return;
    const ci = cy * w + cx;
    if (k === K.tape) {
      if (height[ci] === 0 && kind[ci] === 0) kind[ci] = K.tape;
      return;
    }
    if (zhi < 0.03 || zlo > H_CAP) return;
    if (zhi >= OCC_LO && zlo <= OCC_HI) occ[ci] = 1;
    const hd = Math.max(1, Math.round(Math.min(zhi, H_CAP) * 10));
    if (hd >= height[ci]) {
      height[ci] = hd;
      kind[ci] = k;
    }
  }
  function markRect(ax, ay, bx, by, zlo, zhi, k) {
    const cx0 = Math.max(0, Math.floor((ax - x0) / RES));
    const cy0 = Math.max(0, Math.floor((ay - y0) / RES));
    const cx1 = Math.min(w - 1, Math.floor((bx - x0) / RES));
    const cy1 = Math.min(h - 1, Math.floor((by - y0) / RES));
    for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) mark(cx, cy, zlo, zhi, k);
  }

  let wx = new Float64Array(0);
  let wy = new Float64Array(0);
  let wz = new Float64Array(0);
  let triangles = 0;
  const t0 = Date.now();
  forEachGeometry(scene, meta, (g, pos, idx, info) => {
    const list = byGeometry[g];
    if (!list.length) return;
    const lb = info.bounds; // local [minx, miny, minz, maxx, maxy, maxz]
    const n = pos.length / 3;
    for (const { m, rec, k, dock } of list) {
      // World AABB from the 8 local corners.
      let ax = Infinity, ay = Infinity, az = Infinity, bx = -Infinity, by = -Infinity, bz = -Infinity;
      for (let c = 0; c < 8; c++) {
        const [x, y, z] = xform(m, c & 1 ? lb[3] : lb[0], c & 2 ? lb[4] : lb[1], c & 4 ? lb[5] : lb[2]);
        if (x < ax) ax = x; if (y < ay) ay = y; if (z < az) az = z;
        if (x > bx) bx = x; if (y > by) by = y; if (z > bz) bz = z;
      }
      // Oriented box for vehicles: heading from the first mesh's transform,
      // extents from every mesh's corners projected onto that frame.
      if (rec && rec.k === K.forklift) {
        if (rec.obbH === undefined) { rec.obbH = Math.atan2(m[1], m[0]); rec.obbR = [Infinity, Infinity, -Infinity, -Infinity]; }
        const cu = Math.cos(rec.obbH), su = Math.sin(rec.obbH);
        for (let c = 0; c < 8; c++) {
          const [x, y] = xform(m, c & 1 ? lb[3] : lb[0], c & 2 ? lb[4] : lb[1], c & 4 ? lb[5] : lb[2]);
          const u = x * cu + y * su, v = -x * su + y * cu;
          const r = rec.obbR;
          if (u < r[0]) r[0] = u; if (v < r[1]) r[1] = v; if (u > r[2]) r[2] = u; if (v > r[3]) r[3] = v;
        }
      }
      for (const box of [rec?.aabb, dock?.aabb]) {
        if (!box) continue;
        box[0] = Math.min(box[0], ax); box[1] = Math.min(box[1], ay); box[2] = Math.min(box[2], az);
        box[3] = Math.max(box[3], bx); box[4] = Math.max(box[4], by); box[5] = Math.max(box[5], bz);
      }
      if (bz < -0.5 || az > H_CAP) continue;
      // Small things (boxes, small props): their AABB footprint is close enough.
      if ((bx - ax < 0.8 && by - ay < 0.8) || k === K.tape) {
        markRect(ax, ay, bx, by, az, bz, k);
        continue;
      }
      // Larger meshes: project every triangle. Vertical faces project to lines,
      // so edges are walked as well as interiors filled.
      if (wx.length < n) { wx = new Float64Array(n); wy = new Float64Array(n); wz = new Float64Array(n); }
      for (let v = 0; v < n; v++) {
        const x = pos[3 * v], y = pos[3 * v + 1], z = pos[3 * v + 2];
        wx[v] = m[0] * x + m[4] * y + m[8] * z + m[12];
        wy[v] = m[1] * x + m[5] * y + m[9] * z + m[13];
        wz[v] = m[2] * x + m[6] * y + m[10] * z + m[14];
      }
      for (let t = 0; t < idx.length; t += 3) {
        const a = idx[t], b = idx[t + 1], c = idx[t + 2];
        const zlo = Math.min(wz[a], wz[b], wz[c]);
        const zhi = Math.max(wz[a], wz[b], wz[c]);
        if (zhi < 0.03 || zlo > H_CAP) continue;
        triangles++;
        const fx0 = (Math.min(wx[a], wx[b], wx[c]) - x0) / RES;
        const fy0 = (Math.min(wy[a], wy[b], wy[c]) - y0) / RES;
        const fx1 = (Math.max(wx[a], wx[b], wx[c]) - x0) / RES;
        const fy1 = (Math.max(wy[a], wy[b], wy[c]) - y0) / RES;
        const cx0 = Math.floor(fx0), cy0 = Math.floor(fy0), cx1 = Math.floor(fx1), cy1 = Math.floor(fy1);
        if (cx1 - cx0 <= 2 && cy1 - cy0 <= 2) {
          for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) mark(cx, cy, zlo, zhi, k);
          continue;
        }
        // Edges.
        const px = [(wx[a] - x0) / RES, (wx[b] - x0) / RES, (wx[c] - x0) / RES];
        const py = [(wy[a] - y0) / RES, (wy[b] - y0) / RES, (wy[c] - y0) / RES];
        for (let e = 0; e < 3; e++) {
          const sx = px[e], sy = py[e], ex = px[(e + 1) % 3], ey = py[(e + 1) % 3];
          const steps = Math.ceil(Math.max(Math.abs(ex - sx), Math.abs(ey - sy)) * 2) + 1;
          for (let s = 0; s <= steps; s++) {
            const f = s / steps;
            mark(Math.floor(sx + (ex - sx) * f), Math.floor(sy + (ey - sy) * f), zlo, zhi, k);
          }
        }
        // Interior, sampled at cell centres.
        const area = (px[1] - px[0]) * (py[2] - py[0]) - (px[2] - px[0]) * (py[1] - py[0]);
        if (Math.abs(area) < 1) continue;
        for (let cy = Math.max(0, cy0); cy <= Math.min(h - 1, cy1); cy++) {
          for (let cx = Math.max(0, cx0); cx <= Math.min(w - 1, cx1); cx++) {
            const qx = cx + 0.5, qy = cy + 0.5;
            const e0 = (px[1] - px[0]) * (qy - py[0]) - (py[1] - py[0]) * (qx - px[0]);
            const e1 = (px[2] - px[1]) * (qy - py[1]) - (py[2] - py[1]) * (qx - px[1]);
            const e2 = (px[0] - px[2]) * (qy - py[2]) - (py[0] - py[2]) * (qx - px[2]);
            if ((e0 >= 0 && e1 >= 0 && e2 >= 0) || (e0 <= 0 && e1 <= 0 && e2 <= 0)) mark(cx, cy, zlo, zhi, k);
          }
        }
      }
    }
  });
  log(`rasterized ${triangles} triangles in ${(Date.now() - t0) / 1000}s`);

  const r3 = (v) => Math.round(v * 1000) / 1000;
  const assetList = [...assets.values()]
    .filter((a) => Number.isFinite(a.aabb[0]))
    .map(({ k, obbH, obbR, ...a }) => {
      const out = { ...a, kind: KINDS[k], aabb: a.aabb.map(r3) };
      if (obbR) {
        // The SimReady forklifts are modelled long along their local y axis
        // (forks to counterweight), so that is the driving axis.
        const cu = Math.cos(obbH), su = Math.sin(obbH);
        const u = (obbR[0] + obbR[2]) / 2, v = (obbR[1] + obbR[3]) / 2;
        out.obb = {
          center: [r3(u * cu - v * su), r3(u * su + v * cu)],
          width: r3(obbR[2] - obbR[0]),
          length: r3(obbR[3] - obbR[1]),
          heading: r3(obbH + Math.PI / 2),
        };
      }
      return out;
    });
  const index = {
    source: {
      dataset: "nvidia/PhysicalAI-SimReady-Warehouse-01",
      revision: "c7fe115cb79c7ddbd0532630d7768b5736b0ecc4",
      root: ROOT_LAYER,
      composition: stats,
      meshInstances: meta.instances.length,
      meshes: meta.geometryCount,
      upAxis: meta.upAxis,
      metersPerUnit: meta.metersPerUnit,
      bounds: meta.bounds.map(r3),
    },
    kinds: KINDS,
    grid: {
      x0, y0, res: RES, w, h,
      occBand: [OCC_LO, OCC_HI],
      occ: toBase64(occ),
      height: toBase64(height),
      kind: toBase64(kind),
    },
    docks: docks
      .filter((d) => Number.isFinite(d.aabb[0]))
      .map((d) => ({ path: d.path.split("/").slice(0, 4).join("/"), mesh: d.path, aabb: d.aabb.map(r3) })),
    assets: assetList,
  };
  writeJson(INDEX_PATH, index);
  return index;
}

/** Read the cached index (run `make index` first), with the rasters decoded. */
export function loadIndex(path = INDEX_PATH) {
  let text;
  try {
    text = sugarbun.readText(path);
  } catch (e) {
    throw new Error(`${path} not found or not readable: run \`make index\` first (${e.message || e})`);
  }
  const index = JSON.parse(text);
  const g = index.grid;
  g.occ = fromBase64(g.occ);
  g.height = fromBase64(g.height);
  g.kind = fromBase64(g.kind);
  return index;
}

/**
 * Function from a prim path to the placed asset that contains it (the
 * nearest ancestor that is an index asset), or null for structure.
 */
export function assetLookup(index) {
  const assets = new Map(index.assets.map((a) => [a.path, a]));
  return (path) => {
    const parts = path.split("/");
    for (let i = parts.length; i > 1; i--) {
      const a = assets.get(parts.slice(0, i).join("/"));
      if (a) return a;
    }
    return null;
  };
}

/** Asset AABB centre. */
export const centerOf = (a) => [(a.aabb[0] + a.aabb[3]) / 2, (a.aabb[1] + a.aabb[4]) / 2, (a.aabb[2] + a.aabb[5]) / 2];
