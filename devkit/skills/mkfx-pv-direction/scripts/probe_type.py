#!/usr/bin/env python3
"""Check typography APIs, strict admission and before/during/after pixel evidence separately."""

import argparse
import json
import subprocess as sp
import sys
from pathlib import Path


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "out", type=Path, help="New or empty output directory outside the effect package"
    )
    ap.add_argument("--cli", default="mkfx")
    ap.add_argument("--compile-only", action="store_true")
    a = ap.parse_args()
    a.out.mkdir(parents=True, exist_ok=True)
    if any(a.out.iterdir()):
        ap.error("Output directory is not empty.")
    fixture = Path(__file__).resolve().parents[1] / "assets" / "TypeProbe"

    def run(file, *args):
        result = sp.run([a.cli, *map(str, args), "--json"], stdout=sp.PIPE, check=False)
        (a.out / (file + ".json")).write_bytes(result.stdout)
        try:
            obj = json.loads(result.stdout.decode("utf-8-sig"))
        except (UnicodeError, ValueError) as e:
            raise SystemExit(f"No usable JSON for {file}: {e}") from e
        return obj, result.returncode

    doc, _ = run("doctor", "doctor")
    print(
        "Engine",
        doc.get("engineVersion"),
        "SDK",
        doc.get("sdkVersion"),
        "Vulkan",
        doc.get("vulkanReady"),
    )
    for symbol in [
        "ITokenTypographyEffect",
        "TypographyOutput.Set",
        "TextFrame.GetTypography",
        "TextOutput.SetFontFamily",
        "VisualFrame.TryGetDrawnOutline",
    ]:
        obj, code = run(symbol, "api", symbol, "--exact")
        print(symbol, "indexed" if not code and obj.get("results") else "not indexed")
    check, code = run("compile", "check", fixture, "--compile", "--strict")
    if code or not check.get("ok") or not check.get("compiled"):
        print(check.get("packages", check), file=sys.stderr)
        raise SystemExit(
            "Probe not admitted. Inspect compile.json before selecting a compatible path."
        )
    print("Strict compile OK")
    if a.compile_only:
        return
    if not doc.get("vulkanReady"):
        raise SystemExit("Compile only. Vulkan unavailable, no rendering evidence.")
    report, code = run(
        "render",
        "verify",
        fixture,
        "--strict",
        "--backend",
        "vulkan",
        "-o",
        a.out.resolve() / "frames",
    )
    if code or not report.get("ok"):
        raise SystemExit("Rendering failed. Inspect render.json.")
    from PIL import Image, ImageChops, ImageDraw, ImageFont

    frames = {
        (v["name"], f["mode"], f["timeUs"]): Path(f["imagePath"])
        for v in report["variants"]
        for f in v["frames"]
    }
    result = {}
    times = [2750000, 3250000, 3750000]
    for mode in ["normal", "transparent"]:
        boxes = []
        for t in times:
            x, y = (
                Image.open(frames[(key, mode, t)]).convert("RGBA") for key in ["layout", "live"]
            )
            diff = ImageChops.difference(x, y)
            channels = [band.getbbox() for band in diff.split() if band.getbbox()]
            boxes.append(
                [
                    min(b[0] for b in channels),
                    min(b[1] for b in channels),
                    max(b[2] for b in channels),
                    max(b[3] for b in channels),
                ]
                if channels
                else None
            )
        result[mode] = boxes
    (a.out / "difference.json").write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(result)
    # The visual check remains important even when there is a measurable change.
    size = Image.open(frames["live", "transparent", times[0]]).size
    bounds = [
        Image.open(p).convert("RGBA").getchannel("A").getbbox()
        for k, p in frames.items()
        if k[1] == "transparent"
    ]
    if not all(bounds):
        raise SystemExit("Unexpected empty sample.")
    left = max(0, min(b[0] for b in bounds) - 18)
    top = max(0, min(b[1] for b in bounds) - 12)
    r = min(size[0], max(b[2] for b in bounds) + 18)
    bottom = min(size[1], max(b[3] for b in bounds) + 12)
    w, h = r - left, bottom - top
    plate = Image.new("RGB", (2 * w + 40, 3 * h + 68), "#271f37")
    pen = ImageDraw.Draw(plate)
    try:
        font = ImageFont.truetype("DejaVuSans.ttf", 19)
    except OSError:
        font = ImageFont.load_default()
    for col, label in enumerate(["01   STATIC   /   142 px", "02   LIVE   /   142 px"]):
        pen.text((24 + col * (w + 8), 13), label, font=font, fill="#9feada")
        for row, t in enumerate(times):
            im = (
                Image.open(frames[["layout", "live"][col], "transparent", t])
                .convert("RGBA")
                .crop((left, top, r, bottom))
            )
            plate.paste(im, (16 + col * (w + 8), 44 + row * (h + 6)), im)
    plate.save(a.out / "comparison.png")
    for boxes in result.values():
        if boxes[0] or not boxes[1] or boxes[2]:
            raise SystemExit(
                "Expected only the middle sample to change. Check timing and available font families."
            )
    print(
        "Before and after match. Inspect comparison.png and difference.json for ink overlap and fallback."
    )


if __name__ == "__main__":
    main()
