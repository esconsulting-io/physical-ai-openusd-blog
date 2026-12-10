// Example agent tool. Copy to out/scratch/count-kinds.ts and run:
//   $SUGARBUN run out/scratch/count-kinds.ts --allow-read=out/cache --allow-write=out \
//     --max-body-mb=64 --memory-mb=4096 --args '{"kind":"pallet"}'
// Counts placed assets of one kind by zone and draws them on the floor map.
import { loadIndex, centerOf } from "../../lib/index.js";
import { Canvas, hex } from "../../lib/raster.js";
import { makeView, drawBaseMap, aabbPx } from "../../lib/map.js";
import { encodePNG } from "../../lib/png.js";
import { writeFile } from "../../lib/util.js";

export default function (args: { kind?: string } = {}) {
  const index = loadIndex();
  const kind = args.kind ?? "forklift";
  const hits = index.assets.filter((a: any) => a.kind === kind);
  const byZone: Record<string, number> = {};
  for (const a of hits) byZone[a.zone] = (byZone[a.zone] ?? 0) + 1;

  const g = index.grid;
  const view = makeView({ x0: g.x0, y0: g.y0, x1: g.x0 + g.w * g.res, y1: g.y0 + g.h * g.res }, 16, 20, 20);
  const canvas = new Canvas(Math.ceil(view.width) + 40, Math.ceil(view.height) + 40);
  drawBaseMap(canvas, g, view);
  for (const a of hits) {
    const r = aabbPx(view, a.aabb);
    canvas.fillRect(r.x, r.y, r.w, r.h, hex("#e4572e"));
  }
  writeFile(`out/scratch/${kind}.png`, encodePNG(canvas.w, canvas.h, canvas.px));
  return { kind, count: hits.length, byZone, sample: hits.slice(0, 3).map((a: any) => ({ path: a.path, mass: a.mass, at: centerOf(a) })) };
}
