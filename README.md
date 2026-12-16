# Giving a coding agent eyes on a 3D warehouse

This repo lets a coding agent (GrokBot, OpenCode, Claude Code, or any agent
that can run shell commands) answer questions about a real 3D OpenUSD scene:
NVIDIA's [PhysicalAI SimReady Warehouse 01](https://huggingface.co/datasets/nvidia/PhysicalAI-SimReady-Warehouse-01).

The agent writes small TypeScript tools and runs them in
[SugarBun](https://github.com/esconsulting-io/sugarbun), a sandboxed JavaScript
runtime. Each run can read only the folders it is granted and write only to
`out/`. The USD parsing is done by Hugging Face's
[usd-web-viewer](https://github.com/huggingface/huggingface.js/tree/main/packages/usd-web-viewer)
WebAssembly module, bundled in [`bin/`](bin/README.md). Dataset download uses
Python's standard library only—no pip packages, no USD install, and no
Hugging Face CLI.

## What it produces

All of these are committed in [`out/`](out/), so you can see them without
running anything.

**A safe route for a forklift to fetch the heaviest box and take it to the dock**,
with the routes it discarded: other forklifts and boxes, a longer alternative,
a route that ignored the safety margin, and blocked trips.

![Forklift route](out/forklift-route.png)

**The heaviest box**: four 50 kg `sm_largecardboardboxe_a03` boxes tie, all on
racks 1.31 m up. A floor map, and a 3D close-up rendered from the USD meshes:

| Map | Close-up |
|---|---|
| ![Warehouse map](out/warehouse-map.png) | ![Heaviest box](out/heaviest-box.png) |

**A picture of the whole scene from any camera**: all 27,389 mesh instances,
154 M triangles, rendered in plain JavaScript in about a minute
(`make snapshot`, camera via `ARGS`).

![Snapshot](out/snapshot.png)

**A stock list**: 5,685 boxes of 134 types, 8,331.7 kg in all
([`out/stock-list.md`](out/stock-list.md), plus CSV and JSON, and every box in
[`out/stock-boxes.csv`](out/stock-boxes.csv)).

## Quick start

You need `git`, `python3` (stdlib only), and `make`. No Rust toolchain is needed.

```bash
git clone https://github.com/esconsulting-io/physical-ai-openusd-blog.git
```

```bash
cd physical-ai-openusd-blog
```

```bash
make sugarbun
```

```bash
python3 tools/download_data.py scene
```

```bash
make all
```

- `make sugarbun` downloads the released
  [SugarBun v0.1.0-rc.4](https://github.com/esconsulting-io/sugarbun/releases/tag/v0.1.0-rc.4)
  for Apple silicon Macs or Linux x86_64/arm64 and checks its sha256. No Rust
  toolchain is needed. If you already have sugarbun 0.1.0-rc.4, skip this or
  pass `SUGARBUN=/path/to/sugarbun`.
- Linux binaries need `libjavascriptcoregtk-6.0-1` and glibc 2.39 or newer
  (Ubuntu 24.04 or Debian 13). Intel Macs are not supported.
- `python3 tools/download_data.py scene` downloads the 960 USD files the scene
  needs (about 3.4 GB), listed in [`data/manifest.txt`](data/manifest.txt).
  Use `catalog` for only the asset CSV, `full` for all 8,804 files (14.4 GB),
  or `verify` / `clean` as needed. No Hugging Face CLI and no pip packages.
- `make all` composes the stage once into a cached floor index
  (`out/cache/`, about 2 minutes), then writes everything in `out/`
  (a few more minutes).

`make help` lists every SugarBun target, and `make doctor` checks your setup.
`python3 tools/download_data.py -h` lists download options.

## Using it with a coding agent

Open the repo in your agent and ask it questions about the warehouse. The
agent instructions are in [`AGENTS.md`](AGENTS.md) and the SugarBun skill is in
[`.agents/skills/sugarbun-executor/`](.agents/skills/sugarbun-executor/SKILL.md).

- **GrokBot / OpenCode:** both read `AGENTS.md`. Point the agent at the skill if
  it does not load `.agents/skills/` on its own.
- **Claude Code:** reads `CLAUDE.md`, which points to `AGENTS.md`.

Prompts to try:

- "What's the heaviest box in the warehouse, and where is it?"
- "Which forklift is closest to the Sorting Area? Draw it on the map."
- "Plan the forklift route again with a 0.8 m margin when loaded."
- "How many pallets are in the Loading Zone, and how much do they weigh?"
- "How many alarm clocks are in the warehouse, and in which zones? Draw them on the map."

## How it works

```
data/warehouse/*.usd ──► scripts/build-index.ts ──► out/cache/warehouse-index.json
   (HF WASM composes the stage in SugarBun)          (assets, masses, floor grid)
                                                          │
            ┌─────────────────────┬───────────────────────┼─────────────────────┐
     stock-list.ts         heaviest-box.ts         forklift-route.ts      your new tool
```

- `lib/stage.js` feeds layer bytes to the WASM loader and composes the stage
  (27,389 mesh instances, 1,812 layer loads, about 2.3 GB of WASM memory).
- `lib/index.js` joins each placed asset to the dataset CSV for its label and
  mass, and rasterizes the scene to a 10 cm floor grid of obstacles and heights.
- `lib/planner.js` and `lib/trip.js` plan forklift routes on that grid with a
  clearance map, so each route keeps a safety margin around the truck.
- `lib/png.js`, `lib/raster.js`, `lib/map.js` and `lib/render3d.js` draw maps
  and 3D renders in plain JavaScript and write compressed PNGs.
- Meshes are read from WASM memory without copying and drawn one at a time,
  so a full-scene render fits in the same memory as composing the stage
  (about 3.6 GB). [`docs/wasm-memory.md`](docs/wasm-memory.md) has the
  measurements and the upstream changes that would lower it further.

Each run states its own sandbox: for example `make route` runs
`sugarbun run scripts/forklift-route.ts --allow-read=out/cache --allow-write=out`
with raised memory and time limits. See the [`Makefile`](Makefile).

Masses are the catalog masses from the dataset's CSV. The route planner's
safety margins and speeds are illustrative defaults (`lib/trip.js`), not
measured values.

## Credits and licences

- **Dataset:** [NVIDIA PhysicalAI-SimReady-Warehouse-01](https://huggingface.co/datasets/nvidia/PhysicalAI-SimReady-Warehouse-01),
  CC-BY-4.0. It is downloaded, never committed. The images in `out/` are
  derived from it.
- **USD parser:** Hugging Face [usd-web-viewer](https://github.com/huggingface/huggingface.js/tree/main/packages/usd-web-viewer)
  0.2.2, MIT. See [`bin/README.md`](bin/README.md).
- **Font:** [Inter](https://rsms.me/inter/), SIL Open Font License, baked into
  `lib/font-data.js` ([`lib/fonts/OFL.txt`](lib/fonts/OFL.txt)).
- **Runtime:** [SugarBun](https://github.com/esconsulting-io/sugarbun).
- Everything else in this repo: see [`LICENSE`](LICENSE).

### Orion MCP integration

`mcp_server.py` exposes `make_highlight_boxes` for a single batch of up to 20
world-space boxes. Coordinates are source USD metres: X/Y on the floor, Z up.
Each box uses the same `make_highlight_box` calculation and rejects non-finite
coordinates. This keeps one transport call per selection rather than per object.

The server invokes the SugarBun CLI directly; the optional native Python binding
is not required. Set `SUGARBUN` to a compatible CLI. `execute_js(read_index=False)`
executes queries on caller-supplied captured records without runtime read grants.
Arguments are bundled through a temporary entry module instead of command-line
arguments, so a full warehouse index does not exceed the OS argument limit. Both
temporary modules are removed after execution, and cancellation kills the worker.
Write-enabled examples still require the newer CLI with write-grant support.

Orion supplies its **adapted displayed index**, validates selected IDs, converts
coordinates at its host boundary and checks the returned bounds. It intentionally
does not overlay original-stage placements that the adapted layout removed.
