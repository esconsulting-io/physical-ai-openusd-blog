# Memory: rendering the whole warehouse inside SugarBun

A full-scene 3D render (27,389 mesh instances, 154 M triangles drawn) used to
peak at **10.8 GB** and needed `--memory-mb=14000`. It now peaks at
**3.6 GB**, and that peak is in composing the stage, not drawing. It renders
about 4× faster (64 s instead of 259 s) and produces the same pixels.

All numbers are the worker's peak anonymous resident memory (`RssAnon`), the
figure SugarBun's Linux watchdog compares with `--memory-mb`, sampled every
50 ms. Same camera (inside, NE corner, 1600×1000), same machine.

## Where the memory goes

| Run | Peak | Time |
|---|--:|--:|
| Compose only (load 1,812 layers, 3.4 GB of files) | 3.0–3.6 GB | 22–70 s |
| Before: copy every mesh into JS, then `render()` | **10.8 GB** | 259 s |
| Copy every mesh into JS, lean renderer | 3.9 GB | 63 s |
| Stream meshes (glue copies each one), lean renderer | 3.9 GB | 64 s |
| **After: stream zero-copy views, lean renderer** | **3.6 GB** | 64 s |
| …lean renderer + a new vertex buffer per instance | 8.1 GB | 70 s |
| …lean renderer + small arrays per vertex/triangle | 7.2 GB | 78 s |
| …both (what the old renderer did) | 8.3 GB | 98 s |

What this shows:

- **Holding the meshes was not the problem.** Keeping all 6,121 meshes in JS
  (1.3 GB) with the lean renderer peaks at 3.9 GB.
- **The old renderer's garbage was.** It allocated two `Float64Array`s per
  instance and a few small arrays per vertex and per triangle: hundreds of
  millions of short-lived objects. JavaScriptCore lets that garbage pile up
  to several GB before collecting. Either kind alone reaches 7–8 GB, which is
  why fixing one at a time did not get under 8,192 MB.
- **The fixed cost is the composed stage in WASM: 2.0 GB live.** After
  composing, WASM memory is 2,207 MiB, of which 2,015 MiB is in use;
  `scene.free()` releases 1.8 GB of it. WASM memory never shrinks, so this is
  the floor for anything that needs geometry.
- **Compose has a transient on top**, 0.3–0.9 GB depending on GC timing:
  every layer is read into a JS `Uint8Array` and then copied into WASM by the
  glue, and those 3.4 GB of JS copies are garbage the collector reclaims late.

## The repo's tools after the change

| Tool | Peak | Time | Output |
|---|--:|--:|---|
| `make snapshot` (full scene) | 3.6 GB | 64 s | new |
| `make heaviest` (map + close-up) | 3.1 GB | 47 s (was about 2 min) | byte-identical PNG and JSON |
| `make index` | 3.5 GB | 45 s | identical index (only the timing field differs) |

All run inside the Makefile's `--memory-mb=8192`.

## What changed in this repo

- `lib/stage.js` `withMesh` / `forEachGeometry`: the bundled glue's
  `scene.positions()` moves the mesh's `Vec` out of WASM, copies it into a new
  JS array (`.slice()`) and frees the WASM side. We call the same
  wasm-bindgen exports (`usdscene_positions`, `usdscene_indices16`, …)
  directly, wrap the result as a typed-array **view** of WASM memory, use it,
  and free it with the module's own deallocator. No mesh bytes are copied to
  JS. It relies on the wasm-bindgen return-area layout of usd-web-viewer
  0.2.2 and falls back to the copying getters if those exports are missing.
  `bin/` is unchanged.
- `lib/render3d.js` `createRenderer`: draw a mesh with all its instances as
  soon as it is read, reuse one pair of vertex buffers, and allocate nothing
  per vertex or triangle. Optional per-instance view culling from the mesh's
  local bounds. `render()` is kept as a wrapper. The output is pixel-identical
  to the old renderer.
- `scripts/heaviest-box.ts` streams its close-up; `scripts/snapshot.ts`
  (`make snapshot`) renders the whole scene from any camera within the
  standard 8,192 MB.

## What would need changes upstream

These are the Rust-to-JS boundary changes that would lower the floor further.
None of them is needed for the current tools; they are proposals.

1. **A supported zero-copy mesh API in usd-web-viewer.** What `withMesh`
   does by reaching into wasm-bindgen internals should be a public method,
   for example `positionsView()` returning `Float32Array::view` over the
   current mesh (valid until the next call) plus `release()`. That removes
   our dependence on the glue's private calling convention.
2. **Keep less in the composed scene.** The scene holds 1.8–2.0 GB for
   meshes whose positions and indices are 1.3 GB as JS typed arrays. A
   compose option to drop what a caller will not read (normals, UV sets,
   primvars, colours), or to keep triangulated `f32`/`u16` data only, would
   cut the floor directly. We have not profiled the scene's internals, so
   the size of this saving is unknown.
3. **Compose without holding every layer at once.** Today all layers are
   added, then composed. Dropping each layer's source after it is parsed (or
   composing per sublayer, the per-zone idea) would cut the compose peak.
4. **Read files straight into WASM memory.** A SugarBun API such as
   `sugarbun.readInto(path, uint8View)` plus a usd-web-viewer
   `addLayerFrom(ptr, len)` would avoid the 3.4 GB of JS layer copies and the
   compose transient.

## Reproducing

The experiment scripts are not committed (`out/scratch/` is ignored). To
measure a run yourself, watch the worker process (`sugarbun --worker`) and
sample `RssAnon` from `/proc/<pid>/status` while `make snapshot` runs.
