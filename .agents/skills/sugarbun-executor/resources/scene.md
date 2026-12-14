# The warehouse scene and its index

**Scene:** `data/warehouse/physical_ai_simready_warehouse_01.usd`, NVIDIA
PhysicalAI SimReady Warehouse 01 at revision `c7fe115c`. Z-up, metres. The
interior spans about x −61…1, y −101…−39; two loading-dock bays (trailer
floors) are outside the east wall at x 1.6…14.5.

Facts to sanity-check a tool against:

- 27,389 mesh instances of 6,121 meshes; 9,802 placed catalog assets.
- 5,685 boxes of 134 types, 8,331.7 kg (catalog masses).
- 8 forklifts (models A01 0.82 m wide, B01 1.13 m, C01 1.36 m; 2,500–3,000 kg).
- Heaviest box: 4 × `sm_largecardboardboxe_a03`, 50 kg, on racks 1.31 m up.
- 6 alarm clocks (`sm_measurement_clock_alarm_a01`): 2 in `Sorting_Area`,
  4 in `Transporter_Area`. Prefer "how many / where are the alarm clocks"
  over "show me the alarm clock".
- Zones (second prim path level): `Loading_Zone`, `Sorting_Area`,
  `Transporter_Area`, `Unloading_Staging_Zone`, `Warehouse_Metro_Racks`.

## The cached index: `out/cache/warehouse-index.json`

Load it with `loadIndex()` from `lib/index.js`; it decodes the grid rasters.

```ts
{
  source: { dataset, revision, root, composition: { layers, layerMB, unavailable[], seconds, wasmMB },
            meshInstances, meshes, upAxis: "Z", metersPerUnit: 1, bounds: [x0,y0,z0,x1,y1,z1] },
  kinds: ["floor","structure","rack","box","pallet","forklift","prop","tape"],
  grid: {
    x0, y0, res: 0.1, w, h,          // cell (i, j) covers x0 + i*res, y0 + j*res
    occBand: [0.1, 2.3],             // z band that blocks a forklift
    occ:    Uint8Array(w*h),         // 1 = obstacle in the band
    height: Uint8Array(w*h),         // top of anything in the cell, decimetres (capped at 7 m)
    kind:   Uint8Array(w*h),         // index into kinds of the topmost thing
  },
  docks: [{ path, mesh, aabb }],     // trailer floor meshes of the dock bays
  assets: [{                         // every placed catalog asset
    path,                            // prim path, e.g. /World/Loading_Zone/.../SM_HygienePallet_A03_02
    name,                            // asset name from the referenced file, e.g. SM_HygienePallet_A03_01_physics
    label, qcode,                    // catalog label and Wikidata id, e.g. "Pallet", "Q505996"
    mass,                            // kg from the dataset CSV, or null
    box,                             // true if counted as a box
    zone,                            // e.g. "Loading_Zone"
    aabb: [x0,y0,z0,x1,y1,z1],       // world bounds, metres
    kind,                            // one of kinds
    // forklifts also have: center, width, length, heading (radians)
  }],
}
```

`centerOf(asset)` gives the AABB centre. Grid cell of a point:
`i = Math.floor((x - grid.x0) / grid.res)`, `j = Math.floor((y - grid.y0) / grid.res)`,
index `j * grid.w + i`.

## Composing the stage (only when you need meshes)

```ts
import { composeStage, forEachGeometry, withMesh } from "../../lib/stage.js";
import { camera, createRenderer } from "../../lib/render3d.js";
const { scene, meta, stats } = composeStage("physical_ai_simready_warehouse_01.usd");
// meta: { upAxis, metersPerUnit, bounds, geometryCount,
//         instances: [{ path, geometry, matrix /* column-major 4x4 */, material }],
//         labels: [{ path, taxonomy, values }], physics, materials, variantSelections, warnings }
const R = createRenderer(camera(eye, target, 60, 1600, 1000));
forEachGeometry(scene, meta, (g, positions, indices, info) => {
  // positions/indices are views of WASM memory: valid only in this callback,
  // and call no other scene method here. info.bounds is the local box.
  R.drawMesh(positions, indices, instancesOf(g), info.bounds);
}, { only: setOfWantedGeometries });   // optional
R.finish(canvas);
```

`withMesh(scene, g, fn)` reads a single mesh the same way.
`scripts/snapshot.ts` is the complete example.

Run with `--allow-read=bin,data/warehouse --max-body-mb=256 --memory-mb=8192 --timeout-s=900`.
Composition takes about 25 s, peaks at about 3.6 GB and leaves 2.3 GB of WASM
memory (2.0 GB of it the composed scene). Streaming as above, a full-scene
render stays at that peak; collecting meshes or allocating per triangle does
not (see `docs/wasm-memory.md`). Seven `omniverse://`
physics-material layers are unavailable offline; that is expected.

## Catalog CSV

`data/warehouse/physical_ai_simready_warehouse_01.csv` has one row per asset
type with `mass`, label and Wikidata ids. `lib/catalog.js` parses it
(`loadCatalog`, `assetKey`, `isBox`).
