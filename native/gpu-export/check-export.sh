#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
bash build.sh
out="/tmp/mako_gpu_export_smoke_$$.mp4"
trap 'rm -f "$out"' EXIT
./build/gpu-export-check "$out"
ffprobe -v error -select_streams v:0 -show_entries stream=codec_name,width,height,nb_frames,pix_fmt -of default=nw=1 "$out"
# Decode frame 0 center pixel (1x1 crop) as raw RGB24 and confirm non-black expected color (R~26, G~153, B~230).
python3 - "$out" <<'PY'
import subprocess, sys
raw_yuv = subprocess.check_output([
    "ffmpeg", "-v", "error", "-i", sys.argv[1],
    "-vf", "crop=2:2:960:540", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"
])
raw_rgb = subprocess.check_output([
    "ffmpeg", "-v", "error", "-i", sys.argv[1],
    "-vf", "crop=2:2:960:540", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"
])
y, u, v = raw_yuv[0], raw_yuv[4], raw_yuv[5]
r, g, b = raw_rgb[0], raw_rgb[1], raw_rgb[2]
print(f"Decoded frame 0 YUV = ({y}, {u}, {v}) expected ~(122, 180, 67)")
print(f"Decoded frame 0 RGB = ({r}, {g}, {b}) expected ~(26, 153, 230)")
assert abs(y - 122) <= 3 and abs(u - 180) <= 3 and abs(v - 67) <= 3, f"Unexpected YUV {(y, u, v)}"
assert abs(r - 26) <= 6 and abs(g - 153) <= 6 and abs(b - 230) <= 6, f"Unexpected RGB {(r, g, b)}"
assert len(raw_yuv) == 120 * 6, f"Unexpected decoded bytes: {len(raw_yuv)}"
luma = [122, 184, 63, 151, 96, 203, 70]
for frame in range(120):
    expected = luma[(frame // 4) % len(luma)]
    actual = raw_yuv[frame * 6]
    assert abs(actual - expected) <= 3, f"Frame {frame}: Y={actual}, expected {expected}"
print("Zero-CSC NV12 color accuracy and frame order verified!")
PY
