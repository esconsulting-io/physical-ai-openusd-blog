// Which is the heaviest box in the simulated warehouse, and where is it?
//
//   make heaviest  -> out/warehouse-map.png   top-down map, every box coloured by mass
//                     out/heaviest-box.png    3D close-up of the heaviest box on its rack
//                     out/heaviest-box.json
//
// Masses come from the dataset's CSV catalog (the stage authors none). Four
// boxes tie at 50 kg; the close-up shows the one the forklift route picks
// (the quickest of the four to deliver), and the map rings all four.
import { loadIndex, centerOf, ROOT_LAYER } from "../lib/index.js";
import { heaviestBoxes, planTrips } from "../lib/trip.js";
import { composeStage } from "../lib/stage.js";
import { Canvas, hex, mix } from "../lib/raster.js";
import { encodePNG } from "../lib/png.js";
import { camera, render } from "../lib/render3d.js";
import { makeView, drawBaseMap, aabbPx, rectPx, scaleBar, northArrow, PALETTE as P } from "../lib/map.js";
import { writeFile, writeJson, round } from "../lib/util.js";

export default function (args: { dataDir?: string } = {}) {
  const dataDir = args.dataDir ?? "data/warehouse";
  const index = loadIndex();
  const heaviest = heaviestBoxes(index);
  const plan = planTrips(index);
  const target = plan.winner ? heaviest.find((b: any) => b.path === plan.winner.box) : heaviest[0];
  const ids = new Map(heaviest.map((b: any, i: number) => [b.path, `B${i + 1}`]));

  writeFile("out/warehouse-map.png", drawMassMap(index, heaviest, target, ids));
  const close = drawCloseUp(index, target, plan, dataDir, ids.get(target.path)!);
  writeFile("out/heaviest-box.png", close.png);

  const out = {
    question: "What is the heaviest box in the simulated warehouse?",
    answer: `${target.name.replace(/_physics$/, "")}, ${target.mass} kg (catalog mass). ${heaviest.length} placed boxes of this type tie for heaviest.`,
    massSource: "dataset CSV catalog (physical_ai_simready_warehouse_01.csv); the stage authors no UsdPhysics mass",
    heaviest: heaviest.map((b: any) => ({
      id: ids.get(b.path), path: b.path, asset: b.name, label: b.label, qcode: b.qcode, mass: b.mass, zone: b.zone,
      center: centerOf(b).map((v: number) => round(v)), shelfHeight: round(b.aabb[2]), size: [0, 1, 2].map((i) => round(b.aabb[i + 3] - b.aabb[i])),
    })),
    closeUp: { box: ids.get(target.path), path: target.path, why: "the quickest of the tied boxes to deliver (see forklift-route)", meshes: close.meshes, triangles: close.triangles },
    images: ["out/warehouse-map.png", "out/heaviest-box.png"],
  };
  writeJson("out/heaviest-box.json", out);
  return { answer: out.answer, closeUp: out.closeUp.box, wrote: [...out.images, "out/heaviest-box.json"] };
}

/** Mass colour ramp: light sand (light) to deep red-brown (heavy), log scale. */
function massColor(kg: number) {
  const stops = [hex("#f3e3b5"), hex("#e7b15c"), hex("#d0702f"), hex("#9c2f1f"), hex("#5a1414")];
  const t = Math.max(0, Math.min(1, Math.log10(Math.max(kg, 0.1) / 0.1) / Math.log10(50 / 0.1)));
  const f = t * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(f));
  return mix(stops[i], stops[i + 1], f - i);
}

function drawMassMap(index: any, heaviest: any[], target: any, ids: Map<string, string>): Uint8Array {
  const W = 2400, H = 1530;
  const c = new Canvas(W, H, hex("#faf9f5"));
  const view = makeView({ x0: -62, y0: -102, x1: 16, y1: -38 }, 21, 40, 130);
  const boxes = index.assets.filter((a: any) => a.box && a.mass != null);
  const total = boxes.reduce((s: number, b: any) => s + b.mass, 0);
  c.text(40, 30, "Where the weight is: every box in the warehouse by mass", "b48", P.ink);
  c.text(40, 90, `${boxes.length.toLocaleString("en-US")} placed boxes, ${Math.round(total).toLocaleString("en-US")} kg in all · mass from the dataset catalog, positions from the composed OpenUSD stage`, "r20", P.muted);
  drawBaseMap(c, index.grid, view, { fade: 0.55 });
  // Boxes, light first so heavy ones sit on top.
  for (const b of [...boxes].sort((a: any, z: any) => a.mass - z.mass)) {
    const r = aabbPx(view, b.aabb);
    const s = Math.max(r.w, r.h) < 4 ? 2 : 0; // keep tiny boxes visible
    c.fillRect(r.x - s / 2, r.y - s / 2, r.w + s, r.h + s, massColor(b.mass), 0.95);
  }
  for (const f of index.assets.filter((a: any) => a.kind === "forklift" && a.obb)) {
    const pts = rectPx(view, f.obb.center[0], f.obb.center[1], f.obb.length, f.obb.width, f.obb.heading);
    c.fillPoly(pts, [255, 255, 255]);
    c.stroke([...pts, pts[0]], 2.5, P.forklift);
  }
  for (const d of index.docks) {
    const r = aabbPx(view, d.aabb);
    c.roundRect(r.x, r.y, r.w, r.h, 4, null, { stroke: P.grey, strokeWidth: 2 });
  }
  index.docks.forEach((d: any, i: number) => {
    const r = aabbPx(view, d.aabb);
    c.text(r.x + r.w / 2 + 18, r.y + r.h / 2 - 12, `DOCK ${i + 1}`, "s20", P.muted, { align: "center" });
  });
  for (const b of heaviest) {
    const [x, y] = view.px(centerOf(b)[0], centerOf(b)[1]);
    const isT = b.path === target.path;
    c.ring(x, y, 26, isT ? 5 : 3.5, P.ink);
    c.label(x + 30, y - 16, `${ids.get(b.path)} · ${b.mass} kg${isT ? " (close-up)" : ""}`, "s20", isT ? [255, 255, 255] : P.ink, isT ? P.ink : [255, 255, 255], { border: P.ink });
  }
  scaleBar(c, view, 70, 130 + view.height - 60, 10);
  northArrow(c, 40 + view.width - 40, 170);
  c.roundRect(40, 130, view.width, view.height, 0, null, { stroke: P.panelLine, strokeWidth: 1.5 });

  // Panel: colour ramp, heaviest types, totals by zone.
  const px = 40 + view.width + 36, pw = W - px - 40;
  c.roundRect(px, 130, pw, view.height, 14, P.panel, { stroke: P.panelLine, strokeWidth: 1.5 });
  let y = 152;
  const x = px + 26;
  c.text(x, y, "Box mass (kg, log scale)", "s26", P.ink);
  y += 48;
  const rampW = pw - 52;
  for (let i = 0; i < rampW; i++) {
    const kg = 0.1 * Math.pow(500, i / rampW);
    c.fillRect(x + i, y, 1.5, 26, massColor(kg));
  }
  for (const kg of [0.1, 1, 10, 50]) {
    const t = Math.log10(kg / 0.1) / Math.log10(500);
    c.fillRect(x + t * rampW - 1, y + 26, 2, 8, P.ink);
    c.text(x + t * rampW, y + 38, String(kg), "r16", P.ink, { align: t > 0.95 ? "right" : t < 0.05 ? "left" : "center" });
  }
  y += 86;
  c.text(x, y, "Heaviest box types", "s26", P.ink);
  y += 44;
  const types = new Map<string, any>();
  for (const b of boxes) {
    const t = types.get(b.name) ?? { name: b.name, mass: b.mass, count: 0 };
    t.count++;
    types.set(b.name, t);
  }
  const topTypes = [...types.values()].sort((a, z) => z.mass - a.mass || z.count - a.count).slice(0, 10);
  c.text(x, y, "Type", "s20", P.muted);
  c.text(x + pw - 230, y, "kg", "s20", P.muted, { align: "right" });
  c.text(x + pw - 140, y, "placed", "s20", P.muted, { align: "right" });
  y += 32;
  for (const t of topTypes) {
    c.fillRect(x, y + 5, 16, 16, massColor(t.mass));
    c.text(x + 26, y, t.name.replace(/_physics$/, "").replace(/_01$/, ""), "r20", P.ink);
    c.text(x + pw - 230, y, String(t.mass), "r20", P.ink, { align: "right" });
    c.text(x + pw - 140, y, String(t.count), "r20", P.ink, { align: "right" });
    y += 30;
  }
  y += 24;
  c.text(x, y, "Box mass by zone", "s26", P.ink);
  y += 44;
  const zones = new Map<string, { kg: number; n: number }>();
  for (const b of boxes) {
    const z = zones.get(b.zone) ?? { kg: 0, n: 0 };
    z.kg += b.mass; z.n++;
    zones.set(b.zone, z);
  }
  const zl = [...zones.entries()].sort((a, z) => z[1].kg - a[1].kg);
  const maxKg = zl[0][1].kg;
  for (const [name, z] of zl) {
    c.text(x, y, name.replace(/_/g, " "), "r20", P.ink);
    const bw = (pw - 52) * 0.55 * (z.kg / maxKg);
    c.roundRect(x, y + 30, Math.max(4, bw), 14, 4, mix(P.box, P.ink, 0.15));
    c.text(x + bw + 10, y + 26, `${Math.round(z.kg).toLocaleString("en-US")} kg · ${z.n} boxes`, "r16", P.muted);
    y += 62;
  }
  c.text(40, H - 34, "Data: NVIDIA PhysicalAI-SimReady-Warehouse-01 (CC-BY-4.0) · OpenUSD parsing: Hugging Face usd-web-viewer (WASM, MIT) · Masses: dataset CSV catalog", "r16", P.muted);
  return encodePNG(c.w, c.h, c.px);
}

/** Colour for a mesh by what it belongs to. */
function meshColor(asset: any) {
  if (!asset) return hex("#9aa1a8");
  if (asset.box) return asset.mass >= 10 ? hex("#b8834b") : hex("#d4ad7a");
  if (asset.kind === "rack") return hex("#4f74a8");
  if (asset.kind === "pallet") return hex("#a5835a");
  if (asset.kind === "forklift") return hex("#e07a2e");
  if (asset.kind === "tape") return hex("#e9c13b");
  return hex("#a8b3ab");
}

function drawCloseUp(index: any, target: any, plan: any, dataDir: string, id: string) {
  const W = 1600, H = 1100;
  const [bx, by, bz] = centerOf(target);
  // Look from the aisle side (where the forklift stands), three-quarter view.
  const bi = plan.boxes?.findIndex((b: any) => b.path === target.path) ?? -1;
  const dir = bi >= 0 && plan.picks?.[bi] ? plan.picks[bi].dir : [0, 1];
  const side = [-dir[1], dir[0]];
  const eye = [bx + dir[0] * 5.2 + side[0] * 2.6, by + dir[1] * 5.2 + side[1] * 2.6, bz + 1.6];
  const look = [bx, by, bz - 0.1];
  const cam = camera(eye, look, 48, W, H);
  const R = 9; // metres around the box worth drawing

  // Compose the stage again for its geometry, keep meshes near the box.
  const { scene, meta } = composeStage(ROOT_LAYER, { dataDir });
  const assets = new Map(index.assets.map((a: any) => [a.path, a]));
  const assetOf = (path: string) => {
    const parts = path.split("/");
    for (let i = parts.length; i > 1; i--) {
      const a = assets.get(parts.slice(0, i).join("/"));
      if (a) return a;
    }
    return null;
  };
  const wanted = new Map<number, any[]>();
  for (const inst of meta.instances) {
    const m = inst.matrix;
    const tx = m[12], ty = m[13];
    // Instances whose origin is near, plus big ones (floor, walls) that span the view.
    const a = assetOf(inst.path);
    const near = Math.hypot(tx - bx, ty - by) < R || (a && Math.hypot(centerOf(a)[0] - bx, centerOf(a)[1] - by) < R);
    if (!near && !/floor|wall|warehouse/i.test(inst.path)) continue;
    if (!wanted.has(inst.geometry)) wanted.set(inst.geometry, []);
    wanted.get(inst.geometry)!.push({ inst, asset: a });
  }
  const meshes: any[] = [];
  for (const [g, list] of wanted) {
    const r = scene.read(g, 2_000_000);
    if (!r) continue;
    const info = JSON.parse(r);
    if (info.overBudget) continue;
    const positions = scene.positions();
    let indices;
    try { indices = scene.indices16(); } catch (_) { indices = scene.indices(); }
    for (const { inst, asset } of list) {
      // Skip instances whose world box is far from the view.
      const lb = info.bounds, m = inst.matrix;
      let ax = Infinity, ay = Infinity, az = Infinity, cx = -Infinity, cy = -Infinity, cz = -Infinity;
      for (let k = 0; k < 8; k++) {
        const x = k & 1 ? lb[3] : lb[0], y = k & 2 ? lb[4] : lb[1], z = k & 4 ? lb[5] : lb[2];
        const wx = m[0] * x + m[4] * y + m[8] * z + m[12], wy = m[1] * x + m[5] * y + m[9] * z + m[13], wz = m[2] * x + m[6] * y + m[10] * z + m[14];
        ax = Math.min(ax, wx); ay = Math.min(ay, wy); az = Math.min(az, wz); cx = Math.max(cx, wx); cy = Math.max(cy, wy); cz = Math.max(cz, wz);
      }
      if (ax > bx + R || cx < bx - R || ay > by + R || cy < by - R || az > 7.5) continue;
      meshes.push({ positions, indices, matrix: m, color: asset?.path === target.path ? hex("#f0a020") : meshColor(asset), id: asset?.path === target.path ? 1 : 0 });
    }
  }
  scene.free();

  const c = new Canvas(W, H, [250, 249, 245]);
  const { triangles, project } = render(c, cam, meshes, { highlight: 1, fogStart: 7, fogEnd: 24 });
  // Callout on the box.
  const p = project([bx, by, target.aabb[5]]);
  if (p) {
    const [px, py] = p;
    const lx = Math.min(W - 520, px + 120), ly = Math.max(150, py - 190);
    c.stroke([[px, py - 6], [lx, ly + 60]], 3, P.ink);
    c.circle(px, py - 6, 7, P.ink);
    c.roundRect(lx, ly, 470, 128, 12, [255, 255, 255], { alpha: 0.95, stroke: P.ink, strokeWidth: 2 });
    c.text(lx + 20, ly + 14, `${id} · 50 kg`, "b34", P.ink);
    c.text(lx + 20, ly + 62, target.name.replace(/_physics$/, ""), "r20", P.ink);
    c.text(lx + 20, ly + 92, `on ${target.path.split("/").find((s: string) => /rack/.test(s))} · shelf at ${target.aabb[2].toFixed(2)} m`, "r16", P.muted);
  }
  c.roundRect(24, 22, 1060, 96, 12, [255, 255, 255], { alpha: 0.9 });
  c.text(44, 34, "The heaviest box in the warehouse", "b34", P.ink);
  c.text(44, 80, `Rendered from the composed OpenUSD stage in SugarBun: ${meshes.length} mesh instances, ${triangles.toLocaleString("en-US")} triangles`, "r20", P.muted);
  return { png: encodePNG(c.w, c.h, c.px), meshes: meshes.length, triangles };
}
