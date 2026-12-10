// Take a picture of the whole warehouse from any camera.
//
//   make snapshot                                   -> out/snapshot.png (inside, NE corner)
//   make snapshot ARGS='{"eye":[-58,-98,9],"target":[-25,-65,0],"out":"out/snapshot-sw.png"}'
//
// Arguments (all optional): eye, target ([x,y,z] metres, Z up), fov (degrees),
// w, h (pixels), out (a path under out/).
//
// Every mesh is read once from the composed stage as a zero-copy view of WASM
// memory, drawn for all of its instances, and dropped (lib/stage.js
// forEachGeometry, lib/render3d.js createRenderer). Peak memory is the composed
// stage (~2.7 GB) plus the image buffers, whatever the camera sees.
import { composeStage, forEachGeometry } from "../lib/stage.js";
import { loadIndex, ROOT_LAYER, assetLookup } from "../lib/index.js";
import { camera, createRenderer, assetColor } from "../lib/render3d.js";
import { Canvas } from "../lib/raster.js";
import { encodePNG } from "../lib/png.js";
import { writeFile, writeJson } from "../lib/util.js";
import { PALETTE as P } from "../lib/map.js";

type V3 = [number, number, number];

export default function (args: { eye?: V3; target?: V3; fov?: number; w?: number; h?: number; out?: string; dataDir?: string } = {}) {
  const eye = args.eye ?? [-3, -42, 7.5];
  const target = args.target ?? [-32, -74, 0.5];
  const fov = args.fov ?? 62;
  const W = args.w ?? 1600, H = args.h ?? 1000;
  const out = args.out ?? "out/snapshot.png";
  if (!out.startsWith("out/") || !out.endsWith(".png")) throw new Error("out must be a .png path under out/");

  const t0 = Date.now();
  const index = loadIndex();
  const assetOf = assetLookup(index);
  const { scene, meta, stats } = composeStage(ROOT_LAYER, { dataDir: args.dataDir ?? "data/warehouse" });

  // Group instances by mesh so each mesh is read once.
  const byMesh = new Map<number, any[]>();
  for (const inst of meta.instances) {
    if (!byMesh.has(inst.geometry)) byMesh.set(inst.geometry, []);
    byMesh.get(inst.geometry)!.push({ matrix: inst.matrix, color: assetColor(assetOf(inst.path)), id: 0 });
  }

  const cam = camera(eye, target, fov, W, H);
  const R = createRenderer(cam, { fogStart: 10, fogEnd: 70 });
  forEachGeometry(scene, meta, (g, positions, indices, info) => R.drawMesh(positions, indices, byMesh.get(g)!, info.bounds), { only: byMesh });
  scene.free();

  const c = new Canvas(W, H);
  const { triangles, culledInstances } = R.finish(c);
  const caption = `${meta.instances.length.toLocaleString("en-US")} instances, ${triangles.toLocaleString("en-US")} triangles drawn · camera (${eye.join(", ")}) → (${target.join(", ")})`;
  c.label(16, 14, caption, "r16", P.ink, [255, 255, 255], { border: P.panelLine });
  writeFile(out, encodePNG(W, H, c.px));

  const result = {
    image: out,
    camera: { eye, target, fov, w: W, h: H },
    instances: meta.instances.length,
    culledInstances,
    triangles,
    composeSeconds: stats.seconds,
    seconds: (Date.now() - t0) / 1000,
    wasmMB: stats.wasmMB,
  };
  writeJson(out.replace(/\.png$/, ".json"), result);
  return result;
}
