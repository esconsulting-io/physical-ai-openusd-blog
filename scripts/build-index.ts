// Compose the whole SimReady warehouse once and cache what the other scripts
// need: placed assets with catalog mass, dock bays, and top-down rasters.
//
//   make index
import { buildIndex, INDEX_PATH } from "../lib/index.js";

export default function (args: { dataDir?: string } = {}) {
  const index = buildIndex({ dataDir: args.dataDir ?? "data/warehouse", log: (m: string) => console.log(m) });
  const count = (f: (a: any) => boolean) => index.assets.filter(f).length;
  return {
    wrote: INDEX_PATH,
    composition: index.source.composition,
    meshInstances: index.source.meshInstances,
    grid: { w: index.grid.w, h: index.grid.h, res: index.grid.res, x0: index.grid.x0, y0: index.grid.y0 },
    placedCatalogAssets: index.assets.length,
    withMass: count((a) => a.mass != null),
    boxes: count((a) => a.box),
    forklifts: count((a) => a.kind === "forklift"),
    docks: index.docks.map((d: any) => ({ path: d.path, aabb: d.aabb })),
  };
}
