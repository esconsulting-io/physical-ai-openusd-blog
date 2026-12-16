#!/usr/bin/env python3
"""Download the pinned SugarBun CLI and verify its sha256.

Stdlib only. `make sugarbun` runs this. The binary is installed at
`.cache/sugarbun-<version>/sugarbun`.

v0.1.0-rc.4 is a prerelease, so the URL is the tag rather than GitHub's
/releases/latest (that endpoint skips prereleases). Each tarball unpacks to a
folder named after the archive, with `sugarbun` at the top of that folder.

Supported: Apple silicon macOS, Linux x86_64, Linux arm64.
Intel Macs are not supported. Linux binaries need libjavascriptcoregtk-6.0-1
and glibc 2.39 or newer (Ubuntu 24.04 or Debian 13).
"""

from __future__ import annotations

import hashlib
import os
import shutil
import sys
import tarfile
import tempfile
import urllib.error
import urllib.request
from pathlib import Path
from typing import NoReturn

ROOT = Path(__file__).resolve().parents[1]
VERSION = "0.1.0-rc.4"
TAG = f"v{VERSION}"
RELEASE_BASE = f"https://github.com/esconsulting-io/sugarbun/releases/download/{TAG}"
DEST = ROOT / ".cache" / f"sugarbun-{VERSION}" / "sugarbun"
USER_AGENT = "physical-ai-openusd-blog-sugarbun/1.0"

# sha256 of the release tarball for each target triple.
ASSETS: dict[str, str] = {
    "aarch64-apple-darwin": "4ff699ad55a9029ec0027b6453500bd6422db35d3922eb6aaf4cef148344409a",
    "aarch64-unknown-linux-gnu": "99355b70fca7eb0b4242f1bf8ecb8fd6764dfe3ee25af2436e8b93f3bd6c7f0c",
    "x86_64-unknown-linux-gnu": "41d514ccd98e756e21c0c26e251183f50f6a58fb9006bfd8e7400ac02f7aa46e",
}

# uname sysname/machine -> release triple. Apple silicon reports arm64.
TRIPLES: dict[tuple[str, str], str] = {
    ("Darwin", "arm64"): "aarch64-apple-darwin",
    ("Darwin", "aarch64"): "aarch64-apple-darwin",
    ("Linux", "x86_64"): "x86_64-unknown-linux-gnu",
    ("Linux", "aarch64"): "aarch64-unknown-linux-gnu",
    ("Linux", "arm64"): "aarch64-unknown-linux-gnu",
}


def eprint(message: str) -> None:
    print(message, file=sys.stderr)


def die(message: str) -> NoReturn:
    eprint(message)
    raise SystemExit(1)


def triple_for(sysname: str, machine: str) -> str:
    """Pick the release triple for a `uname` sysname and machine."""
    triple = TRIPLES.get((sysname, machine))
    if triple is not None:
        return triple
    if sysname == "Darwin" and machine in {"x86_64", "i386"}:
        die(
            "SugarBun does not support Intel Macs. "
            f"v{VERSION} is published for Apple silicon Macs and Linux x86_64/arm64 only."
        )
    die(
        f"SugarBun v{VERSION} does not support {sysname} {machine}. "
        "Supported platforms are Apple silicon Macs and Linux x86_64/arm64. "
        "Intel Macs are not supported."
    )


def detect_triple() -> str:
    uname = os.uname()
    return triple_for(uname.sysname, uname.machine)


def asset_name(triple: str) -> str:
    return f"sugarbun-{VERSION}-{triple}.tar.gz"


def member_name(triple: str) -> str:
    return f"sugarbun-{VERSION}-{triple}/sugarbun"


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def check_sha256(path: Path, expected: str) -> None:
    """Exit if `path` does not match `expected`. Does not install anything."""
    actual = sha256_file(path)
    if actual != expected.lower():
        die(
            f"checksum mismatch for {path.name}\n"
            f"  expected {expected}\n"
            f"  actual   {actual}\n"
            "The download was discarded and SugarBun was not installed."
        )


def download(url: str, dest: Path, retries: int = 4) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    last_error: Exception | None = None
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=120) as resp, dest.open("wb") as out:
                shutil.copyfileobj(resp, out, length=1024 * 1024)
            return
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            last_error = exc
            dest.unlink(missing_ok=True)
            if attempt == retries:
                break
    die(f"download failed for {url}: {last_error}")


def install_from_archive(archive: Path, triple: str, dest: Path) -> None:
    name = member_name(triple)
    with tarfile.open(archive, "r:gz") as tar:
        try:
            member = tar.getmember(name)
        except KeyError:
            shown = ", ".join(tar.getnames()[:20])
            die(f"{archive.name} does not contain {name}. Archive members: {shown}")
        if not member.isfile() or member.name != name:
            die(f"{name} is not a regular file in {archive.name}")
        extracted = tar.extractfile(member)
        if extracted is None:
            die(f"could not read {name} from {archive.name}")
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_name(dest.name + ".tmp")
        try:
            with extracted, tmp.open("wb") as out:
                shutil.copyfileobj(extracted, out, length=1024 * 1024)
            os.chmod(tmp, 0o755)
            os.replace(tmp, dest)
        except Exception:
            tmp.unlink(missing_ok=True)
            raise


def main() -> int:
    triple = detect_triple()
    name = asset_name(triple)
    expected = ASSETS[triple]
    url = f"{RELEASE_BASE}/{name}"
    print(f"downloading {name}")
    with tempfile.TemporaryDirectory(prefix="sugarbun-") as tmpdir:
        archive = Path(tmpdir) / name
        download(url, archive)
        print(f"checking sha256 {expected}")
        check_sha256(archive, expected)
        install_from_archive(archive, triple, DEST)
    print(f"installed {DEST.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
