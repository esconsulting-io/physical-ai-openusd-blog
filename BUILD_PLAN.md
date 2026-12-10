# Build plan: OpenUSD warehouse analysis with SugarBun

> **Status (2026-12-09): built.** Milestones M0–M4 are done: dataset download and
> `make all` run end to end (about 3 minutes after the download) and the
> outputs are committed in `out/`. See [README.md](README.md).
>
> **Update (2026-12-10):** dataset download moved from curl/`make data` shell
> plumbing to stdlib-only `python3 tools/download_data.py` (`scene` /
> `catalog` / `full` / `verify` / `clean`). Makefile `data*` targets wrap that
> script; prefer calling the Python CLI directly.
>
> Changes from the plan below, found while building:
> - **Box count is 5,685, not 6,877.** The final rule excludes box sealing tape
>   and names matching only "case" (labels Box / Cardboard Box, or names with
>   box or carton). The four 50 kg heaviest boxes are unchanged.
> - **Forklift choice:** all 8 forklifts × 4 boxes × 2 docks are planned; the
>   winner is F2 (A01 Orange) → box B4 → Dock 1, 12.5 m. Only one genuinely
>   different alternative route exists for the winner; the image also shows
>   55 other safe trips, 8 blocked trips and the too-tight route.
> - **Script arguments:** only the safety margins (`marginEmpty`,
>   `marginLoaded`) can be overridden; forcing a forklift, box or dock is not
>   implemented yet.
> - **Listing the dataset** with SugarBun's `fetch` was dropped:
>   `data/manifest-full.txt` is committed instead.

This plan turns [PLAN.md](PLAN.md) into concrete work. It is based on a look at
the dataset, the `usd-web-viewer` package and SugarBun on 2026-12-09.

## What the blog post shows

An agent (GrokBot) clones this repo, runs `make`, and answers questions about a
real OpenUSD warehouse by calling small JavaScript tools through SugarBun:

1. "What boxes are stocked in this warehouse?" → a stock list.
2. "Show me the heaviest box." → a floor map PNG and a close-up PNG.
3. "Send a forklift to pick it up and bring it to the loading dock." → a route
   PNG showing the chosen safe path *and the alternatives that were discarded*,
   plus a route summary.

The point to make is that nothing heavy gets installed. There's no Isaac Sim, no
Python USD build and no HF CLI. You need `curl`, `make` and the `sugarbun`
binary. The USD parsing runs in Hugging Face's Rust-to-WASM OpenUSD loader
inside SugarBun's sandbox. The tools read only what they are granted, and the
results come back as JSON.

## What the scene actually contains

I composed the full stage, with every payload loaded and instances expanded,
using a throwaway inspection script in a scratch folder. None of it is committed
or needed by readers. Here's what I found:

- **Units and axes:** Z-up, 1 unit = 1 m. The floorplan is a 10×10 grid of
  10 m tiles from (−100, −100) to (0, 0) (`warehouse:x_extent/y_extent`,
  `warehouse:tile_dimension`).
- **Zones:** the stage has five zones: `Loading_Zone`, `Unloading_Staging_Zone`,
  `Sorting_Area`, `Transporter_Area` and `warehouse_floorplan` (walls and
  lights). `additional_shelf_physics.usd` is *not* in the layer stack.
- **Size:** about 112k prims including instance proxies, and 17k without them.
  Most of the boxes sit inside **instanced** rack and pallet compositions, so
  the analysis has to look inside instances.
- **Forklifts: there are 8 on the floor, not 1.** There are three models, and
  each has a mass in the CSV:

  | Prim (shortened) | Model | Position (x, y) |
  |---|---|---|
  | `Loading_Zone/…m14_02/…/SM_Forklift_A01_Orange_02` | A01 Orange, 2,500 kg | (−15.1, −51.8) |
  | `Unloading_Staging_Zone/…AdditionalStorage_B/…m14_01/…/SM_Forklift_A01_Orange_02` | A01 Orange | (−6.4, −86.6) |
  | `…AdditionalStorage_B/…m01_01/SM_Forklift_C01_Red_02` | C01 Red, 3,000 kg | (−16.2, −78.8) |
  | `…AdditionalStorage_B/Xform/SM_Forklift_B01_Red_01` | B01 Red, 3,000 kg | (−10.1, −97.0) |
  | `…AdditionalStorage_B_03/…m01_01/SM_Forklift_C01_Red_02` | C01 Red | (−28.6, −50.1) |
  | `…AdditionalStorage_B_03/…m14_01/…/SM_Forklift_A01_Orange_02` | A01 Orange | (−42.3, −73.8) |
  | `Unloading_Staging_Zone/SM_Forklift_B01_Red_02` | B01 Red | (−31.6, −52.3) |
  | `Unloading_Staging_Zone/composition_Truck_06/SM_Forklift_C01_Red_02` | C01 Red | (3.7, −86.3) |

- **Box metadata: the stage at this revision has no per-box weight or contents
  fields.** I scanned every spec in all 960 layers, including unselected
  variants: `customData`, `assetInfo`, layer metadata and every attribute name.
  There is no `physics:mass` (no `MassAPI`), and nothing named weight, contents,
  SKU or product. What each box *does* carry:
  - a semantic label, `semantics:labels:wikidata_qcode` (for example
    `Q1395006`), plus `wikidata_class` on hand-manipulation props
  - a SimReady material class, `omni:simready:nonvisual:base` (for example
    `cardboard`)
  - physics colliders (`physics:approximation = convexHull`)

  **The weight comes from the dataset's CSV catalog.** It has a `mass` column
  in kg, per asset type. Each placed prim is joined to its catalog row through
  the asset file it references.
- **Boxes placed in the warehouse:** 6,877 box instances of 134 box types
  (labels `Cardboard Box` 5,367 and `Box` 797, plus other box-named assets).
  The full count of massed instances is 10,351, which also includes crates,
  buckets, pallets and so on.
- **The heaviest box in the simulated warehouse:**
  `sm_largecardboardboxe_a03` at **50 kg** (CSV mass). It's placed **4 times**,
  all on `sm_rackcomposition_a16` racks at a height of 1.31 m:

  | Prim | Position (x, y, z) |
  |---|---|
  | `/World/Loading_Zone/sm_rackcomposition_a16_03/sm_largecardboardboxe_a03_04` | (−15.7, −57.8, 1.31) |
  | `/World/Sorting_Area/Warehouse_A_AdditionalStorage_B_01/Xform/sm_rackcomposition_a16_02/sm_largecardboardboxe_a03_04` | (−50.2, −51.3, 1.31) |
  | `/World/Unloading_Staging_Zone/Warehouse_A_AdditionalStorage_B/Xform/sm_rackcomposition_a16_01/sm_largecardboardboxe_a03_04` | (−7.8, −98.8, 1.31) |
  | `/World/Unloading_Staging_Zone/Warehouse_A_AdditionalStorage_B/Xform/sm_rackcomposition_a16_02/sm_largecardboardboxe_a03_04` | (−2.3, −91.2, 1.31) |

  The next heaviest are `SM_Case_D01_Glossy_B` (15 kg, 2 placed) and
  `sm_flatbox_b13_brown` (10 kg). The four-way tie is settled by the route
  planner: the box that gives the shortest safe forklift → box → dock trip
  wins, and the other three are drawn as discarded candidates.
- **The loading dock** is two truck bays in the east wall. Each has a docked
  trailer modelled in the wall asset (`sm_wall_a01_truck*`), and the trailer
  floor starts at x = 1.6:

  | Bay | Wall prim | Trailer floor (x, y) |
  |---|---|---|
  | Dock 1 | `/World/warehouse_floorplan/wall_straight_27` | x 1.6–14.5, y −88.1 to −82.0 (centre y −85) |
  | Dock 2 | `/World/warehouse_floorplan/wall_straight_28` | x 1.6–14.5, y −78.1 to −72.0 (centre y −75) |

  Loads already being staged sit just inside the bays
  (`Unloading_Staging_Zone/composition_Truck_01…07` and `WarehousePile_Truck_01`),
  and one forklift (`composition_Truck_06/SM_Forklift_C01_Red_02`) is parked in
  Dock 1's trailer mouth. Watch out for the name: the prim called
  `/World/Loading_Zone` is a taped floor-staging area in the middle of the
  building (x −35.7 to −13.6, y −58.7 to −37.9), *not* the dock. The drop
  target is the dock threshold, a 1.5 m deep drop pose just inside the bay
  at x ≈ 0. The bays are found by the `truckfloor` mesh, not hard-coded.

## What I found

### The dataset (`nvidia/PhysicalAI-SimReady-Warehouse-01`)

- Pinned revision: `c7fe115cb79c7ddbd0532630d7768b5736b0ecc4` (last modified
  2025-12-03). License: **CC-BY-4.0**, which means we attribute and we don't
  redistribute it in this repo.
- 8,804 files, about 14.4 GB:

  | Kind | Files | Size |
  |---|---|---|
  | Texture PNG/JPG | 4,571 | 9.70 GB |
  | `.usd` (binary crate, `PXR-USDC`) | 1,670 | 4.60 GB |
  | Thumbnails and previews | ~1,800 | 0.10 GB |
  | `.mdl` materials | 728 | <0.01 GB |
  | `.usda`, CSV, README, HDR | ~20 | 0.04 GB |

- Root stage: `physical_ai_simready_warehouse_01.usd`. It's 28 KB and pulls in
  `SubLayers/*_physics.usd` (floorplan, racks, loading zone, sorting area and
  others), which payload the props. Its full composition closure is **960
  layers, 3.44 GB**, and it's committed as `data/manifest.txt`. About 30
  references point to `omniverse://simready.ov.nvidia.com/…/physics_*.usda`
  physics materials that aren't in the dataset and can't be resolved. They're
  safe to skip.
- `physical_ai_simready_warehouse_01.csv` is the asset catalog: 753 assets
  with `asset_name, relative_path, classification, label, q_code, mass,
  thumbnail_path`. 425 of them have a mass, and 173 look like boxes (`label` is
  `Box` / `Cardboard Box`). The heaviest box asset in the catalog is
  `sm_largecardboardboxe_a03_01_physics` at 50 kg, then `a02` at 30 kg. The stock
  list still has to check which of these are actually *placed* in the stage, and
  how many times.
- Direct downloads work with plain `curl -L`:
  `https://huggingface.co/datasets/nvidia/PhysicalAI-SimReady-Warehouse-01/resolve/<rev>/<path>`.
  The response redirects to the Xet CDN, and no token is needed because the
  dataset isn't gated.

### The OpenUSD bundle (`@huggingface/usd-web-viewer` v0.2.2, MIT)

- It reads `.usd/.usda/.usdc/.usdz` with
  [`openusd`](https://github.com/mxpv/openusd) (pure Rust) compiled to WASM.
- The viewer layer (three.js, WebGL, Web Worker, `fetch`) **won't run in
  SugarBun**, and we don't need it. The wasm-bindgen glue gives us a clean
  low-level API that fits SugarBun well:
  - `initSync(bytes)`, with the bytes from `sugarbun.readBytes("bin/usd_wasm_bg.wasm")`
  - `new UsdLoader()`, then `addLayer(path, bytes)`, which returns the layers that
    layer names
  - `compose(root, maxInstances)`, which returns the layers still missing, so we
    loop until it returns none
  - `takeScene()`, then `UsdScene.meta()` (JSON: prims, transforms, physics,
    labels) and `read(i)` / `positions()` / `indices()` per mesh
- SugarBun supports `WebAssembly.instantiate` and has `sugarbun.readBytes`
  under `--allow-read`. It has no `CompressionStream`, so the PNG encoder writes
  stored (uncompressed) deflate blocks plus CRC32. That's about 60 lines of JS,
  and the files come out bigger but valid.

### SugarBun

- File writes come from [esconsulting-io/sugarbun#47](https://github.com/esconsulting-io/sugarbun/pull/47)
  (branch `feat/es-996-allow-write`, head `fe92c14`; open, all 62 CI checks
  green, 2 skipped). It adds `--allow-write=PATH` and `--max-write-mb`
  (default 16 MiB, max 1024), plus `sugarbun.writeBytes/writeText(path, data,
  {mode: "create"|"overwrite"})`, `mkdir({recursive})`, `remove` and `rename`.
  The parent process does every write after checking the grants, so the
  worker's sandbox stays read-only. The limits are 1024 write operations per
  run, and new files get mode 0644. Grants on `/`, `$HOME`, system directories
  and parents of the current directory are refused, but `out/` inside the repo
  is fine. The old `feat/allow_write` branch still equals `main`, so ignore it.
- The defaults are too small for this scene: `--memory-mb=128`,
  `--timeout-s=30` and `--max-stdout-bytes=1 MiB`. We'll need to raise them;
  see R2.

## Repository layout (target)

```
.
├── Makefile
├── README.md                     # quickstart + blog-post companion
├── BUILD_PLAN.md                 # this file
├── data/                         # gitignored; filled by `make data`
│   └── manifest.txt              # committed: pinned file list for the scene
├── bin/
│   ├── openusd-js-bundle.js      # wasm-bindgen glue + our thin loader, prebuilt
│   ├── usd_wasm_bg.wasm          # prebuilt from huggingface.js
│   ├── LICENSE                   # Hugging Face MIT license (verbatim)
│   ├── THIRD_PARTY_LICENSES      # from the npm package (Rust crates in the WASM)
│   └── README.md                 # credits + how it was built (no source committed)
├── lib/                          # shared JS used by the scripts
│   ├── stage.js                  # load + compose a stage via UsdLoader
│   ├── raster.js                 # tiny 2D rasterizer (top-down + orthographic)
│   └── png.js                    # PNG encoder (stored deflate + CRC32)
├── scripts/
│   ├── stock-list.ts
│   ├── heaviest-box.ts
│   └── forklift-route.ts
├── out/                          # gitignored; JSON + PNG results
└── .agents/skills/sugarbun-executor/
    ├── SKILL.md
    └── resources/                # API cheat-sheet, grants, recipes
```

## Workstreams

### 1. Makefile dataset download (no HF CLI)

The only tools it needs are `curl` and POSIX `make`/`sh`. There's no Python, no `jq`
and no `git-lfs`.

```make
HF_REPO  := nvidia/PhysicalAI-SimReady-Warehouse-01
HF_REV   := c7fe115cb79c7ddbd0532630d7768b5736b0ecc4
HF_BASE  := https://huggingface.co/datasets/$(HF_REPO)/resolve/$(HF_REV)
DATA     := data/warehouse
JOBS     ?= 8

data: $(DATA)/.complete

$(DATA)/.complete: data/manifest.txt
	@mkdir -p $(DATA)
	@grep -v '^#' $< | xargs -P $(JOBS) -I{} sh -c \
	  'test -s "$(DATA)/{}" || curl -fsSL --retry 4 --create-dirs -o "$(DATA)/{}" "$(HF_BASE)/{}"'
	@touch $@
```

- **`data/manifest.txt` is committed.** It lists the files the scene needs,
  pinned to `HF_REV`. That keeps the download deterministic and lets us skip the
  ~10 GB of textures the analysis never reads.
- **Tiers:**
  - `make data` gets the scene: the root stage, `SubLayers/`, every `.usd/.usda`
    layer in the root's composition closure, and the CSV. That's at most
    4.6 GB and probably much less, because the closure is a subset of the 1,670
    layers.
  - `make data-full` gets everything (14.4 GB) for anyone who wants textures and
    renders.
  - `make data-catalog` gets just the CSV and README, in seconds. Useful for a
    quick demo and for CI.
- **Building the manifest** (`make manifest`, which maintainers run, not readers):
  1. Fetch the HF tree API (`/api/datasets/$(HF_REPO)/tree/$(HF_REV)?recursive=true`)
     and keep the `.usd/.usda/.mdl/.csv` paths. The full list is the fallback
     manifest.
  2. Better: compute the true closure with **SugarBun itself**. A tool starts
     from the root layer, calls `addLayer` and fetches each layer it names
     (`--allow-net=huggingface.co,us.aws.cdn.hf.co --max-body-mb=…`), then prints
     the path list as JSON. This is a nice second demo for the post ("SugarBun
     found the 960 of 8,804 files you actually need"), and the Makefile
     writes it to `manifest.txt`. It must produce the same 960 paths as the
     committed manifest.
- Downloads can be resumed: a file that already exists and isn't empty is
  skipped. `make verify` checks the sizes against the manifest; we can add a
  sha256 column later if we want.
- `make clean-data` removes `data/warehouse`.

### 2. `bin/`: the prebuilt OpenUSD bundle

- Build it once outside the repo from `huggingface.js/packages/usd-web-viewer`
  at a pinned tag/commit. Use the `wasm/usd_wasm.js` glue plus `usd_wasm_bg.wasm`
  (`pnpm build:wasm`, or take it straight from the npm tarball
  `@huggingface/usd-web-viewer@0.2.2/dist/wasm/`; the tarball avoids a Rust
  toolchain).
- `openusd-js-bundle.js` is the glue plus a ~100-line `loadStage(root, {readBytes})`
  that runs the `addLayer`/`compose` loop and returns `{ meta, meshes() }`. We
  bundle it with `sugarbun bundle` or esbuild into one ESM file.
- Commit `LICENSE` (HF MIT, verbatim), `THIRD_PARTY_LICENSES` (from the npm
  package), and a `README.md` that credits huggingface.js and openusd and
  records the exact package version, commit, the build command and the sha256
  of both files. Don't commit any Rust or TypeScript source, as `bin/PACKAGE.md` asks.
- `bin/PACKAGE.md` can then be deleted or folded into `bin/README.md`.

### 3. Sugarbun binary

- `make sugarbun` clones `esconsulting-io/sugarbun` at `SUGARBUN_REF ?=
  feat/es-996-allow-write` (PR #47; pin to `fe92c14` for reproducibility) into `.cache/` and runs `cargo build --locked --release -p
  sugarbun-cli`.
- `SUGARBUN ?= $(shell command -v sugarbun || echo .cache/sugarbun/target/release/sugarbun)`
  lets readers who already have it skip the build.
- **Before release:** swap this for downloading the release archive at a pinned
  tag and checking its sha256. That's a one-line change to `SUGARBUN_REF` and a
  new `sugarbun` target.
- `make doctor` runs `sugarbun info` and says plainly if strict confinement
  isn't available on the host.

### 4. Shared library (`lib/`)

- `stage.js`: opens the composed stage once and exposes:
  - `instances()`: every placed prim, with its prim path, the asset path it
    references, its world transform, its world-space AABB (from mesh positions,
    or the authored `extent`), its mass and its semantic label (wikidata
    Q-code). The mass is the CSV `mass`, joined on the referenced asset file's
    name, because the stage authors no `MassAPI`. If a later dataset revision
    adds `MassAPI` or a per-box metadata field, read that first and set
    `mass_source` to `"stage"`. The traversal **must descend into instances**,
    because most boxes live inside instanced rack compositions.
  - `forklifts()`: the 8 forklift prims, with model, mass, position and heading
    (taken from the world transform).
  - `footprint()`: the floor polygon, plus the obstacles (racks, walls, pallets)
    as 2D AABBs on the floor plane, with the up axis handled (Y-up vs Z-up is
    read from stage metadata).
- `raster.js`: an RGBA buffer with filled rects, polygons, lines, circles and a
  3×5 bitmap font for labels, plus orthographic projection of triangles with
  a z-buffer and flat shading by normal for the close-up.
- `png.js`: `encodePNG(width, height, rgba) → Uint8Array`.

### 5. The three sample scripts

Each one is a SugarBun default export: JSON in, JSON out. **The SugarBun code
stays unchanged.** Memory, time and output limits are set per run with the
CLI flags (`--memory-mb`, `--timeout-s`, `--max-stdout-bytes`,
`--max-write-mb`). The Makefile keeps them in variables (`SB_MEMORY_MB ?=
8192`, `SB_TIMEOUT_S ?= 900`, …), sized from the Milestone 0 measurement.
They're invoked like this:

```sh
sugarbun run scripts/<name>.ts \
  --allow-read=bin,data/warehouse --allow-write=out --max-write-mb=64 \
  --memory-mb=8192 --timeout-s=900 --max-stdout-bytes=67108864 \
  --args '{"root":"data/warehouse/physical_ai_simready_warehouse_01.usd"}'
```

| Script | Make target | Output |
|---|---|---|
| `stock-list.ts` | `make stock` | `out/stock-list.json` (+ `.csv`): one row per box *type* with count, unit mass, total mass, label, Q-code, and placements by zone (sublayer). A `boxes[]` array lists each instance with its prim path and position. |
| `heaviest-box.ts` | `make heaviest` | `out/warehouse-map.png` (top-down, obstacles grey, boxes coloured by mass, the heaviest one ringed and labelled) and `out/heaviest-box.png` (orthographic close-up of that box and its neighbours, flat-shaded), plus JSON with its prim path, mass and position. |
| `forklift-route.ts` | `make route` | `out/forklift-route.png`: the chosen forklift → box → dock route plus the discarded alternatives (see below). `out/forklift-route.json` holds the waypoints for each leg, the length, the minimum clearance, the lift height, and the ranked list of every candidate with the reason it lost. |

**The route: forklift → heaviest box → loading dock**

The question is "pick up the heaviest box and bring it to the loading dock",
and the script plans that whole trip.

*The occupancy grid (what "safe" means, spelled out in the post):*

- Project every collider-bearing prim that a forklift could hit (z from 0 to
  2.2 m) onto a 2D grid at 0.1 m resolution. That covers racks, walls,
  pallets, staged loads, conveyors and the 7 forklifts that aren't moving.
  Floor tape and decals are ignored.
- Make a distance transform of that grid. The planner needs the **clearance**
  at every cell.
- A cell is drivable if its clearance is at least half the forklift's width
  plus a margin. The width comes from the chosen model's AABB, and the margin
  defaults to 0.3 m (`--args`).
- **The two legs use different rules.** On the empty leg (forklift → box) the
  margin is 0.3 m. On the loaded leg (box → dock) the box sticks out past the
  forks, so the footprint grows by the box's AABB and the margin rises to
  0.5 m. Some aisles the empty truck can use are closed to the loaded truck,
  and that's a good moment for the image.
- The cost is length, plus a penalty for low clearance, plus a penalty for
  each turn, so routes stay in the middle of aisles and don't zig-zag. Use A*
  with 8-connectivity, then smooth the path with line-of-sight shortcutting
  that never drops below the clearance floor.

*The pick and drop poses:*

- The **pick pose** is in front of the rack face the box is on, facing it,
  standing back by the fork length. The JSON reports the lift height (1.31 m
  for the 50 kg boxes).
- The **drop pose** is the dock threshold of Dock 1 or Dock 2, just inside the
  bay at x ≈ 0, facing +x into the trailer.

*Choosing between candidates (this is where the discarded paths come from):*

1. **Search all combinations:** 8 forklifts × 4 tied 50 kg boxes × 2 docks
   = 64 trips. Each one is planned as two A* legs, and the shortest total safe
   trip wins. A trip that can't be planned is kept, marked "no safe path" along
   with where it got blocked.
2. **Alternative routes for the winning trip:** run A* again 3–4 times,
   penalising the cells already used each time, so the alternatives are
   genuinely different (other aisles, not 10 cm shifts). Each one is scored
   and loses on length or clearance.
3. **A "too tight" route:** plan the same trip with *no* clearance margin. If
   that route is shorter, draw it as rejected, with the pinch point marked and
   its clearance shown (for example "0.42 m < 1.05 m required").

**The image (`out/forklift-route.png`, about 2400×1600, RGB):**

- **Base map:** top-down at about 20 px/m over the building
  footprint (x −61 to 15, y −101 to −39). The floor is off-white with the 10 m
  tile grid faint. Zones get a light tint and a label (Loading Zone, Sorting
  Area, Unloading/Staging, Transporter Area, Metro Racks). Obstacles are a
  mid-grey, and the safety-margin halo around them is a pale hatch, so you can
  see where the truck can't go.
- **The search footprint:** the cells A* expanded for the winning trip, drawn
  as a very faint heat wash. It shows how the search spread before it
  committed to a route.
- **Discarded candidates:** each one is a thin, semi-transparent line, so
  they recede and the chosen route stands out.
  - The other forklift/box/dock trips are drawn in a cool grey. The best few
    get a small rank number and their extra length ("#3 +18.4 m").
  - The alternative routes for the winning trip are dashed in muted blue, with
    a tag like "alt B +11.2 m" or "alt C min clr 0.9 m".
  - The too-tight route is dashed red, with a ✕ and a callout at its pinch point.
  - Trips with no safe path stop at the point where they're blocked, ending
    in a red ✕.
- **The chosen route** is drawn thick, with arrowheads along it.
  - The empty leg (forklift → box) is solid teal, and the loaded leg (box →
    dock) is solid amber, so the colour change marks the pick.
  - Numbered waypoints follow the route.
  - The icons are the forklift's start footprint, rotated to its heading; the
    box (filled, with a "50 kg" tag and its lift height); and the dock bay
    (trailer outline with a "DOCK 1" label).
- **Context:** the other three 50 kg boxes are drawn as hollow squares, the
  other 7 forklifts as hollow footprints, and the unused dock as a hollow bay.
- **Side panel:** the chosen trip (forklift model, box prim, dock, length of
  each leg, minimum clearance and where it occurs, lift height, and an
  estimated time at 2.0 m/s empty and 1.5 m/s loaded), followed by a
  "Discarded" table with the next 8 candidates and why each lost (longer,
  tighter, or blocked). It finishes with a legend and a scale bar.
- **How it's drawn:** everything goes through `lib/raster.js`, with
  anti-aliased thick lines (Xiaolin Wu or a coverage-based method), dashed
  strokes, alpha blending, arrowheads and a bitmap font. A 5×7 font scaled ×2
  is fine for the labels and the panel. With uncompressed RGB, 2400×1600 comes
  to about 11.5 MB, under `--max-write-mb=64`.

A second, smaller image, `out/forklift-route-detail.png`, zooms in on the pick:
the rack face, the box, the pick pose and the turning envelope.

### 6. Agent skill: `.agents/skills/sugarbun-executor/SKILL.md`

Contents:

- When to use it: any question about the warehouse stage.
- The exact `sugarbun run` command line and **which grants to pass and why**.
  The data is read-only. Network access is off except for `make manifest`.
- The JSON contracts of the three scripts, and how to write a new tool by
  importing `lib/stage.js`. This is what GrokBot will do live in the post.
- Common failures: hitting the memory or timeout limit (raise the limit, or
  compose a single sublayer), `UsdLoadError` warnings, and a missing dataset
  (run `make data`).
- `resources/`: a SugarBun API cheat-sheet (taken from `docs/reference/javascript.md`),
  the `UsdScene.meta()` schema we rely on, and two example prompts with
  transcripts.

### 7. README and blog support

- A quickstart: `git clone … && make` gets you the data, the sugarbun binary and
  all three outputs.
- Credit NVIDIA (dataset, CC-BY-4.0), Hugging Face (usd-web-viewer, MIT), and
  openusd (mxpv).
- A "Reproduce the blog post" section that pins the dataset rev, the bundle
  version and the sugarbun ref.

## Risks and open questions

| # | Risk | Plan |
|---|---|---|
| R1 | PR #47 isn't merged or released yet, and its PR notes say the cgroup v2 suites were only proven in CI. | Build from the pinned PR head until it merges, then from the release. Scripts call `sugarbun.writeBytes("out/…", png, {mode: "overwrite"})`. Uncompressed PNGs are roughly W×H×4 bytes (about 16 MB at 2000×2000), so the scripts need `--max-write-mb=64`, or smaller images. The Makefile runs `mkdir -p out` first, because a grant on a directory that doesn't exist yet may be refused (check this in M0). |
| R2 | Memory and time for the full scene. It's 3.44 GB of layers, and the loader keeps the layers in memory until `takeScene()`, so the scene is about 4.5× over the viewer's 768 MiB `maxLayerBytes`. That cap is a viewer option and doesn't bind us. | Measure first (Milestone 0). If it's too big, compose per `SubLayers/*` file and merge the results, or skip mesh reading and use authored `extent`s. Choose `--memory-mb` from the measurement. |
| R3 | Does `UsdScene.meta()` expose world transforms and physics for *instanced* payloads in enough detail for the AABBs? | Check in Milestone 0. The fallback is mesh positions per instance. |
| R4 | The closure manifest could be wrong if variants select other layers. | `addLayer` already ignores unselected variants. Keep `data-full` as the escape hatch. |
| R5 | The stage authors no mass. Weights come from the CSV, per asset type, which is what we want. | Join on the referenced asset file. M0 must confirm that `UsdScene.meta()` (or the layer list from `addLayer`) tells us which asset file each prim came from. If it doesn't, match on the prim name prefix (for example `sm_largecardboardboxe_a03_04` → `sm_largecardboardboxe_a03_01_physics`). That's less robust but works for every box seen.  |
| R6 | The license of the WASM's Rust dependencies. | Ship `THIRD_PARTY_LICENSES` unchanged, next to the MIT `LICENSE`. |
| Q1 | Which forklift, which box, which dock? | The search over all 64 trips decides. `--args` can force any of the three (`forklift`, `box`, `dock`), and the image still shows what was given up. |
| Q2 | Four 50 kg boxes tie for heaviest. | The stock list and the heaviest-box output report all four. For the route, the trip search picks one, and the other three are drawn as discarded. For a stable choice, ties in total length break on the lowest prim path. |
| Q3 | What counts as a "box"? | CSV `label ∈ {Box, Cardboard Box}`, plus asset names matching `box|case|carton`. That's 6,877 instances. Print the rule in the output. |

## Milestones

0. **Spike (½ day):** build sugarbun from PR #47 and, in SugarBun, load the WASM, compose the root stage from a
   local download and print the `meta()` keys, prim count, memory peak and
   time. Also write a test PNG to `out/`, and check the per-prim asset
   provenance needed for the CSV join. This settles R1–R3 and R5.
   **Acceptance:** the SugarBun output must reproduce the facts in "What the
   scene actually contains": 8 forklifts, 6,877 boxes, the four 50 kg
   boxes at the positions listed, and the two dock bays.
1. **Data:** `make manifest`, `make data`, `make verify`, plus `.gitignore` for
   `data/` and `out/`.
2. **bin/:** the bundle, the licenses and the credits README.
3. **lib/ + stock-list.**
4. **heaviest-box** (map + close-up PNGs).
5. **forklift-route:** start with the grid and distance transform, then the 64-trip search, alternatives and the too-tight route, then the image (iterating on how it looks).
6. **The agent skill and the README.** Then do a dry run with GrokBot from a
   fresh clone.
7. **Pre-release:** switch to the released SugarBun binary, re-pin all three
   versions, and regenerate the blog images.
