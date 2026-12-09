// Load and compose an OpenUSD stage inside SugarBun.
//
// The parsing and composition is done by Hugging Face's usd-web-viewer WASM
// module (bin/usd_wasm_bg.wasm, glue in bin/openusd-js-bundle.js). We feed it
// layer bytes with sugarbun.readBytes, so a run needs --allow-read on bin/ and
// on the dataset directory, and --max-body-mb large enough for the biggest
// layer (the SimReady warehouse's largest is 148 MB, so use 256).
import { initSync, UsdLoader, lastPanic } from "../bin/openusd-js-bundle.js";

let wasm = null;

/** Instantiate the WASM module once per run. */
export function initUsd(binDir = "bin") {
  if (!wasm) wasm = initSync({ module: sugarbun.readBytes(`${binDir}/usd_wasm_bg.wasm`) });
  return wasm;
}

/** The loader addresses layers as local:/// URLs relative to the dataset root. */
const toUrl = (rel) => "local:///" + rel.split("/").map(encodeURIComponent).join("/");
const toRel = (url) => decodeURIComponent(new URL(url).pathname.slice(1));

/**
 * Compose `root` (a path relative to `dataDir`) and return the scene.
 * `scene` is the WASM UsdScene (read meshes with scene.read(i, maxTriangles));
 * `meta` is its JSON metadata: instances with world matrices, labels, physics.
 */
export function composeStage(root, { dataDir = "data/warehouse", binDir = "bin", maxInstances = 1_000_000, log = () => {} } = {}) {
  initUsd(binDir);
  const t0 = Date.now();
  const loader = new UsdLoader();
  const rootUrl = toUrl(root);
  const missingLayers = new Set();
  let layers = 0;
  let bytes = 0;
  let queue = [rootUrl];
  const seen = new Set();
  try {
    for (let round = 1; ; round++) {
      while (queue.length) {
        const url = queue.pop();
        if (seen.has(url) || loader.has(url)) continue;
        seen.add(url);
        let data = null;
        if (url.startsWith("local:")) {
          try {
            data = sugarbun.readBytes(`${dataDir}/${toRel(url)}`);
          } catch (e) {
            // Missing file, or larger than --max-body-mb: say which.
            log(`unreadable layer ${toRel(url)}: ${e.message || e}`);
            data = null;
          }
        }
        if (!data) {
          // omniverse:// physics materials and anything not downloaded.
          missingLayers.add(url);
          loader.markUnavailable(url);
          continue;
        }
        layers++;
        bytes += data.byteLength;
        for (const dep of loader.addLayer(url, data)) queue.push(dep);
      }
      const missing = loader.compose(rootUrl, maxInstances);
      log(`compose round ${round}: ${layers} layers, ${(bytes / 1e6).toFixed(0)} MB, ${missing.length} still missing`);
      if (!missing.length) break;
      if (round > 16) throw new Error(`composition still missing layers: ${missing.slice(0, 5).join(", ")}`);
      // A failed round consumes the layers it names: read them again.
      for (const m of missing) seen.delete(m);
      queue = missing;
    }
    const scene = loader.takeScene();
    const meta = JSON.parse(scene.meta());
    return {
      scene,
      meta,
      stats: {
        layers,
        layerMB: Math.round(bytes / 1e6),
        unavailable: [...missingLayers].map((u) => (u.startsWith("local:") ? toRel(u) : u)),
        seconds: (Date.now() - t0) / 1000,
        wasmMB: Math.round(wasm.memory.buffer.byteLength / 1e6),
      },
    };
  } catch (e) {
    const panic = lastPanic();
    throw new Error(panic ? `${e.message || e} (panic: ${panic})` : String(e.message || e));
  } finally {
    loader.free();
  }
}

/**
 * Read every mesh once and call fn(geometryIndex, positions, indices, info).
 * Only one mesh's arrays live in WASM memory at a time.
 */
export function forEachGeometry(scene, meta, fn, { maxTriangles = 1e9 } = {}) {
  for (let g = 0; g < meta.geometryCount; g++) {
    const r = scene.read(g, maxTriangles);
    if (!r) continue;
    const info = JSON.parse(r);
    if (info.overBudget) continue;
    const positions = scene.positions();
    let indices;
    try {
      indices = scene.indices16();
    } catch (_) {
      indices = scene.indices();
    }
    fn(g, positions, indices, info);
  }
  scene.finish();
}

/** Apply a column-major 4x4 USD/three.js matrix to (x, y, z). */
export function xform(m, x, y, z) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ];
}
