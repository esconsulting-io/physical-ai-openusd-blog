---
name: sugarbun-executor
description: Answer questions about the 3D OpenUSD warehouse in this repo (boxes, pallets, forklifts, racks, masses, positions, routes, maps, renders) by writing small TypeScript tools and running them in the SugarBun sandbox. Use for any question about the warehouse scene or for making a new image or report from it.
---

# SugarBun executor: eyes on the OpenUSD warehouse

You can't open the 3D scene in a viewer, so you look at it with code: write a
small TypeScript tool, run it in SugarBun with only the grants it needs, read
the JSON it returns, and look at the PNG it writes.

## 1. Check the setup

```bash
make doctor
```

- SugarBun missing: `make sugarbun` downloads the released v0.1.0-rc.4 binary (or the user sets `SUGARBUN=/path`).
- Data missing: `python3 tools/download_data.py scene` (3.4 GB, a few minutes).
- `out/cache/warehouse-index.json` missing: `make index` (about 2 minutes).

In commands below, `$SUGARBUN` is the binary `make doctor` printed (usually
`.cache/sugarbun-0.1.0-rc.4/sugarbun`).

## 2. Pick the cheapest source of truth

| You need | Use | Run grants | Time |
|---|---|---|---|
| what is where, masses, labels, zones, floor obstacles | the index: `loadIndex()` from `lib/index.js` | `--allow-read=out/cache` | < 1 s |
| one route or a "can it get through" check | the index + `lib/planner.js` / `lib/trip.js` | `--allow-read=out/cache` | seconds to a minute |
| mesh geometry (3D renders, exact shapes) | `composeStage()` + `forEachGeometry()` from `lib/stage.js`, `createRenderer()` from `lib/render3d.js` | `--allow-read=bin,data/warehouse` and `--max-body-mb=256 --memory-mb=8192 --timeout-s=900` | about 1 min |

Start from the index unless you really need triangles. The index is described
in [`resources/scene.md`](resources/scene.md).

**When you do need triangles, stream them.** Read each mesh with
`forEachGeometry` and draw or measure it inside the callback; never collect
meshes into an array first. Inside a hot loop, allocate nothing per vertex or
per triangle (no `[x, y, z]` arrays, no `new Float64Array` per instance).
Composing costs about 2.7 GB; a full-scene render done this way adds almost
nothing. Done the other way it needs 8–11 GB. See `docs/wasm-memory.md`.

## 3. Write the tool

Put one-off tools in `out/scratch/` (gitignored). A tool is a module with a
default-export function; its JSON-serializable return value is printed on
stdout. Copy [`resources/example-tool.ts`](resources/example-tool.ts) to
`out/scratch/count-kinds.ts` to start.

```ts
import { loadIndex, centerOf } from "../../lib/index.js";

export default function (args: { kind?: string } = {}) {
  const index = loadIndex();
  const kind = args.kind ?? "forklift";
  const hits = index.assets.filter((a) => a.kind === kind);
  const byZone: Record<string, number> = {};
  for (const a of hits) byZone[a.zone] = (byZone[a.zone] ?? 0) + 1;
  return {
    kind,
    count: hits.length,
    byZone,
    sample: hits.slice(0, 3).map((a) => ({ path: a.path, mass: a.mass, at: centerOf(a) })),
  };
}
```

Keep the return value small (default stdout cap is 1 MB). Write large tables
or images to `out/` with `writeJson`, `writeText` or `writeFile` from
`lib/util.js` and return their paths.

## 4. Run it with the smallest grants

```bash
$SUGARBUN run out/scratch/count-kinds.ts --allow-read=out/cache --allow-write=out --max-body-mb=64 --memory-mb=4096 --args '{"kind":"pallet"}'
```

- `--allow-read=PATHS` and `--allow-write=out` are the only file access. There
  is no directory listing, so read paths you already know.
- `--max-body-mb` also caps each file read: 64 for the index, 256 for the scene.
- Raise `--memory-mb`, `--timeout-s` and `--max-write-mb` as needed (the
  defaults are 128 MB, 30 s and 16 MB). The Makefile uses up to 8192 MB and 900 s.
- No network unless you add `--allow-net=HOST`.

Full flag and API list: [`resources/sugarbun.md`](resources/sugarbun.md).

## 5. Look before you report

Open every PNG you made and check it shows what you claim. Quote numbers from
the tool's JSON, say masses are catalog masses from the dataset CSV, and give
prim paths for anything the user may want to find in the scene.

If a tool is worth keeping, move it to `scripts/`, fix its import paths
(`../lib/...`), add a Makefile target with its grants, and commit its output.

## Worked examples in this repo

| Script | Question it answers | Make target |
|---|---|---|
| `scripts/build-index.ts` | compose the stage, build the cached index | `make index` |
| `scripts/stock-list.ts` | what boxes are stocked, by type and zone? | `make stock` |
| `scripts/heaviest-box.ts` | which box is heaviest? map + 3D close-up | `make heaviest` |
| `scripts/forklift-route.ts` | safe route to fetch it to the dock, with discarded routes | `make route` |
| `scripts/snapshot.ts` | a 3D picture of the whole scene from any camera | `make snapshot` |

Pass script arguments through make with `ARGS`, for example
`make route ARGS='{"marginLoaded":0.8}'`.
