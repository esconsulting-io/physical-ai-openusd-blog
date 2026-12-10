// Send a forklift to pick up the heaviest box and bring it to the loading dock.
//
// Plans every forklift x heaviest-box x dock-bay trip on the floor grid,
// picks the cheapest safe one, and draws it together with everything that was
// discarded: the other trips, alternative routes for the winner, and the
// shortest route that ignores the safety margin.
//
//   make route         -> out/forklift-route.png, out/forklift-route-detail.png,
//                         out/forklift-route.json
//
// Arguments (all optional): { marginEmpty, marginLoaded } in metres.
import { loadIndex, centerOf } from "../lib/index.js";
import { planTrips } from "../lib/trip.js";
import { Canvas, hex, mix } from "../lib/raster.js";
import { encodePNG } from "../lib/png.js";
import { makeView, drawBaseMap, rectPx, aabbPx, scaleBar, northArrow, legend, PALETTE as P } from "../lib/map.js";
import { writeFile, writeJson, round } from "../lib/util.js";

type Pt = [number, number];

export default function (args: { marginEmpty?: number; marginLoaded?: number } = {}) {
  const index = loadIndex();
  const plan = planTrips(index, args);
  if (!plan.winner) return { error: "no safe trip found", trips: plan.trips.map((t: any) => t.status) };
  const win = plan.winner;

  // Short names used on the map and in the panel.
  const fName = new Map(plan.forklifts.map((f: any, i: number) => [f.path, `F${i + 1}`]));
  const bName = new Map(plan.boxes.map((b: any, i: number) => [b.path, `B${i + 1}`]));
  const rackOf = (path: string) => path.split("/").find((s) => /rackcomposition/.test(s)) ?? path.split("/").slice(-2, -1)[0];
  const model = (f: any) => f.name.replace(/_physics$/, "").replace(/^SM_Forklift_/, "").replace(/_01$/, "").replace(/_/g, " ");

  const images = [drawOverview(index, plan, fName, bName, model), drawDetail(index, plan, fName, bName)];
  writeFile("out/forklift-route.png", images[0]);
  writeFile("out/forklift-route-detail.png", images[1]);

  const pts = (ps: Pt[]) => ps.map(([x, y]) => [round(x), round(y)]);
  const legOut = (l: any, need: number) => ({ length: round(l.length), minClearance: round(l.minClearance), required: round(need), seconds: round(l.seconds, 1), waypoints: pts(l.points) });
  const box = plan.boxes.find((b: any) => b.path === win.box);
  const result = {
    question: "Pick up the heaviest box and bring it to the loading dock",
    chosen: {
      forklift: { id: fName.get(win.forklift), path: win.forklift, model: win.forkliftModel, width: win.forkliftWidth },
      box: { id: bName.get(win.box), path: win.box, mass: win.mass, rack: rackOf(win.box), liftHeight: round(box.aabb[2]), center: centerOf(box).map((v: number) => round(v)) },
      dock: { name: win.dock, path: win.dockPath },
      emptyLeg: legOut(win.legs.empty, win.reqEmpty),
      loadedLeg: legOut(win.legs.loaded, win.reqLoaded),
      length: round(win.length),
      seconds: round(win.seconds, 1),
    },
    candidates: {
      trips: plan.trips.length,
      safe: plan.ranked.length,
      blocked: plan.trips.filter((t: any) => t.status !== "ok").map((t: any) => ({ forklift: fName.get(t.forklift), box: bName.get(t.box), dock: t.dock, status: t.status })),
      ranked: plan.ranked.map((t: any) => ({ rank: t.rank, forklift: fName.get(t.forklift), box: bName.get(t.box), dock: t.dock, length: round(t.length), cost: round(t.cost) })),
    },
    alternatives: plan.alternatives.map((a: any) => ({ name: a.name, length: round(a.length), minClearance: round(a.minClearance), reason: a.reason })),
    tooTight: plan.tooTight && { length: round(plan.tooTight.length), saves: round(plan.tooTight.saves), reason: plan.tooTight.reason, pinch: pts([plan.tooTight.pinch.at])[0], leg: plan.tooTight.pinch.leg },
    ids: {
      forklifts: Object.fromEntries(plan.forklifts.map((f: any) => [fName.get(f.path), f.path])),
      boxes: Object.fromEntries(plan.boxes.map((b: any) => [bName.get(b.path), b.path])),
    },
    settings: plan.settings,
    images: ["out/forklift-route.png", "out/forklift-route-detail.png"],
  };
  writeJson("out/forklift-route.json", result);
  return {
    chosen: `${result.chosen.forklift.id} (${win.forkliftModel}) -> ${result.chosen.box.id} (${win.mass} kg, ${result.chosen.box.rack}) -> ${win.dock}: ${result.chosen.length} m, ~${result.chosen.seconds} s`,
    safeTrips: result.candidates.safe,
    blockedTrips: result.candidates.blocked.length,
    alternatives: result.alternatives,
    tooTight: result.tooTight?.reason ?? null,
    wrote: ["out/forklift-route.png", "out/forklift-route-detail.png", "out/forklift-route.json"],
  };
}

// ---------------------------------------------------------------- drawing --

const tripPoints = (t: any): Pt[] => [...t.legs.empty.points, ...t.legs.loaded.points.slice(1)];

function polyPx(view: any, pts: Pt[]): Pt[] {
  return pts.map(([x, y]) => view.px(x, y));
}

/** Point at fraction f of a polyline's length, and the direction there. */
function along(pts: Pt[], f: number): { p: Pt; angle: number } {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  let target = total * f;
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
    const L = Math.hypot(bx - ax, by - ay);
    if (target <= L || i === pts.length - 1) {
      const t = L ? Math.min(1, target / L) : 0;
      return { p: [ax + (bx - ax) * t, ay + (by - ay) * t], angle: Math.atan2(by - ay, bx - ax) };
    }
    target -= L;
  }
  return { p: pts[0], angle: 0 };
}

/** Arrowheads every `every` pixels along a pixel polyline. */
function arrows(c: Canvas, pts: Pt[], every: number, size: number, col: number[]) {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  for (let d = every * 0.6; d < total - every * 0.3; d += every) {
    const { p, angle } = along(pts, d / total);
    c.arrow(p[0], p[1], angle, size, col);
  }
}

/** The chosen route: white casing, coloured legs, arrows. */
function drawChosen(c: Canvas, view: any, win: any, width: number) {
  const a = polyPx(view, win.legs.empty.points);
  const b = polyPx(view, win.legs.loaded.points);
  c.stroke(a, width + 5, [255, 255, 255]);
  c.stroke(b, width + 5, [255, 255, 255]);
  c.stroke(a, width, P.teal);
  c.stroke(b, width, P.amber);
  arrows(c, a, 60, width * 2.6, mix(P.teal, [0, 0, 0], 0.35));
  arrows(c, b, 60, width * 2.6, mix(P.amber, [0, 0, 0], 0.35));
}

function forkliftShape(c: Canvas, view: any, f: any, fill: number[] | null, stroke: number[], { alpha = 1, at = null as any, heading = null as any } = {}) {
  const [cx, cy] = at ?? f.obb.center;
  const corners = rectPx(view, cx, cy, f.obb.length, f.obb.width, heading ?? f.obb.heading);
  if (fill) c.fillPoly(corners, fill, alpha);
  c.stroke([...corners, corners[0]], 2.5, stroke, { alpha });
}

/** Faint wash over the cells a search expanded. */
function wash(c: Canvas, view: any, grid: any, mask: Uint8Array, col: number[], alpha: number) {
  const { w, h, res, x0, y0 } = grid;
  const px0 = Math.max(0, Math.floor(view.ox)), py0 = Math.max(0, Math.floor(view.oy));
  const px1 = Math.min(c.w, Math.ceil(view.ox + view.width)), py1 = Math.min(c.h, Math.ceil(view.oy + view.height));
  for (let py = py0; py < py1; py++) for (let px = px0; px < px1; px++) {
    const [x, y] = view.world(px + 0.5, py + 0.5);
    const cx = Math.floor((x - x0) / res), cy = Math.floor((y - y0) / res);
    if (cx < 0 || cy < 0 || cx >= w || cy >= h) continue;
    if (mask[cy * w + cx]) c.blend(px, py, col, alpha);
  }
}

/** Diagonal hatch where the floor is free but too close to something for the truck. */
function noGo(c: Canvas, view: any, grid: any, occ: Uint8Array, clr: Float32Array, req: number, interior: number[]) {
  const { w, h, res, x0, y0 } = grid;
  const px0 = Math.max(0, Math.floor(view.ox)), py0 = Math.max(0, Math.floor(view.oy));
  const px1 = Math.min(c.w, Math.ceil(view.ox + view.width)), py1 = Math.min(c.h, Math.ceil(view.oy + view.height));
  for (let py = py0; py < py1; py++) for (let px = px0; px < px1; px++) {
    if ((px + py) % 7 > 1) continue;
    const [x, y] = view.world(px + 0.5, py + 0.5);
    if (x < interior[0] || x > interior[2] || y < interior[1] || y > interior[3]) continue;
    const cx = Math.floor((x - x0) / res), cy = Math.floor((y - y0) / res);
    if (cx < 0 || cy < 0 || cx >= w || cy >= h) continue;
    const i = cy * w + cx;
    if (!occ[i] && clr[i] < req) c.blend(px, py, P.red, 0.32);
  }
}

function cross(c: Canvas, x: number, y: number, r: number, col: number[], width = 4) {
  c.circle(x, y, r + 5, [255, 255, 255], 0.9);
  c.stroke([[x - r, y - r], [x + r, y + r]], width, col);
  c.stroke([[x - r, y + r], [x + r, y - r]], width, col);
}

function drawOverview(index: any, plan: any, fName: Map<string, string>, bName: Map<string, string>, model: (f: any) => string): Uint8Array {
  const grid = index.grid;
  const win = plan.winner;
  const W = 2400, H = 1530;
  const c = new Canvas(W, H, hex("#faf9f5"));
  const view = makeView({ x0: -62, y0: -102, x1: 16, y1: -38 }, 21, 40, 130);

  // Title.
  c.text(40, 30, "Forklift route: heaviest box → loading dock", "b48", P.ink);
  c.text(40, 90, `NVIDIA SimReady Warehouse 01 · ${plan.trips.length} candidate trips (${plan.forklifts.length} forklifts × ${plan.boxes.length} tied 50 kg boxes × ${plan.docks.length} dock bays) · planned in SugarBun from the OpenUSD stage`, "r20", P.muted);

  // Map: faded base, search footprint, no-go margin, discarded, chosen.
  drawBaseMap(c, grid, view, { fade: 0.38 });
  const occ = new Uint8Array(grid.w * grid.h);
  // Recompute the occupancy the winner planned against, for the no-go hatch.
  for (let i = 0; i < occ.length; i++) occ[i] = plan.clearance[i] === 0 ? 1 : 0;
  noGo(c, view, grid, occ, plan.clearance, win.reqLoaded, plan.interior);
  wash(c, view, grid, plan.footprint.empty, P.teal, 0.16);
  wash(c, view, grid, plan.footprint.loaded, P.amber, 0.16);

  // All other safe trips: a faint web.
  const others = plan.ranked.slice(1);
  for (const t of others) c.stroke(polyPx(view, tripPoints(t)), 2, P.grey, { alpha: 0.22 });
  // The runners-up, a little stronger, with rank badges.
  const runners = others.slice(0, 6);
  for (const t of runners) c.stroke(polyPx(view, tripPoints(t)), 3, mix(P.grey, P.ink, 0.25), { alpha: 0.55 });
  // Alternatives for the winning trip.
  for (const a of plan.alternatives) {
    const pp = polyPx(view, [...a.legs.empty.points, ...a.legs.loaded.points.slice(1)]);
    c.stroke(pp, 4, P.blue, { alpha: 0.85, dash: [14, 9] });
  }
  // The too-tight shortcut.
  if (plan.tooTight) {
    const pp = polyPx(view, [...plan.tooTight.legs.empty.points, ...plan.tooTight.legs.loaded.points.slice(1)]);
    c.stroke(pp, 4, P.red, { alpha: 0.9, dash: [10, 8] });
  }

  // Docks.
  for (const d of plan.docks) {
    const r = aabbPx(view, d.aabb);
    const chosen = d.name === win.dock;
    c.roundRect(r.x, r.y, r.w, r.h, 4, chosen ? mix(P.amber, [255, 255, 255], 0.75) : null, { stroke: chosen ? mix(P.amber, P.ink, 0.3) : P.grey, strokeWidth: chosen ? 3 : 2 });
  }
  // Forklifts: others hollow, chosen filled.
  for (const f of plan.forklifts) {
    const chosen = f.path === win.forklift;
    forkliftShape(c, view, f, chosen ? P.forklift : [255, 255, 255], chosen ? P.ink : P.forklift, { alpha: chosen ? 1 : 0.9 });
  }
  // Boxes: others hollow, chosen filled with a ring.
  for (const b of plan.boxes) {
    const r = aabbPx(view, b.aabb);
    const chosen = b.path === win.box;
    c.roundRect(r.x, r.y, r.w, r.h, 2, chosen ? P.amber : [255, 255, 255], { stroke: P.ink, strokeWidth: chosen ? 2.5 : 2 });
    if (chosen) c.ring(r.x + r.w / 2, r.y + r.h / 2, Math.max(r.w, r.h) * 0.9 + 6, 3, P.ink);
  }

  drawChosen(c, view, win, 7);

  // Too-tight pinch marker.
  if (plan.tooTight) {
    const [x, y] = view.px(...(plan.tooTight.pinch.at as Pt));
    cross(c, x, y, 9, P.red, 4);
  }

  // Labels: forklifts, boxes, docks.
  for (const f of plan.forklifts) {
    const [x, y] = view.px(f.obb.center[0], f.obb.center[1]);
    const chosen = f.path === win.forklift;
    c.label(chosen ? x - 30 : x + 18, y - 34, chosen ? `${fName.get(f.path)} START` : fName.get(f.path)!, "s20", chosen ? [255, 255, 255] : P.ink, chosen ? P.ink : [255, 255, 255], { border: chosen ? null : P.forklift, align: chosen ? "right" : "left" });
  }
  for (const b of plan.boxes) {
    const [x, y] = view.px(centerOf(b)[0], centerOf(b)[1]);
    const chosen = b.path === win.box;
    c.label(x - 18, y + 22, `${bName.get(b.path)} · 50 kg${chosen ? " PICK" : ""}`, "s20", chosen ? P.ink : P.ink, chosen ? P.amber : [255, 255, 255], { align: "right", border: P.ink });
  }
  for (const d of plan.docks) {
    const r = aabbPx(view, d.aabb);
    const chosen = d.name === win.dock;
    c.text(r.x + r.w / 2 + 18, r.y + r.h / 2 - 12, chosen ? `${d.name.toUpperCase()} ✓` : d.name.toUpperCase(), "s20", chosen ? P.ink : P.muted, { align: "center" });
  }
  // Runner-up rank badges partway along their empty leg, so they sit apart.
  for (const t of runners) {
    const { p } = along(t.legs.empty.points, 0.45);
    const [x, y] = view.px(p[0], p[1]);
    c.circle(x, y, 15, P.ink);
    c.text(x, y - 11, `#${t.rank}`, "s20", [255, 255, 255], { align: "center" });
  }
  if (plan.tooTight) {
    const [x, y] = view.px(...(plan.tooTight.pinch.at as Pt));
    c.label(x - 24, y + 24, `× no margin: ${plan.tooTight.reason}`, "r16", [255, 255, 255], P.red, { align: "right" });
  }

  // Map furniture.
  scaleBar(c, view, 70, 130 + view.height - 60, 10);
  northArrow(c, 40 + view.width - 40, 130 + 40);
  c.roundRect(40, 130, view.width, view.height, 0, null, { stroke: P.panelLine, strokeWidth: 1.5 });

  const panelX = 40 + view.width + 36, panelW = W - panelX - 40;
  const legendEnd = drawPanel(c, plan, fName, bName, model, panelX, 130, panelW, view.height);
  // Zoomed inset of the chosen trip in the space left under the legend.
  const insetY = legendEnd + 20, insetH = 130 + view.height - insetY - 22;
  if (insetH > 150) inset(c, grid, plan, view, panelX + 26, insetY, panelW - 52, insetH);

  c.text(40, H - 34, "Data: NVIDIA PhysicalAI-SimReady-Warehouse-01 (CC-BY-4.0) · OpenUSD parsing: Hugging Face usd-web-viewer (WASM, MIT) · Masses: dataset CSV catalog · Rendered with lib/raster.js", "r16", P.muted);
  return encodePNG(c.w, c.h, c.px);
}

/** A zoomed view of the chosen trip, framed on the main map too. */
function inset(c: Canvas, grid: any, plan: any, main: any, x: number, y: number, w: number, h: number) {
  const win = plan.winner;
  const pts = tripPoints(win);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [px, py] of pts) { x0 = Math.min(x0, px); y0 = Math.min(y0, py); x1 = Math.max(x1, px); y1 = Math.max(y1, py); }
  const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const scale = Math.min(w / (x1 - x0 + 8), h / (y1 - y0 + 6));
  const hw = w / scale / 2, hh = h / scale / 2;
  const region = { x0: cx - hw, y0: cy - hh, x1: cx + hw, y1: cy + hh };
  const v = makeView(region, scale, x, y);
  drawBaseMap(c, grid, v, { fade: 0.2, gridLines: false });
  const occ = new Uint8Array(grid.w * grid.h);
  for (let i = 0; i < occ.length; i++) occ[i] = plan.clearance[i] === 0 ? 1 : 0;
  noGo(c, v, grid, occ, plan.clearance, win.reqLoaded, plan.interior);
  if (plan.tooTight) c.stroke(polyPx(v, [...plan.tooTight.legs.empty.points, ...plan.tooTight.legs.loaded.points.slice(1)]), 3, P.red, { dash: [9, 6], alpha: 0.9 });
  for (const a of plan.alternatives) c.stroke(polyPx(v, [...a.legs.empty.points, ...a.legs.loaded.points.slice(1)]), 3, P.blue, { dash: [12, 7], alpha: 0.85 });
  drawChosen(c, v, win, 6);
  const f = plan.forklifts.find((q: any) => q.path === win.forklift);
  forkliftShape(c, v, f, P.forklift, P.ink);
  const box = plan.boxes.find((q: any) => q.path === win.box);
  const r = aabbPx(v, box.aabb);
  c.roundRect(r.x, r.y, r.w, r.h, 2, P.amber, { stroke: P.ink, strokeWidth: 2 });
  c.roundRect(x, y, w, h, 0, null, { stroke: P.ink, strokeWidth: 2 });
  c.label(x + 8, y + 8, "Zoom: chosen trip", "s20", [255, 255, 255], P.ink);
  // Frame on the main map.
  const [ax, ay] = main.px(region.x0, region.y1), [bx, by] = main.px(region.x1, region.y0);
  c.roundRect(ax, ay, bx - ax, by - ay, 0, null, { stroke: P.ink, strokeWidth: 2 });
}

function drawPanel(c: Canvas, plan: any, fName: Map<string, string>, bName: Map<string, string>, model: (f: any) => string, x: number, y: number, w: number, h: number): number {
  const win = plan.winner;
  const f = plan.forklifts.find((q: any) => q.path === win.forklift);
  const box = plan.boxes.find((q: any) => q.path === win.box);
  c.roundRect(x, y, w, h, 14, P.panel, { stroke: P.panelLine, strokeWidth: 1.5 });
  let cy = y + 22;
  const px = x + 26;
  const line = (label: string, value: string, font = "r20", col = P.ink) => {
    c.text(px, cy, label, "r20", P.muted);
    c.text(px + 150, cy, value, font, col);
    cy += 32;
  };
  c.text(px, cy, "Chosen trip", "s26", P.ink);
  cy += 46;
  line("Forklift", `${fName.get(f.path)} · ${model(f)} · ${f.obb.width.toFixed(2)} m wide`);
  line("Box", `${bName.get(box.path)} · ${box.mass} kg · lift ${box.aabb[2].toFixed(2)} m`);
  line("", `${box.zone.replace(/_/g, " ")}`, "r16", P.muted);
  line("Dock", `${win.dock} (${win.dockPath.split("/").pop()})`);
  cy += 6;
  // Leg bars.
  const leg = (name: string, l: any, need: number, col: number[]) => {
    c.roundRect(px, cy + 4, 18, 18, 4, col);
    c.text(px + 30, cy, `${name}`, "s20", P.ink);
    c.text(px + 150, cy, `${l.length.toFixed(1)} m · clearance ≥ ${l.minClearance.toFixed(2)} m (needs ${need.toFixed(2)})`, "r20", P.ink);
    cy += 32;
  };
  leg("Empty", win.legs.empty, win.reqEmpty, P.teal);
  leg("Loaded", win.legs.loaded, win.reqLoaded, P.amber);
  c.text(px, cy + 4, `${win.length.toFixed(1)} m`, "b34", P.ink);
  c.text(px + c.measure(`${win.length.toFixed(1)} m`, "b34") + 14, cy + 16, `total · about ${Math.round(win.seconds)} s of driving`, "r20", P.muted);
  cy += 64;

  // Discarded table.
  c.stroke([[px, cy], [x + w - 26, cy]], 1.5, P.panelLine);
  cy += 16;
  c.text(px, cy, "Discarded", "s26", P.ink);
  cy += 44;
  const cols = [px, px + 48, px + 196, px + 262, px + 350];
  c.text(cols[0], cy, "#", "s20", P.muted);
  c.text(cols[1], cy, "Forklift → box", "s20", P.muted);
  c.text(cols[2], cy, "Dock", "s20", P.muted);
  c.text(cols[3], cy, "Length", "s20", P.muted);
  c.text(cols[4], cy, "Why not", "s20", P.muted);
  cy += 32;
  const row = (rank: string, who: string, dock: string, len: string, why: string, col = P.ink) => {
    c.text(cols[0], cy, rank, "r20", col);
    c.text(cols[1], cy, who, "r20", col);
    c.text(cols[2], cy, dock, "r20", col);
    c.text(cols[3], cy, len, "r20", col);
    c.text(cols[4], cy, why, "r20", col);
    cy += 30;
  };
  for (const t of plan.ranked.slice(1, 9)) {
    const d = t.length - win.length;
    const why = d > 0.05 ? `+${d.toFixed(1)} m longer` : "closer to obstacles";
    row(`#${t.rank}`, `${fName.get(t.forklift)} → ${bName.get(t.box)}`, t.dock.replace("Dock ", "D"), `${t.length.toFixed(1)} m`, why);
  }
  const rest = plan.ranked.length - 9;
  if (rest > 0) row("", `+ ${rest} more safe trips`, "", "", "longer still", P.muted);
  const blocked = plan.trips.filter((t: any) => t.status !== "ok");
  if (blocked.length) {
    const who = [...new Set(blocked.map((t: any) => fName.get(t.forklift)))].join(", ");
    row("×", `${who}: ${blocked.length} trips`, "", "", blocked[0].status.replace(/ \(.*\)/, "") + ": boxed in", P.red);
  }
  for (const a of plan.alternatives) row("", a.name, win.dock.replace("Dock ", "D"), `${a.length.toFixed(1)} m`, a.reason, P.blue);
  if (plan.tooTight) row("×", "no margin", win.dock.replace("Dock ", "D"), `${plan.tooTight.length.toFixed(1)} m`, plan.tooTight.reason.replace(" needed", ""), P.red);

  // Legend.
  cy += 18;
  c.stroke([[px, cy], [x + w - 26, cy]], 1.5, P.panelLine);
  cy += 18;
  const sw = (col: number[], opts: any = {}) => (cc: Canvas, lx: number, ly: number) => cc.stroke([[lx, ly], [lx + 28, ly]], opts.w ?? 5, col, opts);
  legend(c, px, cy, [
    { draw: sw(P.teal, { w: 7 }), text: "Chosen route, empty leg (forklift → box)" },
    { draw: sw(P.amber, { w: 7 }), text: "Chosen route, loaded leg (box → dock)" },
    { draw: sw(mix(P.grey, P.ink, 0.25), { w: 3, alpha: 0.6 }), text: "Other safe trips (runners-up numbered)" },
    { draw: sw(P.blue, { w: 4, dash: [9, 6] }), text: "Alternative route for the same trip" },
    { draw: sw(P.red, { w: 4, dash: [7, 5] }), text: "Shortest route with no safety margin (rejected)" },
    { draw: (cc: Canvas, lx: number, ly: number) => { for (let i = 0; i < 28; i += 6) cc.stroke([[lx + i, ly + 8], [lx + i + 8, ly - 8]], 2, P.red, { alpha: 0.5 }); }, text: "Too close to obstacles for the loaded truck" },
    { draw: (cc: Canvas, lx: number, ly: number) => { cc.fillRect(lx, ly - 9, 28, 18, P.teal, 0.25); cc.fillRect(lx + 14, ly - 9, 14, 18, P.amber, 0.25); }, text: "Floor the A* search explored" },
  ], { font: "r20", rowH: 32 });
  return cy + 7 * 32;
}

function drawDetail(index: any, plan: any, fName: Map<string, string>, bName: Map<string, string>): Uint8Array {
  const grid = index.grid;
  const win = plan.winner;
  const pts = tripPoints(win);
  const f = plan.forklifts.find((q: any) => q.path === win.forklift);
  const box = plan.boxes.find((q: any) => q.path === win.box);
  const bi = plan.boxes.indexOf(box);
  const di = plan.docks.findIndex((d: any) => d.name === win.dock);
  const pick = plan.picks[bi], drop = plan.drops[di];
  const dock = plan.docks[di];
  // Frame the whole chosen trip plus a margin.
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of [...pts, [box.aabb[0], box.aabb[1]], [box.aabb[3], box.aabb[4]], [dock.aabb[0] + 4, (dock.aabb[1] + dock.aabb[4]) / 2]] as Pt[]) {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  const m = 3.5;
  x0 -= m; y0 -= m; x1 += m; y1 += m;
  const W = 1600, H = 1100, top = 110;
  const scale = Math.min((W - 80) / (x1 - x0), (H - top - 40) / (y1 - y0));
  const cxm = (x0 + x1) / 2, cym = (y0 + y1) / 2;
  const hw = (W - 80) / scale / 2, hh = (H - top - 40) / scale / 2;
  const c = new Canvas(W, H, hex("#faf9f5"));
  const view = makeView({ x0: cxm - hw, y0: cym - hh, x1: cxm + hw, y1: cym + hh }, scale, 40, top);
  c.text(40, 26, `Close-up: ${fName.get(win.forklift)} picks ${bName.get(win.box)} (50 kg, ${box.aabb[2].toFixed(2)} m up) and drops it at ${win.dock}`, "b34", P.ink);
  c.text(40, 74, `Hatched floor is closer than ${win.reqLoaded.toFixed(2)} m to an obstacle: off-limits for the loaded truck's centre line. Grid lines every 10 m.`, "r20", P.muted);
  drawBaseMap(c, grid, view, { fade: 0.15 });
  const occ = new Uint8Array(grid.w * grid.h);
  for (let i = 0; i < occ.length; i++) occ[i] = plan.clearance[i] === 0 ? 1 : 0;
  noGo(c, view, grid, occ, plan.clearance, win.reqLoaded, plan.interior);
  if (plan.tooTight) c.stroke(polyPx(view, [...plan.tooTight.legs.empty.points, ...plan.tooTight.legs.loaded.points.slice(1)]), 5, P.red, { dash: [14, 10], alpha: 0.9 });
  for (const a of plan.alternatives) c.stroke(polyPx(view, [...a.legs.empty.points, ...a.legs.loaded.points.slice(1)]), 5, P.blue, { dash: [18, 10], alpha: 0.85 });
  drawChosen(c, view, win, 12);
  // Ghost trucks at the pick and drop poses; the real one at the start.
  forkliftShape(c, view, f, P.forklift, P.ink, { alpha: 0.35, at: [pick.x, pick.y], heading: pick.heading });
  forkliftShape(c, view, f, P.forklift, P.ink, { alpha: 0.35, at: [drop.x, drop.y], heading: drop.heading });
  forkliftShape(c, view, f, P.forklift, P.ink);
  const r = aabbPx(view, box.aabb);
  c.roundRect(r.x, r.y, r.w, r.h, 3, P.amber, { stroke: P.ink, strokeWidth: 3 });
  // Reach from pick pose into the rack.
  const [bx, by] = centerOf(box);
  c.stroke([view.px(pick.x, pick.y), view.px(bx, by)], 3, P.ink, { dash: [8, 6] });
  // Waypoints.
  const wps = pts.slice(1, -1);
  wps.forEach((p, i) => {
    const [x, y] = view.px(p[0], p[1]);
    c.circle(x, y, 15, [255, 255, 255]);
    c.ring(x, y, 15, 2.5, P.ink);
    c.text(x, y - 11, String(i + 1), "s20", P.ink, { align: "center" });
  });
  const lab = (p: Pt, text: string, fg: number[], bg: number[], dx = 24, dy = -20) => {
    const [x, y] = view.px(p[0], p[1]);
    c.label(x + dx, y + dy, text, "s20", fg, bg, { border: P.ink });
  };
  lab(f.obb.center as Pt, `START ${fName.get(f.path)}`, [255, 255, 255], P.ink);
  lab([pick.x, pick.y] as Pt, `PICK: forks up ${box.aabb[2].toFixed(2)} m`, P.ink, P.amber, 30, 10);
  lab([drop.x, drop.y] as Pt, `DROP at ${win.dock}`, P.ink, mix(P.amber, [255, 255, 255], 0.5), -40, 30);
  if (plan.tooTight) {
    const [x, y] = view.px(...(plan.tooTight.pinch.at as Pt));
    cross(c, x, y, 12, P.red, 5);
    c.label(x + 22, y + 14, `× ${plan.tooTight.reason}`, "s20", [255, 255, 255], P.red);
  }
  scaleBar(c, view, 60, H - 70, 2);
  c.roundRect(40, top, view.width, view.height, 0, null, { stroke: P.panelLine, strokeWidth: 1.5 });
  return encodePNG(c.w, c.h, c.px);
}
