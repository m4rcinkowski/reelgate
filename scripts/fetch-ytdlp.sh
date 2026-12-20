#!/usr/bin/env bash
set -euo pipefail

OUT_DIR="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/.runtime}"
YTDLP_VERSION="2026.12.12"
YTDLP_URL="https://github.com/yt-dlp/yt-dlp/releases/download/${YTDLP_VERSION}/yt-dlp_linux"
YTDLP_SHA256="57fb976d662123be366065e364f0f4a8924007c2988c7b1ca3b309201333cc7a"
DENO_VERSION="2.9.8"
DENO_URL="https://github.com/denoland/deno/releases/download/v${DENO_VERSION}/deno-x86_64-unknown-linux-gnu.zip"
DENO_ZIP_SHA256="e890975bc2549807bbcc0b584ffafda72cc7c93349dd99c80483dd784f6c4609"
DENO_BIN_SHA256="368bca08999e02c6911b8f248167b582276b1f547db5712b6e736d7eda1dbda7"

mkdir -p "$OUT_DIR"

if [ ! -x "$OUT_DIR/yt-dlp" ] || ! printf '%s  %s\n' "$YTDLP_SHA256" "$OUT_DIR/yt-dlp" | sha256sum -c - >/dev/null 2>&1; then
  echo "Downloading yt-dlp ${YTDLP_VERSION}..."
  curl -fsSL -o "$OUT_DIR/yt-dlp" "$YTDLP_URL"
  printf '%s  %s\n' "$YTDLP_SHA256" "$OUT_DIR/yt-dlp" | sha256sum -c -
fi
chmod +x "$OUT_DIR/yt-dlp"

if [ ! -x "$OUT_DIR/deno" ] || ! printf '%s  %s\n' "$DENO_BIN_SHA256" "$OUT_DIR/deno" | sha256sum -c - >/dev/null 2>&1; then
  echo "Downloading Deno ${DENO_VERSION}..."
  tmpdir="$(mktemp -d)"
  trap 'rm -rf "$tmpdir"' EXIT
  curl -fsSL -o "$tmpdir/deno.zip" "$DENO_URL"
  printf '%s  %s\n' "$DENO_ZIP_SHA256" "$tmpdir/deno.zip" | sha256sum -c -
  python3 - "$tmpdir/deno.zip" "$OUT_DIR/deno" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    with archive.open('deno') as src, open(sys.argv[2], 'wb') as dst:
        dst.write(src.read())
PY
  printf '%s  %s\n' "$DENO_BIN_SHA256" "$OUT_DIR/deno" | sha256sum -c -
fi
chmod +x "$OUT_DIR/deno"

"$OUT_DIR/yt-dlp" --version
"$OUT_DIR/deno" --version | head -n 1
