# Agent guide

You are working in a repo that gives you eyes on a 3D OpenUSD warehouse
(NVIDIA PhysicalAI SimReady Warehouse 01). You answer questions about the
scene by writing small TypeScript tools and running them in SugarBun, a
sandboxed JavaScript runtime.

**Read the skill first:** [`.agents/skills/sugarbun-executor/SKILL.md`](.agents/skills/sugarbun-executor/SKILL.md).

## Setup

```bash
make doctor
```

If it fails: `make sugarbun` downloads the released SugarBun,
`python3 tools/download_data.py scene` downloads the scene (about 3.4 GB),
and `make index` builds the cached index the tools read.

## Rules

- Run scene code with SugarBun, not Node or Python. Grant only what a run
  needs: `--allow-read` on the folders it reads, `--allow-write=out`.
- Write outputs to `out/`. Scratch files go in `out/scratch/` (not committed
  unless the user asks).
- Prefer the cached index (`out/cache/warehouse-index.json`, via
  `loadIndex()` in `lib/index.js`) over recomposing the stage: it loads in
  seconds instead of minutes. Only compose the stage when you need mesh
  geometry, and then stream meshes (see `scripts/snapshot.ts`).
- Look at the PNGs you make before you report them.
- Masses come from the dataset's CSV catalog. Say so when you quote them.
- Never commit `data/warehouse/` (CC-BY-4.0 dataset) or `out/cache/`.
- Do not edit `bin/` (Hugging Face's prebuilt parser).

## Layout

| Path | What |
|---|---|
| `Makefile` | SugarBun download and every tool run with its grants |
| `tools/download_data.py` | stdlib-only dataset downloader (`scene` / `catalog` / `full`) |
| `scripts/` | the sample tools: `build-index`, `stock-list`, `heaviest-box`, `forklift-route`, `snapshot` |
| `lib/` | shared code: stage loading, catalog, index, planner, drawing, PNG |
| `bin/` | Hugging Face usd-web-viewer WASM and glue |
| `data/manifest.txt` | the USD files `download_data.py scene` fetches |
| `out/` | outputs (committed), `out/cache/` (not committed) |
| `docs/wasm-memory.md` | how memory is spent, and how to keep 3D work under the limit |
