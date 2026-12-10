// Plan "pick up the heaviest box and bring it to the loading dock".
//
// Every combination of forklift x heaviest box x dock bay is planned as two
// legs: empty (forklift -> pick pose in front of the box) and loaded (pick
// pose -> drop pose at the dock). The cheapest safe trip wins; the rest, plus
// a few alternative routes for the winner and the shortest route that ignores
// the safety margin, are kept so the image can show what was discarded.
import { World, search, trace, smooth, pathLength, minClearance, avoidPenalty } from "./planner.js";
import { centerOf } from "./index.js";

export const DEFAULTS = {
  marginEmpty: 0.3, // metres of air either side of an empty truck
  marginLoaded: 0.5, // more when carrying a box that overhangs the forks
  speedEmpty: 2.0, // m/s, for the time estimate
  speedLoaded: 1.5,
  alternatives: 3,
};

const short = (path) => path.split("/").filter(Boolean).slice(-1)[0];

/** Heaviest placed boxes (all of them if several tie). */
export function heaviestBoxes(index) {
  const boxes = index.assets.filter((a) => a.box && a.mass != null);
  const top = Math.max(...boxes.map((b) => b.mass));
  return boxes.filter((b) => b.mass === top).sort((a, b) => (a.path < b.path ? -1 : 1));
}

/**
 * Where a truck stands to pick a box: march out from the box centre along the
 * four axis directions until the truck (clearance `req`) fits; the shortest
 * march is the rack face the box is on.
 */
function pickPose(world, box, req) {
  const [cx, cy] = centerOf(box);
  let best = null;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (let t = 0; t <= 8; t += world.res / 2) {
      const x = cx + dx * t, y = cy + dy * t;
      if (world.clearanceAt(x, y) >= req) {
        if (!best || t < best.t) best = { t, x, y, dir: [dx, dy] };
        break;
      }
    }
  }
  if (!best) return null;
  // Truck faces the box: heading opposite to the march direction.
  return { x: best.x, y: best.y, heading: Math.atan2(-best.dir[1], -best.dir[0]), standoff: best.t, dir: best.dir };
}

/** Where a truck stops to hand over at a dock bay: just inside the door, centred on the bay. */
function dropPose(world, dock, req) {
  const [ax, ay, , bx, by] = dock.aabb;
  const yc = (ay + by) / 2;
  for (let t = 1.0; t <= 12; t += world.res / 2) {
    for (const off of [0, 0.5, -0.5, 1, -1]) {
      const x = ax - t, y = yc + off;
      if (world.clearanceAt(x, y) >= req) return { x, y, heading: 0, door: [ax, yc] };
    }
  }
  return null;
}

/** Cells passable whatever their clearance: around a parked truck's own spot. */
function allowRect(world, cx, cy, length, width, heading) {
  const allow = new Uint8Array(world.w * world.h);
  const cu = Math.cos(heading), su = Math.sin(heading), r = Math.hypot(length, width) / 2 + 0.5;
  for (let y = cy - r; y <= cy + r; y += world.res / 2) for (let x = cx - r; x <= cx + r; x += world.res / 2) {
    const dx = x - cx, dy = y - cy;
    if (Math.abs(dx * cu + dy * su) <= length / 2 + 0.3 && Math.abs(-dx * su + dy * cu) <= width / 2 + 0.3) {
      const c = world.cell(x, y);
      if (c >= 0) allow[c] = 1;
    }
  }
  return allow;
}

function legInfo(world, cells, req, allow, speed) {
  const pts = smooth(world, cells, req, allow);
  const length = pathLength(pts);
  const mc = minClearance(world, pts, allow);
  return { points: pts, length, minClearance: mc.clearance, pinch: mc.at, seconds: length / speed };
}

/**
 * The building interior: the bounding box of the walls, the only geometry
 * that reaches the 7 m height cap of the raster. Outside it is open ground in the grid, and must not count as
 * floor a forklift may use. Returns an occupancy grid with the outside filled.
 */
export function insideOnly(grid, docks = []) {
  const { w, h, height, res, x0, y0 } = grid;
  let ax = w, ay = h, bx = -1, by = -1;
  for (let c = 0; c < w * h; c++) {
    if (height[c] >= 68) {
      const x = c % w, y = Math.floor(c / w);
      if (x < ax) ax = x; if (y < ay) ay = y; if (x > bx) bx = x; if (y > by) by = y;
    }
  }
  const occ = new Uint8Array(grid.occ);
  // Trailer floors at the dock bays count as inside: a truck can drive in.
  const inDock = (x, y) => docks.some((d) => {
    const px = x0 + (x + 0.5) * res, py = y0 + (y + 0.5) * res;
    return px >= d.aabb[0] - 0.5 && px <= d.aabb[3] && py >= d.aabb[1] && py <= d.aabb[4];
  });
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if ((x < ax || x > bx || y < ay || y > by) && !inDock(x, y)) occ[y * w + x] = 1;
  }
  return { occ, interior: [x0 + ax * res, y0 + ay * res, x0 + (bx + 1) * res, y0 + (by + 1) * res] };
}

/** Fraction of route a's points within `tol` metres of route b. */
function overlap(a, b, tol = 1.0) {
  const sample = (pts) => {
    const out = [];
    for (let i = 0; i + 1 < pts.length; i++) {
      const [ax, ay] = pts[i], [bx, by] = pts[i + 1];
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 0.5));
      for (let k = 0; k < n; k++) out.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
    }
    out.push(pts[pts.length - 1]);
    return out;
  };
  const sa = sample(a), sb = sample(b);
  let near = 0;
  for (const p of sa) if (sb.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= tol)) near++;
  return near / sa.length;
}

/** Plan every trip; returns the winner, the ranked list and the discarded routes. */
export function planTrips(index, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const { occ: occInside, interior } = insideOnly(index.grid, index.docks);
  const grid = { ...index.grid, occ: occInside };
  const base = new World(grid);
  const forklifts = index.assets.filter((a) => a.kind === "forklift" && a.obb);
  const boxes = heaviestBoxes(index);
  const docks = index.docks.map((d, i) => ({ ...d, name: `Dock ${i + 1}` }));
  const boxWidth = Math.max(...boxes.map((b) => Math.max(b.aabb[3] - b.aabb[0], b.aabb[4] - b.aabb[1])));
  const widest = Math.max(...forklifts.map((f) => f.obb.width));
  // One pick pose and one drop pose per box/dock, sized for the widest loaded truck.
  const poseReq = Math.max(widest, boxWidth) / 2 + o.marginLoaded;
  const picks = boxes.map((b) => pickPose(base, b, poseReq));
  const drops = docks.map((d) => dropPose(base, d, poseReq));

  const trips = [];
  for (const f of forklifts) {
    const { center: [fx, fy], length, width, heading } = f.obb;
    const reqE = width / 2 + o.marginEmpty;
    const reqL = Math.max(width, boxWidth) / 2 + o.marginLoaded;
    // This truck's world: everything is an obstacle except itself.
    const world = new World(grid);
    world.setRect(fx, fy, length + 0.2, width + 0.2, heading, 0);
    const allowStart = allowRect(world, fx, fy, length, width, heading);
    const start = world.cell(fx, fy);
    const legA = search(world, [start], { req: reqE, allow: allowStart });
    const legB = drops.map((d) => (d ? search(world, [world.cell(d.x, d.y)], { req: reqL }) : null));
    for (const [bi, box] of boxes.entries()) {
      const pick = picks[bi];
      for (const [di, dock] of docks.entries()) {
        const trip = {
          forklift: f.path, forkliftModel: f.name.replace(/_physics$/, ""), forkliftWidth: width,
          box: box.path, boxZone: box.zone, mass: box.mass,
          dock: dock.name, dockPath: dock.path,
          reqEmpty: reqE, reqLoaded: reqL,
        };
        const pc = pick ? world.cell(pick.x, pick.y) : -1;
        const costA = pc >= 0 ? legA.dist[pc] : Infinity;
        const costB = pc >= 0 && legB[di] ? legB[di].dist[pc] : Infinity;
        trip.cost = costA + costB;
        trip.status = !pick ? "no pick pose" : !drops[di] ? "no drop pose" : !Number.isFinite(costA) ? "blocked (empty leg)" : !Number.isFinite(costB) ? "blocked (loaded leg)" : "ok";
        if (trip.status === "ok") {
          trip.legs = {
            empty: legInfo(world, trace(legA.parent, pc), reqE, allowStart, o.speedEmpty),
            loaded: legInfo(world, trace(legB[di].parent, pc).reverse(), reqL, null, o.speedLoaded),
          };
          trip.length = trip.legs.empty.length + trip.legs.loaded.length;
          trip.seconds = trip.legs.empty.seconds + trip.legs.loaded.seconds;
        }
        trips.push(trip);
      }
    }
  }
  const ok = trips.filter((t) => t.status === "ok").sort((a, b) => a.cost - b.cost || (a.box < b.box ? -1 : 1));
  if (!ok.length) return { trips, winner: null, ranked: [], alternatives: [], interior, boxes, docks, picks, drops };
  const winner = ok[0];
  ok.forEach((t, i) => (t.rank = i + 1));

  // Re-plan the winner with A* to get the search footprint, then look for
  // genuinely different routes for the same trip, and for the shortest one
  // that ignores the safety margin.
  const f = forklifts.find((x) => x.path === winner.forklift);
  const { center: [fx, fy], length, width, heading } = f.obb;
  const world = new World(grid);
  world.setRect(fx, fy, length + 0.2, width + 0.2, heading, 0);
  const allowStart = allowRect(world, fx, fy, length, width, heading);
  const bi = boxes.findIndex((b) => b.path === winner.box);
  const di = docks.findIndex((d) => d.name === winner.dock);
  const sCell = world.cell(fx, fy), pCell = world.cell(picks[bi].x, picks[bi].y), dCell = world.cell(drops[di].x, drops[di].y);
  const aStarA = search(world, [sCell], { goal: pCell, req: winner.reqEmpty, allow: allowStart });
  const aStarB = search(world, [pCell], { goal: dCell, req: winner.reqLoaded });
  const footprint = { empty: aStarA.visited, loaded: aStarB.visited };

  const alternatives = [];
  const avoid = [winner.legs.empty.points, winner.legs.loaded.points];
  const whole = (legs) => [...legs.empty.points, ...legs.loaded.points];
  const seen = [whole(winner.legs)];
  for (let k = 0, tries = 0; alternatives.length < o.alternatives && tries < o.alternatives * 3; tries++) {
    const pen = avoidPenalty(world, avoid, 1.5, 4 + 4 * tries);
    const a = search(world, [sCell], { goal: pCell, req: winner.reqEmpty, allow: allowStart, penalty: pen });
    const b = search(world, [pCell], { goal: dCell, req: winner.reqLoaded, penalty: pen });
    if (!Number.isFinite(a.cost) || !Number.isFinite(b.cost)) break;
    const legs = {
      empty: legInfo(world, trace(a.parent, pCell), winner.reqEmpty, allowStart, o.speedEmpty),
      loaded: legInfo(world, trace(b.parent, dCell), winner.reqLoaded, null, o.speedLoaded),
    };
    avoid.push(legs.empty.points, legs.loaded.points);
    // Keep only routes that differ from everything already shown.
    if (seen.some((r) => overlap(whole(legs), r) > 0.8)) continue;
    seen.push(whole(legs));
    const total = legs.empty.length + legs.loaded.length;
    const minClr = Math.min(legs.empty.minClearance, legs.loaded.minClearance);
    const name = `alt ${String.fromCharCode(66 + k++)}`;
    const reason = total > winner.length + 0.5
      ? `+${(total - winner.length).toFixed(1)} m longer`
      : `tighter: min clearance ${minClr.toFixed(2)} m`;
    alternatives.push({ name, legs, length: total, seconds: legs.empty.seconds + legs.loaded.seconds, minClearance: minClr, reason });
  }

  // The route you'd get with no safety margin at all.
  let tooTight = null;
  {
    const a = search(world, [sCell], { goal: pCell, req: 0.15, allow: allowStart, closeness: 0 });
    const b = search(world, [pCell], { goal: dCell, req: 0.15, closeness: 0 });
    if (Number.isFinite(a.cost) && Number.isFinite(b.cost)) {
      const e = legInfo(world, trace(a.parent, pCell), 0.15, allowStart, o.speedEmpty);
      const l = legInfo(world, trace(b.parent, dCell), 0.15, null, o.speedLoaded);
      // The worst shortfall against what each leg needs.
      const shortE = winner.reqEmpty - e.minClearance, shortL = winner.reqLoaded - l.minClearance;
      const worst = shortL > shortE ? { leg: "loaded", need: winner.reqLoaded, have: l.minClearance, at: l.pinch } : { leg: "empty", need: winner.reqEmpty, have: e.minClearance, at: e.pinch };
      const total = e.length + l.length;
      if (worst.have < worst.need && total < winner.length - 0.3) {
        tooTight = { legs: { empty: e, loaded: l }, length: total, saves: winner.length - total, pinch: worst, reason: `${worst.have.toFixed(2)} m clearance < ${worst.need.toFixed(2)} m needed` };
      }
    }
  }

  return {
    settings: o,
    interior,
    boxes, docks, picks, drops, forklifts,
    winner, ranked: ok, trips,
    alternatives, tooTight, footprint,
    clearance: world.clr,
    names: { short },
  };
}
