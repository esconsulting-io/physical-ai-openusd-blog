#!/usr/bin/env python3
"""FastMCP server for executing sandboxed JavaScript/TypeScript tools against the OpenUSD warehouse via SugarBun."""

from __future__ import annotations

import asyncio
import json
import os
from pathlib import Path
import shutil
import signal
from typing import Any
import uuid

from fastmcp import FastMCP

REPO_ROOT = Path(__file__).resolve().parent
SCRATCH_DIR = REPO_ROOT / "out" / "scratch"
INDEX_FILE = REPO_ROOT / "out" / "cache" / "warehouse-index.json"

mcp = FastMCP(
    name="openusd-warehouse",
    instructions=(
        "Execute sandboxed JavaScript/TypeScript tools against the NVIDIA PhysicalAI "
        "SimReady Warehouse 01 OpenUSD scene using SugarBun. Call `get_js_examples` first "
        "to see the available helpers (`lib/index.js`, `lib/trip.js`, `lib/stage.js`) and "
        "the Orion highlight JSON shape, then call `execute_js` to run your JS tool."
    ),
)


def _resolve_cli() -> str | None:
    """Resolve the sugarbun CLI.

    Prefer SUGARBUN, then the downloaded v0.1.0-rc.4 binary, then a leftover
    source build, then sugarbun on PATH.
    """
    env_cli = os.environ.get("SUGARBUN")
    if env_cli and Path(env_cli).is_file():
        return env_cli
    candidates = (
        REPO_ROOT / ".cache" / "sugarbun-0.1.0-rc.4" / "sugarbun",
        REPO_ROOT / ".cache" / "sugarbun" / "target" / "release" / "sugarbun",
    )
    for local_cli in candidates:
        if local_cli.is_file():
            return str(local_cli)
    return shutil.which("sugarbun")


ORION_HIGHLIGHT_SCHEMA = {
    "description": (
        "Return this JSON shape from `execute_js` when answering a spatial question "
        "so Orion can highlight the matching OpenUSD prims on screen."
    ),
    "shape": {
        "question": "string - the user's question",
        "answer": "string - concise human-readable answer",
        "massSource": "string (optional) - e.g. 'dataset CSV catalog (physical_ai_simready_warehouse_01.csv)'",
        "highlights": [
            {
                "id": "string - short badge label, e.g. 'B1'",
                "primPath": "string - OpenUSD prim path, e.g. '/World/Loading_Zone/...'",
                "label": "string - display label, e.g. 'Cardboard Box (50 kg)'",
                "asset": "string - catalog asset name",
                "zone": "string - warehouse zone name",
                "massKg": "number | null - mass in kg",
                "center": "[x, y, z] - world-space center in meters",
                "size": "[dx, dy, dz] - world-space dimensions in meters",
                "aabb": "[minX, minY, minZ, maxX, maxY, maxZ] - world-space bounding box",
                "color": "string - hex highlight color, e.g. '#ff3b30' for primary, '#ff9500' for secondary",
                "primary": "boolean - true for the primary highlight target",
            }
        ],
        "camera": {
            "target": "[x, y, z] - world-space look-at point (usually primary highlight center)",
            "position": "[x, y, z] - suggested camera position offset from target",
        },
    },
}

JS_EXAMPLES: dict[str, dict[str, Any]] = {
    "heaviest_box": {
        "description": (
            "Find the heaviest box(es) in the OpenUSD warehouse and return the Orion "
            "highlight JSON shape. Uses `out/cache/warehouse-index.json` when present, "
            "or falls back to `out/heaviest-box.json`."
        ),
        "allow_scene": False,
        "code": """import { loadIndex, centerOf } from "../../lib/index.js";
import { heaviestBoxes, planTrips } from "../../lib/trip.js";
import { round } from "../../lib/util.js";

export default function (args: { question?: string } = {}) {
  const question = args.question ?? "What is the heaviest box?";

  // Fast path: live query against the composed OpenUSD warehouse index
  try {
    const index = loadIndex();
    const heaviest = heaviestBoxes(index);
    const plan = planTrips(index);
    const winnerPath = plan.winner?.box ?? heaviest[0]?.path;

    const highlights = heaviest.map((b: any, i: number) => {
      const center = centerOf(b).map((v: number) => round(v));
      const size = [0, 1, 2].map((k) => round(b.aabb[k + 3] - b.aabb[k]));
      const primary = b.path === winnerPath;
      return {
        id: `B${i + 1}`,
        primPath: b.path,
        label: `${b.label} (${b.mass} kg)`,
        asset: b.name,
        zone: b.zone,
        massKg: b.mass,
        center,
        size,
        aabb: b.aabb.map((v: number) => round(v)),
        color: primary ? "#ff3b30" : "#ff9500",
        primary,
      };
    });

    const primary = highlights.find((h: any) => h.primary) ?? highlights[0];
    return {
      question,
      answer: `${primary.asset.replace(/_physics$/, "")}, ${primary.massKg} kg (catalog mass). ` +
        `${highlights.length} placed boxes tie for heaviest.`,
      massSource: "dataset CSV catalog (physical_ai_simready_warehouse_01.csv)",
      highlights,
      camera: primary
        ? {
            target: primary.center,
            position: [
              round(primary.center[0] + 4),
              round(primary.center[1] - 4),
              round(primary.center[2] + 3),
            ],
          }
        : null,
    };
  } catch {
    // Fallback when out/cache/warehouse-index.json has not been built yet
    const precomputed = JSON.parse(sugarbun.readText("out/heaviest-box.json"));
    const winnerPath = precomputed.closeUp?.path ?? precomputed.heaviest[0]?.path;
    const highlights = precomputed.heaviest.map((b: any) => {
      const [cx, cy, cz] = b.center;
      const [dx, dy, dz] = b.size;
      const primary = b.path === winnerPath;
      return {
        id: b.id,
        primPath: b.path,
        label: `${b.label} (${b.mass} kg)`,
        asset: b.asset,
        zone: b.zone,
        massKg: b.mass,
        center: b.center,
        size: b.size,
        aabb: [
          round(cx - dx / 2),
          round(cy - dy / 2),
          round(cz - dz / 2),
          round(cx + dx / 2),
          round(cy + dy / 2),
          round(cz + dz / 2),
        ],
        color: primary ? "#ff3b30" : "#ff9500",
        primary,
      };
    });
    const primary = highlights.find((h: any) => h.primary) ?? highlights[0];
    return {
      question,
      answer: precomputed.answer,
      massSource: precomputed.massSource,
      highlights,
      camera: primary
        ? {
            target: primary.center,
            position: [
              round(primary.center[0] + 4),
              round(primary.center[1] - 4),
              round(primary.center[2] + 3),
            ],
          }
        : null,
    };
  }
}
""",
    },
    "search_assets": {
        "description": (
            "Search placed OpenUSD assets by kind, label substring, or zone, and return them as Orion highlights."
        ),
        "allow_scene": False,
        "code": """import { loadIndex, centerOf } from "../../lib/index.js";
import { round } from "../../lib/util.js";

export default function (args: { kind?: string; query?: string; zone?: string; limit?: number } = {}) {
  const index = loadIndex();
  const q = (args.query ?? "").toLowerCase();
  const hits = index.assets.filter((a: any) => {
    if (args.kind && a.kind !== args.kind) return false;
    if (args.zone && a.zone !== args.zone) return false;
    if (q && !a.label.toLowerCase().includes(q) && !a.name.toLowerCase().includes(q)) return false;
    return true;
  });

  const limit = args.limit ?? 20;
  const highlights = hits.slice(0, limit).map((a: any, i: number) => ({
    id: `A${i + 1}`,
    primPath: a.path,
    label: a.mass != null ? `${a.label} (${a.mass} kg)` : a.label,
    asset: a.name,
    zone: a.zone,
    massKg: a.mass ?? null,
    center: centerOf(a).map((v: number) => round(v)),
    size: [0, 1, 2].map((k) => round(a.aabb[k + 3] - a.aabb[k])),
    aabb: a.aabb.map((v: number) => round(v)),
    color: i === 0 ? "#0a84ff" : "#5ac8fa",
    primary: i === 0,
  }));

  return {
    totalMatches: hits.length,
    returned: highlights.length,
    highlights,
  };
}
""",
    },
    "stage_geometry": {
        "description": (
            "Compose the raw OpenUSD stage via Hugging Face WASM and inspect mesh "
            "instances directly. Requires `allow_scene=True` and takes ~1 minute."
        ),
        "allow_scene": True,
        "code": """import { composeStage } from "../../lib/stage.js";
import { ROOT_LAYER } from "../../lib/index.js";

export default function (args: { prefix?: string } = {}) {
  const { meta, stats } = composeStage(ROOT_LAYER, { dataDir: "data/warehouse" });
  const prefix = args.prefix ?? "/World";
  const matching = meta.instances.filter((inst: any) => inst.path.startsWith(prefix));
  return {
    seconds: stats.seconds,
    totalInstances: meta.instances.length,
    matchingCount: matching.length,
    samplePaths: matching.slice(0, 10).map((inst: any) => inst.path),
  };
}
""",
    },
}


@mcp.tool
def get_js_examples(topic: str = "all") -> dict[str, Any]:
    """Get example JavaScript/TypeScript tools and the Orion highlight JSON contract.

    Args:
        topic: One of "all", "heaviest_box", "search_assets", "stage_geometry".
    """
    if topic != "all" and topic in JS_EXAMPLES:
        return {
            "orionHighlightSchema": ORION_HIGHLIGHT_SCHEMA,
            "example": JS_EXAMPLES[topic],
            "importNote": (
                "Code passed to `execute_js` runs from `out/scratch/`, so import repo "
                "helpers from `../../lib/index.js`, `../../lib/trip.js`, `../../lib/stage.js`, "
                "and `../../lib/util.js`. Export a `default` function receiving `args`."
            ),
        }

    return {
        "orionHighlightSchema": ORION_HIGHLIGHT_SCHEMA,
        "examples": JS_EXAMPLES,
        "importNote": (
            "Code passed to `execute_js` runs from `out/scratch/`, so import repo "
            "helpers from `../../lib/index.js`, `../../lib/trip.js`, `../../lib/stage.js`, "
            "and `../../lib/util.js`. Export a `default` function receiving `args`."
        ),
    }


@mcp.tool
def get_scene_status() -> dict[str, Any]:
    """Check what OpenUSD data, cached index, and precomputed outputs are available."""
    cli = _resolve_cli()
    return {
        "repoRoot": str(REPO_ROOT),
        "sugarbunCli": cli,
        "indexAvailable": INDEX_FILE.is_file(),
        "indexPath": "out/cache/warehouse-index.json",
        "sceneDataDirExists": (REPO_ROOT / "data" / "warehouse").is_dir(),
        "precomputedOutputs": sorted(p.name for p in (REPO_ROOT / "out").glob("*.json") if p.is_file()),
        "scripts": sorted(p.name for p in (REPO_ROOT / "scripts").glob("*.ts") if p.is_file()),
    }


@mcp.tool
async def execute_js(
    code: str,
    args: dict[str, Any] | None = None,
    allow_scene: bool = False,
    allow_write: bool = False,
    timeout_s: float = 120.0,
    memory_mb: int = 4096,
    read_index: bool = True,
) -> dict[str, Any]:
    """Execute a JavaScript/TypeScript tool in the SugarBun sandbox against the OpenUSD warehouse.

    The module must export a `default` function (`export default function (args = {}) { ... }`)
    that returns a JSON-serializable value (such as the Orion highlight JSON shape).

    Args:
        code: TypeScript or JavaScript source code with a default export function.
        args: Optional JSON-serializable dict passed as the argument to the default export.
        allow_scene: Grant read access to `bin/` and `data/warehouse/` for raw OpenUSD WASM stage composition.
        allow_write: Grant write access to `out/` (e.g. for writing PNGs or JSON files).
        timeout_s: Execution timeout in seconds (default 120).
        memory_mb: Sandbox memory limit in MiB (default 4096; raised to 8192 when allow_scene=True if lower).
        read_index: Grant access to the repo index/output helpers. False for caller-supplied captured objects.
    """
    SCRATCH_DIR.mkdir(parents=True, exist_ok=True)
    script_path = SCRATCH_DIR / f"_mcp_{uuid.uuid4().hex}.ts"
    script_path.write_text(code, encoding="utf-8")

    allow_read = [p for p in ("out/cache", "out", "lib") if read_index and (REPO_ROOT / p).exists()]
    if allow_scene:
        allow_read.extend(p for p in ("bin", "data/warehouse") if (REPO_ROOT / p).exists())

    cli = _resolve_cli()
    if cli is None:
        script_path.unlink(missing_ok=True)
        raise RuntimeError("Set SUGARBUN to the installed SugarBun CLI")
    entry = script_path.with_suffix(".entry.ts")
    entry.write_text(
        f'import run from "./{script_path.name}"; export default function () {{ return run({json.dumps(args)}); }}',
        encoding="utf-8",
    )
    command = [
        cli,
        "run",
        str(entry),
        f"--memory-mb={max(memory_mb, 8192) if allow_scene else memory_mb}",
        f"--timeout-s={timeout_s}",
        f"--max-body-mb={256 if allow_scene else 64}",
    ]
    if allow_read:
        command.append("--allow-read=" + ",".join(allow_read))
    if allow_write:
        command.extend(["--allow-write=out", "--max-write-mb=64"])
    process = None
    try:
        process = await asyncio.create_subprocess_exec(
            *command,
            cwd=REPO_ROOT,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            start_new_session=True,
        )
        stdout, stderr = await asyncio.wait_for(process.communicate(), timeout_s + 5)
        if process.returncode:
            return {"ok": False, "exitCode": process.returncode, "message": stderr.decode()}
        return {"ok": True, "result": json.loads(stdout), "stderr": stderr.decode() or None}
    finally:
        if process is not None and process.returncode is None:
            os.killpg(process.pid, signal.SIGKILL)
            await process.wait()
        script_path.unlink(missing_ok=True)
        entry.unlink(missing_ok=True)


@mcp.tool
def make_highlight_box(
    center: list[float],
    size: list[float],
    label: str = "Highlight",
    color: str = "#ff3b30",
    primary: bool = True,
    id: str | None = None,
    question: str | None = None,
    answer: str | None = None,
) -> dict[str, Any]:
    """Build a 3D highlight box from world-space coordinates in the Orion highlight shape.

    The returned JSON has the same `highlights` shape as the other OpenUSD tools, so the
    chat can pass it straight to the viewer, which draws the box at `center` with `size`.

    Args:
        center: [x, y, z] world-space center in metres, matching the index: x and y are the floor, z is height.
        size: [dx, dy, dz] box dimensions in metres. Values must be nonnegative, with at least one
            positive extent; planar components retain a zero extent.
        label: Short text shown on the highlight, for example "Heaviest box (50 kg)".
        color: Hex colour for the box, for example "#ff3b30".
        primary: True for the main target of the answer, False for secondary highlights.
        id: Optional short badge label, for example "B1". Defaults to "H1".
        question: Optional question text echoed in the response.
        answer: Optional answer text echoed in the response.
    """
    if len(center) != 3 or len(size) != 3:
        raise ValueError("center and size must each have exactly 3 numbers: [x, y, z]")
    import math

    if any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) for v in [*center, *size]):
        raise ValueError("center and size must contain finite numbers")
    cx, cy, cz = (float(v) for v in center)
    dx, dy, dz = (float(v) for v in size)
    if min(dx, dy, dz) < 0 or max(dx, dy, dz) == 0:
        raise ValueError("size values must be nonnegative and describe a nonempty component")

    half = (dx / 2, dy / 2, dz / 2)
    aabb = [
        round(cx - half[0], 3),
        round(cy - half[1], 3),
        round(cz - half[2], 3),
        round(cx + half[0], 3),
        round(cy + half[1], 3),
        round(cz + half[2], 3),
    ]
    highlight = {
        "id": id or "H1",
        "primPath": None,
        "label": label,
        "asset": None,
        "zone": None,
        "massKg": None,
        "center": [round(cx, 3), round(cy, 3), round(cz, 3)],
        "size": [round(dx, 3), round(dy, 3), round(dz, 3)],
        "aabb": aabb,
        "color": color,
        "primary": primary,
        "shape": "box",
    }
    camera = {
        "target": highlight["center"],
        "position": [
            round(cx + 4, 3),
            round(cy - 4, 3),
            round(cz + 3, 3),
        ],
    }
    return {
        "question": question,
        "answer": answer,
        "highlights": [highlight],
        "camera": camera,
    }


@mcp.tool
def make_highlight_boxes(objects: list[dict[str, Any]]) -> dict[str, Any]:
    """Build a single highlight response for up to 20 exact world-space object bounds. Z is height."""
    if not 1 <= len(objects) <= 20:
        raise ValueError("Choose between 1 and 20 objects")
    results = [make_highlight_box(**item) for item in objects]
    return {"highlights": [r["highlights"][0] for r in results], "camera": results[0]["camera"]}


@mcp.tool
async def eval_js(expression: str, timeout_s: float = 30.0) -> dict[str, Any]:
    """Evaluate a quick standalone JavaScript expression in a sandboxed SugarBun Context."""
    return await execute_js(
        "export default function () { return (" + expression + "); }", timeout_s=timeout_s, memory_mb=128
    )


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="OpenUSD warehouse MCP server")
    parser.add_argument("--transport", choices=["stdio", "http", "sse"], default="http")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--path", default="/mcp")
    cli_args = parser.parse_args()

    if cli_args.transport == "stdio":
        mcp.run(show_banner=False)
    else:
        mcp.run(
            transport=cli_args.transport,
            host=cli_args.host,
            port=cli_args.port,
            path=cli_args.path,
        )
