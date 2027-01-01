#!/usr/bin/env python3
"""Place a real transparent mkfx preview over its corresponding local PV segment."""

import argparse
import json
import subprocess as sp
from pathlib import Path


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("video", type=Path)
    ap.add_argument(
        "report", type=Path, help="JSON from mkfx preview --transparent --format png-seq"
    )
    ap.add_argument("out", type=Path, help="New MP4, never overwrites")
    ap.add_argument("--layout", choices=["single", "double"])
    ap.add_argument(
        "--zero-ms", type=int, default=0, help="Project position of PV source time zero, in ms"
    )
    ap.add_argument(
        "--audio", action="store_true", help="Include the corresponding original audio if present"
    )
    ap.add_argument("--frames", type=Path, help="Override sequenceDir for a moved sequence")
    a = ap.parse_args()
    report = json.loads(a.report.read_text(encoding="utf-8-sig"))
    options = [
        v for v in report.get("previews", [report]) if not a.layout or v.get("layout") == a.layout
    ]
    if len(options) != 1:
        ap.error("Select one rendered layout with --layout.")
    r = options[0]
    if (
        not r.get("ok")
        or r.get("hadRuntimeError", True)
        or not r.get("transparent")
        or r.get("format") != "png-seq"
    ):
        ap.error("Need a successful, transparent PNG sequence report.")
    if not a.video.is_file() or a.out.exists() or a.out.suffix.lower() != ".mp4":
        ap.error("Use a local video file and a new MP4 path.")
    directory = a.frames or Path(r["sequenceDir"])
    if not directory.is_absolute() and not directory.is_dir():
        directory = a.report.resolve().parent / directory
    count = int(r["renderedFrames"])
    fps = float(r["fps"])
    w, h = int(r["width"]), int(r["height"])
    start = (int(r["startMs"]) - a.zero_ms) / 1000
    if count <= 0 or not (0 < fps <= 240) or start < 0 or min(w, h) < 2 or w % 2 or h % 2:
        ap.error("Check startMs − zero-ms, frame count, fps and even dimensions.")
    for i in range(1, count + 1):
        if not (directory / f"frame-{i:04d}.png").is_file():
            ap.error(f"Missing frame {i}. Check sequenceDir or --frames.")
    pv = str(a.video.resolve())
    meta = json.loads(
        sp.check_output(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration:stream=codec_type,width,height",
                "-of",
                "json",
                pv,
            ]
        )
    )
    source = next((s for s in meta["streams"] if s["codec_type"] == "video"), None)
    if not source or abs(source["width"] / source["height"] * h / w - 1) > 0.01:
        ap.error("Render at the PV aspect ratio first. No automatic cropping.")
    duration = count / fps
    if float(meta.get("format", {}).get("duration", "inf")) + 1 / fps < start + duration:
        ap.error("Requested segment extends past end of source.")
    a.out.parent.mkdir(parents=True, exist_ok=True)
    # Force both streams to the same zero point and frame rate, then limit by PNG count.
    filters = (
        f"[0:v:0]setpts=PTS-STARTPTS,fps={fps},scale={w}:{h}:flags=lanczos,setsar=1[bg];"
        "[1:v:0]setpts=PTS-STARTPTS[fx];[bg][fx]overlay=0:0:shortest=1:format=auto,format=yuv420p[out]"
    )
    cmd = [
        "ffmpeg",
        "-nostdin",
        "-v",
        "error",
        "-n",
        "-ss",
        str(start),
        "-t",
        str(duration + 0.1),
        "-i",
        pv,
        "-framerate",
        str(fps),
        "-start_number",
        "1",
        "-i",
        str(directory.resolve() / "frame-%04d.png"),
        "-filter_complex",
        filters,
        "-map",
        "[out]",
    ]
    cmd += ["-map", "0:a:0?", "-c:a", "aac", "-b:a", "192k"] if a.audio else ["-an"]
    cmd += [
        "-frames:v",
        str(count),
        "-t",
        str(duration),
        "-c:v",
        "libx264",
        "-crf",
        "16",
        "-preset",
        "fast",
        "-movflags",
        "+faststart",
        str(a.out.resolve()),
    ]
    sp.run(cmd, check=True)
    seen = int(
        sp.check_output(
            [
                "ffprobe",
                "-v",
                "error",
                "-count_frames",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=nb_read_frames",
                "-of",
                "csv=p=0",
                str(a.out.resolve()),
            ]
        )
    )
    if seen != count:
        raise SystemExit(f"Incomplete output: {seen}/{count} frames. Check source endpoints.")
    print(f"{seen} frames at {fps:g} fps, PV start {start:.3f} s, {a.out}")


if __name__ == "__main__":
    main()
