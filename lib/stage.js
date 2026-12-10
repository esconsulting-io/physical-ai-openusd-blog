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

// ---- Reading meshes without copying them ---------------------------------
//
// The glue's scene.positions() / indices() move a Vec out of WASM, copy it into
// a fresh JS typed array (.slice()) and free the WASM side. For a full scene
// that is about 1.3 GB of JS copies that the garbage collector is slow to
// reclaim, on top of the 2.3 GB of WASM memory. Instead we call the same
// wasm-bindgen exports directly, wrap the Vec as a typed-array *view* of WASM
// memory, hand that to the caller, and free it in WASM afterwards. The bytes
// never leave WASM memory, whose freed space the next mesh reuses.
//
// This depends on the wasm-bindgen calling convention of the bundled
// usd-web-viewer 0.2.2 (a 16-byte return area: ptr, len, error, is-error).
// If those exports are missing we fall back to the glue's copying getters.

function takeVec(wasm, exportName, scenePtr) {
  const rp = wasm.__wbindgen_add_to_stack_pointer(-16);
  try {
    wasm[exportName](rp, scenePtr);
    const dv = new DataView(wasm.memory.buffer);
    if (dv.getInt32(rp + 12, true)) throw new Error(`${exportName} failed`);
    return { ptr: dv.getInt32(rp, true) >>> 0, len: dv.getInt32(rp + 4, true) };
  } finally {
    wasm.__wbindgen_add_to_stack_pointer(16);
  }
}

const ZERO_COPY_EXPORTS = ["usdscene_positions", "usdscene_indices16", "usdscene_indices", "__wbindgen_add_to_stack_pointer", "__wbindgen_export"];

/** True when meshes can be read as views of WASM memory (see above). */
export function zeroCopyAvailable() {
  const w = initUsd();
  return ZERO_COPY_EXPORTS.every((k) => typeof w[k] === "function");
}

/**
 * Make geometry `g` current and call fn(positions, indices, info) with its
 * local-space vertex positions (Float32Array, xyz) and triangle indices
 * (Uint16Array, or Uint32Array for 65,536+ vertices). Returns fn's result, or
 * undefined if the mesh has nothing drawable or more than `maxTriangles`.
 *
 * With zero copy (the default when available) the arrays are views of WASM
 * memory: use them only inside fn, and call no other scene method there,
 * because any WASM call may grow memory and detach the views. Copy what you
 * need to keep (positions.slice()).
 */
export function withMesh(scene, g, fn, { maxTriangles = 1e9, zeroCopy = true } = {}) {
  const r = scene.read(g, maxTriangles);
  if (!r) return undefined;
  const info = JSON.parse(r);
  if (info.overBudget) return undefined;
  if (!(zeroCopy && zeroCopyAvailable())) {
    const positions = scene.positions();
    let indices;
    try { indices = scene.indices16(); } catch (_) { indices = scene.indices(); }
    return fn(positions, indices, info);
  }
  const w = initUsd();
  const sp = scene.__wbg_ptr;
  const p = takeVec(w, "usdscene_positions", sp);
  const wide = p.len / 3 >= 65536;
  const ix = takeVec(w, wide ? "usdscene_indices" : "usdscene_indices16", sp);
  try {
    const buf = w.memory.buffer; // after both calls: neither can detach it now
    const positions = new Float32Array(buf, p.ptr, p.len);
    const indices = wide ? new Uint32Array(buf, ix.ptr, ix.len) : new Uint16Array(buf, ix.ptr, ix.len);
    return fn(positions, indices, info);
  } finally {
    w.__wbindgen_export(p.ptr, p.len * 4, 4);
    w.__wbindgen_export(ix.ptr, ix.len * (wide ? 4 : 2), wide ? 4 : 2);
  }
}

/**
 * Read meshes one at a time and call fn(geometryIndex, positions, indices, info).
 * `only` (a Set or Map of geometry indices) limits which meshes are read.
 * Only one mesh lives in memory at a time; see withMesh for the rules on the
 * arrays. Ends the scene's read pass (scene.finish()).
 */
export function forEachGeometry(scene, meta, fn, { maxTriangles = 1e9, zeroCopy = true, only = null } = {}) {
  for (let g = 0; g < meta.geometryCount; g++) {
    if (only && !only.has(g)) continue;
    withMesh(scene, g, (positions, indices, info) => fn(g, positions, indices, info), { maxTriangles, zeroCopy });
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
