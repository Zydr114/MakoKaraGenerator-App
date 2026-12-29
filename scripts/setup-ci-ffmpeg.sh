#!/usr/bin/env bash
set -euo pipefail

# Ubuntu's FFmpeg 8.0.1 reports a spurious Opus packet error at EOF (FFmpeg
# 618fc15e65). Pin a monthly build of both tools without relaxing export checks.
release=autobuild-2026-11-30-12-45
bundle=ffmpeg-n9.1-7-gb19b76de55-linux64-gpl-9.1
sha256=1baa4ab43583a6c9882e7c7e61ed3bf16f8f09254c9a4265d616c30fe1fdf173
cd "$(mktemp -d "${RUNNER_TEMP:?}/mako-ffmpeg.XXXXXXXX")"
curl --fail --location --silent --show-error --retry 3 --connect-timeout 20 --max-time 150 \
  "https://github.com/FFmpeg-Builds/FFmpeg-Builds/releases/download/$release/$bundle.tar.xz" -o tools.tar.xz
echo "$sha256  tools.tar.xz" | sha256sum --check
tar -xJf tools.tar.xz --strip-components=2 "$bundle/bin/ffmpeg" "$bundle/bin/ffprobe"

# The affected ffprobe returns success even when it logs an error.
./ffmpeg -nostdin -v error -f lavfi -i anullsrc=r=48000:d=0.1 -c:a libopus check.webm
if ! ./ffprobe -v error -count_packets -count_frames -f matroska check.webm 2>probe.log || [[ -s probe.log ]]; then
  cat probe.log >&2
  exit 1
fi
echo "$PWD" >> "${GITHUB_PATH:?}"
