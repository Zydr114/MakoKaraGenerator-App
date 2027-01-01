#!/usr/bin/env python3
"""Decode a local PV once per pass. Produce contact sheets and candidate events, never a final score."""

import argparse
import json
import math
import subprocess as sp
from pathlib import Path


def tempo(common):
    import numpy as np

    # Positive log-spectral flux. Batch FFT to avoid a whole-song time-frequency matrix.
    samples = np.frombuffer(
        sp.check_output(common + ["-vn", "-ac", "1", "-ar", "22050", "-f", "f32le", "-"]),
        dtype="<f4",
    )
    if len(samples) < 4 * 22050:
        return []
    windows = np.lib.stride_tricks.sliding_window_view(samples, 1024)[::110]
    hann = np.hanning(1024).astype("f4")
    flux = []
    for i in range(0, len(windows) - 1, 1024):
        spectra = np.abs(np.fft.rfft(windows[i : i + 1025] * hann))
        flux.extend(np.maximum(np.diff(np.log(0.8 + spectra), axis=0), 0).mean(axis=1))
    x = np.asarray(flux, dtype="f8")
    x -= x.mean()
    size = 1 << (len(x) * 2 - 1).bit_length()
    corr = np.fft.irfft(np.abs(np.fft.rfft(x, size)) ** 2, size)
    if corr[0] < 1e-8:
        return []
    step = 60 * 22050 / 110
    candidates = [
        k
        for k in range(math.ceil(step / 215), int(step / 60) + 1)
        if corr[k] >= corr[k - 1] and corr[k] > max(0, corr[k + 1])
    ]
    return [
        {"bpm": round(step / k, 2), "correlation": round(float(corr[k] / corr[0]), 3)}
        for k in sorted(candidates, key=lambda k: -corr[k])[:5]
    ]


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("video", type=Path)
    ap.add_argument("out", type=Path, help="New or empty output directory")
    ap.add_argument("--start", type=float, default=0, help="In seconds, relative to input")
    ap.add_argument("--end", type=float)
    ap.add_argument("--step", type=float, default=2, help="Contact sheet interval in seconds")
    ap.add_argument("--width", type=int, default=320)
    ap.add_argument("--no-audio", action="store_true")
    a = ap.parse_args()
    import numpy as np
    from PIL import Image, ImageDraw, ImageFont

    if not a.video.is_file() or not (
        0 <= a.start and 0.02 <= a.step <= 120 and 128 <= a.width <= 1024
    ):
        ap.error("Use an existing file, start >= 0, step 0.02–120 s, width 128–1024.")
    path = str(a.video.resolve())
    info = json.loads(
        sp.check_output(
            [
                "ffprobe",
                "-v",
                "error",
                "-of",
                "json",
                "-show_entries",
                "format=duration:stream=codec_type,width,height,avg_frame_rate",
                "-i",
                path,
            ]
        )
    )
    video = next((v for v in info["streams"] if v["codec_type"] == "video"), None)
    if not video:
        ap.error("No video stream")
    if a.end is not None and not math.isfinite(a.end):
        ap.error("Expected a finite end time.")
    duration = float(info.get("format", {}).get("duration") or a.end or 0)
    end = min(duration, a.end if a.end is not None else duration)
    if not a.start < end or not math.isfinite(end):
        ap.error("Need a nonempty interval. Specify --end if duration is unknown.")
    a.out.mkdir(exist_ok=True, parents=True)
    if any(a.out.iterdir()):
        ap.error("Output directory is not empty")
    common = [
        "ffmpeg",
        "-nostdin",
        "-v",
        "error",
        "-ss",
        str(a.start),
        "-i",
        path,
        "-t",
        str(end - a.start),
    ]
    w, h = a.width, max(1, round(a.width * video["height"] / video["width"]))
    # A fixed sampling grid also works on variable frame rate sources. Labels are sample times.
    rate = max(12, 1 / a.step)
    cmd = common + [
        "-map",
        "0:v:0",
        "-an",
        "-vf",
        f"fps={rate}:round=near:eof_action=pass,scale={w}:{h}:flags=area",
        "-pix_fmt",
        "rgb24",
        "-f",
        "rawvideo",
        "-",
    ]
    tile = Image.new("RGB", (w * 4, (h + 25) * 4), "#171623")
    try:
        font = ImageFont.truetype("DejaVuSans.ttf", 15)
    except OSError:
        font = ImageFont.load_default()
    prev, peaks, times, idx = None, [], [], 0
    nbytes = w * h * 3
    with sp.Popen(cmd, stdout=sp.PIPE) as proc:
        while True:
            data = proc.stdout.read(nbytes)
            if not data:
                break
            if len(data) != nbytes:
                raise RuntimeError("Incomplete video frame")
            t = a.start + idx / rate
            frame = Image.frombytes("RGB", (w, h), data)
            small = np.asarray(frame.resize((96, 54)), dtype=np.int16)
            if prev is not None:
                peaks.append((float(np.abs(small - prev).mean()), t))
            prev = small
            if idx == round(len(times) * a.step * rate) and t < end:
                slot = len(times) % 16
                if slot == 0:
                    tile.paste("#171623", (0, 0, tile.width, tile.height))
                x, y = (slot % 4) * w, (slot // 4) * (h + 25)
                tile.paste(frame, (x, y))
                ImageDraw.Draw(tile).text(
                    (x + 7, y + h + 3),
                    f"{int(t // 60):02}:{t % 60:06.3f}",
                    font=font,
                    fill="#fff5f8",
                )
                times.append(round(t, 4))
                if slot == 15:
                    tile.save(a.out / f"sheet-{(len(times) - 1) // 16 + 1:03}.jpg", quality=93)
            idx += 1
        if proc.wait() or not times:
            raise RuntimeError("No decodable video or FFmpeg failed")
    if len(times) % 16:
        tile.crop((0, 0, tile.width, math.ceil((len(times) % 16) / 4) * (h + 25))).save(
            a.out / f"sheet-{(len(times) - 1) // 16 + 1:03}.jpg", quality=93
        )
    selected = []
    per_bin = {}
    for score, t in sorted(peaks, reverse=True):
        b = int((t - a.start) // 10)
        if score < 1 or per_bin.get(b, 0) >= 6 or any(abs(e["s"] - t) < 0.24 for e in selected):
            continue
        selected.append({"s": round(t, 4), "difference": round(score, 3)})
        per_bin[b] = per_bin.get(b, 0) + 1
    beats = []
    if not a.no_audio and any(s["codec_type"] == "audio" for s in info["streams"]):
        beats = tempo(common)
    report = {
        "file": a.video.name,
        "duration_s": duration,
        "range_s": [a.start, end],
        "stream": video,
        "sample_fps": rate,
        "sheet_times_s": times,
        "motion_candidates": sorted(selected, key=lambda e: e["s"]),
        "tempo_candidates": beats,
    }
    (a.out / "scan.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(f"{len(times)} samples, {len(selected)} changes, tempo candidates {beats}")


if __name__ == "__main__":
    main()
