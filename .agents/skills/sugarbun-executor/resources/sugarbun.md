# SugarBun cheat sheet

The version this repo pins: [SugarBun v0.1.0-rc.4](https://github.com/esconsulting-io/sugarbun/releases/tag/v0.1.0-rc.4).
`make sugarbun` downloads it to `.cache/sugarbun-0.1.0-rc.4/sugarbun` and checks
its sha256. `sugarbun help topics` has the full offline docs.

## Running a tool

```bash
sugarbun run FILE.ts [--args JSON] [grants] [limits]
```

- `FILE` exports a default function (or pick one with `--export NAME`).
- `--args` passes one JSON value as the first argument.
- The return value is printed as JSON on stdout. `console.log` goes to stderr.
- Imports are bundled from the project root, found by `package.json`. Imports
  outside it fail.
- `import.meta.url` is `sugarbun:bundle`, so build paths from the repo root
  (`out/...`, `data/warehouse/...`), not from the module.

## Grants (start empty)

| Flag | Gives |
|---|---|
| `--allow-read=a,b` | `readText` / `readBytes` below these paths; no listing |
| `--allow-write=out` | `writeText`, `writeBytes`, `appendText`, `mkdir`, `remove`, `rename` below `out/`; the folder must exist |
| `--allow-net=HOST` | `fetch` to that exact HTTPS host |
| `--allow-env=NAME` | `sugarbun.env.get(NAME)` |
| `--ca-cert=PEM` | trust an extra CA (corporate proxies) |

Write grants refuse `/`, your home folder, system folders and parents of the
working directory. Up to 1024 write operations per run.

## Limits

| Flag | Default | This repo |
|---|---|---|
| `--memory-mb` | 128 | 4096 (index tools), 8192 (scene tools) |
| `--timeout-s` | 30 | 900 |
| `--max-body-mb` (also each file read) | 1 | 64 (index), 256 (scene) |
| `--max-write-mb` (total per run) | 16 | 64 |
| `--max-stdout-bytes` | 1048576 | default |
| `--cpu` | 1 | default |

Exit code 4 means the result exceeded `--max-stdout-bytes`.

## API

```ts
sugarbun.readText(path): string
sugarbun.readBytes(path): Uint8Array
sugarbun.writeText(path, text, { mode: "overwrite" })   // default mode "create" fails if it exists
sugarbun.writeBytes(path, bytes, { mode: "overwrite" })
sugarbun.mkdir(path, { recursive: true })
sugarbun.appendText(path, text)
sugarbun.remove(path, { recursive?: boolean })
sugarbun.rename(from, to, { overwrite?: boolean })
sugarbun.env.get(name)
fetch(url)   // with --allow-net
WebAssembly  // used for the USD parser
```

`lib/util.js` wraps the write calls (`writeJson`, `writeText`, `writeFile`)
with overwrite mode and parent-folder creation.

There is no compression API, image library or canvas: `lib/png.js` encodes
PNGs and `lib/raster.js` draws in plain JS.
