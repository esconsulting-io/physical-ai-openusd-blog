#!/usr/bin/env python3
"""Download the NVIDIA PhysicalAI SimReady Warehouse 01 dataset.

Stdlib only (no pip). Resume-friendly: existing non-empty files are skipped.

Examples:
  python3 tools/download_data.py scene          # ~3.4 GB scene files
  python3 tools/download_data.py catalog        # CSV + README only
  python3 tools/download_data.py full           # all 8,804 files (~14.4 GB)
  python3 tools/download_data.py verify
  python3 tools/download_data.py clean
"""

from __future__ import annotations

import argparse
import shutil
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_REPO = "nvidia/PhysicalAI-SimReady-Warehouse-01"
DEFAULT_REV = "c7fe115cb79c7ddbd0532630d7768b5736b0ecc4"
CSV_NAME = "physical_ai_simready_warehouse_01.csv"
CATALOG_PATHS = (CSV_NAME, "README.md")
USER_AGENT = "physical-ai-openusd-blog-download/1.0"


def hf_base(repo: str, rev: str) -> str:
    return f"https://huggingface.co/datasets/{repo}/resolve/{rev}"


def read_manifest(path: Path) -> list[str]:
    lines: list[str] = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        lines.append(line)
    return lines


def file_url(base: str, rel: str) -> str:
    # Encode each path segment so spaces and reserved chars survive; keep '/'.
    encoded = "/".join(urllib.parse.quote(part, safe="") for part in rel.split("/"))
    return f"{base}/{encoded}"


def download_one(
    base: str,
    data_dir: Path,
    rel: str,
    *,
    retries: int = 4,
    retry_delay: float = 2.0,
) -> str:
    """Download one relative path. Returns 'ok', 'skip', or raises."""
    dest = data_dir / rel
    if dest.is_file() and dest.stat().st_size > 0:
        return "skip"

    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    url = file_url(base, rel)
    last_error: Exception | None = None

    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=120) as resp, part.open("wb") as out:
                shutil.copyfileobj(resp, out, length=1024 * 1024)
            part.replace(dest)
            return "ok"
        except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, OSError) as exc:
            last_error = exc
            if part.exists():
                part.unlink(missing_ok=True)
            if attempt < retries:
                time.sleep(retry_delay * attempt)

    raise RuntimeError(f"failed: {rel} ({last_error})")


def download_many(
    paths: list[str],
    *,
    base: str,
    data_dir: Path,
    jobs: int,
) -> tuple[int, int, list[str]]:
    downloaded = 0
    skipped = 0
    failures: list[str] = []

    if not paths:
        return downloaded, skipped, failures

    print(f"Downloading {len(paths)} files to {data_dir}/ ({jobs} at a time)...")
    data_dir.mkdir(parents=True, exist_ok=True)

    with ThreadPoolExecutor(max_workers=max(1, jobs)) as pool:
        futures = {
            pool.submit(download_one, base, data_dir, rel): rel for rel in paths
        }
        done = 0
        for future in as_completed(futures):
            rel = futures[future]
            done += 1
            try:
                status = future.result()
                if status == "skip":
                    skipped += 1
                else:
                    downloaded += 1
            except Exception as exc:  # noqa: BLE001 — report and continue
                failures.append(f"{rel}: {exc}")
            if done % 50 == 0 or done == len(paths):
                print(
                    f"  {done}/{len(paths)} "
                    f"(new={downloaded}, skipped={skipped}, failed={len(failures)})"
                )

    return downloaded, skipped, failures


def cmd_catalog(args: argparse.Namespace) -> int:
    base = hf_base(args.repo, args.rev)
    data_dir = Path(args.data)
    downloaded, skipped, failures = download_many(
        list(CATALOG_PATHS), base=base, data_dir=data_dir, jobs=args.jobs
    )
    return report(downloaded, skipped, failures)


def cmd_scene(args: argparse.Namespace) -> int:
    base = hf_base(args.repo, args.rev)
    data_dir = Path(args.data)
    paths = list(CATALOG_PATHS) + read_manifest(ROOT / "data" / "manifest.txt")
    # Keep order but drop duplicates (catalog may also appear in a full manifest).
    seen: set[str] = set()
    unique: list[str] = []
    for path in paths:
        if path not in seen:
            seen.add(path)
            unique.append(path)
    downloaded, skipped, failures = download_many(
        unique, base=base, data_dir=data_dir, jobs=args.jobs
    )
    code = report(downloaded, skipped, failures)
    if code != 0:
        return code
    return cmd_verify(args)


def cmd_full(args: argparse.Namespace) -> int:
    base = hf_base(args.repo, args.rev)
    data_dir = Path(args.data)
    paths = read_manifest(ROOT / "data" / "manifest-full.txt")
    downloaded, skipped, failures = download_many(
        paths, base=base, data_dir=data_dir, jobs=args.jobs
    )
    return report(downloaded, skipped, failures)


def cmd_verify(args: argparse.Namespace) -> int:
    data_dir = Path(args.data)
    missing = [
        rel
        for rel in read_manifest(ROOT / "data" / "manifest.txt")
        if not ((data_dir / rel).is_file() and (data_dir / rel).stat().st_size > 0)
    ]
    # Catalog CSV is required by the index tools even though it is outside the USD closure.
    csv_path = data_dir / CSV_NAME
    if not (csv_path.is_file() and csv_path.stat().st_size > 0):
        missing.insert(0, CSV_NAME)

    if missing:
        for rel in missing[:20]:
            print(rel)
        if len(missing) > 20:
            print(f"... and {len(missing) - 20} more")
        print(f"missing {len(missing)} files: run python3 tools/download_data.py scene")
        return 1

    scene_count = len(read_manifest(ROOT / "data" / "manifest.txt"))
    print(f"ok: all {scene_count} scene files present in {data_dir}/")
    return 0


def cmd_clean(args: argparse.Namespace) -> int:
    data_dir = Path(args.data)
    if data_dir.exists():
        shutil.rmtree(data_dir)
        print(f"removed {data_dir}/")
    else:
        print(f"{data_dir}/ already absent")
    return 0


def report(downloaded: int, skipped: int, failures: list[str]) -> int:
    print(f"done: downloaded={downloaded}, skipped={skipped}, failed={len(failures)}")
    for item in failures[:20]:
        print(item, file=sys.stderr)
    if len(failures) > 20:
        print(f"... and {len(failures) - 20} more failures", file=sys.stderr)
    return 1 if failures else 0


def build_parser() -> argparse.ArgumentParser:
    shared = argparse.ArgumentParser(add_help=False)
    shared.add_argument(
        "--data",
        default=str(ROOT / "data" / "warehouse"),
        help="destination directory (default: data/warehouse)",
    )
    shared.add_argument(
        "--jobs",
        type=int,
        default=8,
        help="parallel downloads (default: 8)",
    )
    shared.add_argument(
        "--repo",
        default=DEFAULT_REPO,
        help=f"Hugging Face dataset repo (default: {DEFAULT_REPO})",
    )
    shared.add_argument(
        "--rev",
        default=DEFAULT_REV,
        help=f"dataset revision (default: {DEFAULT_REV})",
    )

    parser = argparse.ArgumentParser(
        description="Download the PhysicalAI SimReady Warehouse 01 dataset (stdlib only).",
        parents=[shared],
    )
    sub = parser.add_subparsers(dest="command", required=True)

    p_catalog = sub.add_parser(
        "catalog",
        parents=[shared],
        help="download the asset CSV and dataset README",
    )
    p_catalog.set_defaults(func=cmd_catalog)

    p_scene = sub.add_parser(
        "scene",
        parents=[shared],
        help="download the scene USD files listed in data/manifest.txt (~3.4 GB)",
    )
    p_scene.set_defaults(func=cmd_scene)

    p_full = sub.add_parser(
        "full",
        parents=[shared],
        help="download every file in data/manifest-full.txt (~14.4 GB)",
    )
    p_full.set_defaults(func=cmd_full)

    p_verify = sub.add_parser(
        "verify",
        parents=[shared],
        help="check that scene files are present",
    )
    p_verify.set_defaults(func=cmd_verify)

    p_clean = sub.add_parser(
        "clean",
        parents=[shared],
        help="delete the downloaded dataset directory",
    )
    p_clean.set_defaults(func=cmd_clean)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.jobs < 1:
        parser.error("--jobs must be >= 1")
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
