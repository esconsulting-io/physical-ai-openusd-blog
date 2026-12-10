#!/bin/sh
# Download one dataset file with curl, resumably. Used by `make data`.
# Usage: fetch-one.sh <path relative to the dataset root>
# Needs HF_BASE and DATA in the environment (the Makefile sets them).
set -eu
rel=$1
dest="$DATA/$rel"
[ -s "$dest" ] && exit 0
url="$HF_BASE/$(printf '%s' "$rel" | sed -e 's/%/%25/g' -e 's/ /%20/g' -e 's/#/%23/g' -e 's/?/%3F/g')"
mkdir -p "$(dirname "$dest")"
if curl -fsSL --retry 4 --retry-delay 2 -o "$dest.part" "$url"; then
  mv "$dest.part" "$dest"
else
  rm -f "$dest.part"
  echo "failed: $rel" >&2
  exit 1
fi
