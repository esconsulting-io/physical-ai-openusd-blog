# Build plan: OpenUSD warehouse analysis with SugarBun

This plan turns [PLAN.md](PLAN.md) into concrete work. It is based on a look at
the dataset, the `usd-web-viewer` package and SugarBun on 2026-12-09.

## What the blog post shows

An agent (GrokBot) clones this repo, runs `make`, and answers questions about a
real OpenUSD warehouse by calling small JavaScript tools through SugarBun:

1. "What boxes are stocked in this warehouse?" → a stock list.
2. "Show me the heaviest box." → a floor map PNG and a close-up PNG.
3. "How does a forklift get to it safely?" → a path PNG and a route summary.

The point to make is that nothing heavy gets installed. There's no Isaac Sim, no
Python USD build and no HF CLI. You need `curl`, `make` and the `sugarbun`
binary. The USD parsing runs in Hugging Face's Rust-to-WASM OpenUSD loader
inside SugarBun's sandbox. The tools read only what they are granted, and the
results come back as JSON.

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
  others), which payload the props.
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
│   └── forklift-path.ts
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
     found the 300 files you actually need"), and the Makefile writes it to
     `manifest.txt`.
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
    or the authored `extent`), and its mass (`UsdPhysics.MassAPI`, or else the
    CSV `mass` joined on `relative_path`) and semantic label.
  - `footprint()`: the floor polygon, plus the obstacles (racks, walls, pallets)
    as 2D AABBs on the floor plane, with the up axis handled (Y-up vs Z-up is
    read from stage metadata).
- `raster.js`: an RGBA buffer with filled rects, polygons, lines, circles and a
  3×5 bitmap font for labels, plus orthographic projection of triangles with
  a z-buffer and flat shading by normal for the close-up.
- `png.js`: `encodePNG(width, height, rgba) → Uint8Array`.

### 5. The three sample scripts

Each one is a SugarBun default export: JSON in, JSON out. They're invoked like
this:

```sh
sugarbun run scripts/<name>.ts \
  --allow-read=bin,data/warehouse --allow-write=out --max-write-mb=64 \
  --memory-mb=4096 --timeout-s=300 --max-stdout-bytes=67108864 \
  --args '{"root":"data/warehouse/physical_ai_simready_warehouse_01.usd"}'
```

| Script | Make target | Output |
|---|---|---|
| `stock-list.ts` | `make stock` | `out/stock-list.json` (+ `.csv`): one row per box *type* with count, unit mass, total mass, label, Q-code, and placements by zone (sublayer). A `boxes[]` array lists each instance with its prim path and position. |
| `heaviest-box.ts` | `make heaviest` | `out/warehouse-map.png` (top-down, obstacles grey, boxes coloured by mass, the heaviest one ringed and labelled) and `out/heaviest-box.png` (orthographic close-up of that box and its neighbours, flat-shaded), plus JSON with its prim path, mass and position. |
| `forklift-path.ts` | `make path` | `out/forklift-path.png`: the map with the route drawn, plus JSON with waypoints, length and minimum clearance. |

**How "safe path" is defined** (we spell this out in the post):

- Rasterize the obstacles onto a 2D occupancy grid at 0.1 m resolution.
- Inflate the obstacles by half the forklift width plus a margin. The defaults
  are 1.2 m wide and 0.3 m margin, and both can be changed with `--args`.
- Start from a named start pose (a loading-dock prim if the stage has one,
  otherwise a configurable `{x,y}`), and finish at an approach pose in
  front of the box's rack face, so the forks point at it.
- Run A* with 8-connectivity on the grid and add a clearance cost, so the route
  stays in the middle of aisles. Then smooth it with line-of-sight shortcutting.
- Report "no safe path" honestly, and draw the blocking region if that's the
  case.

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
| R2 | Memory and time for the full scene. The loader keeps the layers in memory until `takeScene()`, and the viewer's own cap is 768 MiB of layers. | Measure first (Milestone 0). If it's too big, compose per `SubLayers/*` file and merge the results, or skip mesh reading and use authored `extent`s. Choose `--memory-mb` from the measurement. |
| R3 | Does `UsdScene.meta()` expose world transforms and physics for *instanced* payloads in enough detail for the AABBs? | Check in Milestone 0. The fallback is mesh positions per instance. |
| R4 | The closure manifest could be wrong if variants select other layers. | `addLayer` already ignores unselected variants. Keep `data-full` as the escape hatch. |
| R5 | A box's mass comes from the CSV, not the stage, if `MassAPI` isn't authored. | Prefer `MassAPI`, fall back to the CSV, and record `mass_source` in the output. |
| R6 | The license of the WASM's Rust dependencies. | Ship `THIRD_PARTY_LICENSES` unchanged, next to the MIT `LICENSE`. |
| Q1 | Where does the forklift start? | Pick a dock or loading-zone prim from `SubLayers/loading_zone_physics.usd`. Confirm once we can see the map. |
| Q2 | What counts as a "box"? | `label ∈ {Box, Cardboard Box}` plus asset names matching `box|case|carton`. We'll print the rule in the output. |

## Milestones

0. **Spike (½ day):** build sugarbun from PR #47 and, in SugarBun, load the WASM, compose the root stage from a
   local download and print the `meta()` keys, prim count, memory peak and
   time. Also write a test PNG to `out/`. This settles R1–R3.
1. **Data:** `make manifest`, `make data`, `make verify`, plus `.gitignore` for
   `data/` and `out/`.
2. **bin/:** the bundle, the licenses and the credits README.
3. **lib/ + stock-list.**
4. **heaviest-box** (map + close-up PNGs).
5. **forklift-path.**
6. **The agent skill and the README.** Then do a dry run with GrokBot from a
   fresh clone.
7. **Pre-release:** switch to the released SugarBun binary, re-pin all three
   versions, and regenerate the blog images.
