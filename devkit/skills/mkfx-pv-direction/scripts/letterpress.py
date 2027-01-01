#!/usr/bin/env python3
"""Render authored SVG centerlines into registered shell, body and glint plates."""

import argparse
import json
import math
import re
import subprocess as sp
from pathlib import Path

from _lettering import read_letters


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("art", type=Path, help="JSON array of key, path, width, optional glint and cap")
    ap.add_argument("out", type=Path, help="New or empty directory outside package/")
    ap.add_argument("--columns", type=int, default=8)
    ap.add_argument("--tile", type=int, default=256)
    ap.add_argument("--ink", default="#2F2039")
    ap.add_argument("--glyph-set", metavar="ID", help="Also write an SDK glyphSet.json for PNGs under art/")
    a = ap.parse_args()
    from PIL import Image

    try:
        data = read_letters(a.art)
    except (TypeError, ValueError) as error:
        ap.error(str(error))
    if a.glyph_set is not None:
        for label in [a.glyph_set, *(g["key"] for g in data)]:
            if not label.strip() or re.search(r"[\x00-\x1f\x7f-\x9f\ud800-\udfff]", label) or len(label.encode("utf-16-le")) > 512:
                ap.error("Glyph set ID and keys must be nonblank, control-free and at most 256 UTF-16 units.")
    if a.columns <= 0 or not 64 <= a.tile <= 1024:
        ap.error("Use a nonempty list, positive column count and a tile size from 64 to 1024.")
    cols = min(a.columns, len(data))
    rows = math.ceil(len(data) / cols)
    if max(cols, rows) * a.tile > 4096 or not re.fullmatch("#[0-9A-Fa-f]{6}", a.ink):
        ap.error("Split large sheets, or adjust tile size or columns. Use #RRGGBB for ink.")
    a.out.mkdir(parents=True, exist_ok=True)
    if any(a.out.iterdir()):
        ap.error("Output directory is not empty.")
    cells = {}
    layers = {"shell": [], "body": [], "shine": []}
    for i, g in enumerate(data):
        key, stroke, width = g["key"], g["path"], float(g["width"])
        glint = g.get("glint", "")
        cap = g.get("cap", "round")
        x, y = i % cols, i // cols
        cells[key] = [x / cols, y / rows, (x + 1) / cols, (y + 1) / rows]
        join = "round" if cap == "round" else "bevel"

        def path(d, w, color, dy=0, cap=cap, join=join):
            return f'<path d="{d}" fill="none" stroke="{color}" stroke-width="{w}" transform="translate(0 {dy})" stroke-linecap="{cap}" stroke-linejoin="{join}"/>'

        pieces = {
            "shell": path(stroke, width + 12, "#ffffff", 3)
            + path(stroke, width + 7, a.ink, 3)
            + path(stroke, width + 10, "#ffffff")
            + path(stroke, width + 6, a.ink),
            "body": path(stroke, width, "#b6b6b6", 2) + path(stroke, width, "url(#satin)"),
            "shine": path(glint, max(1.5, width * 0.22), "#ffffff") if glint else "",
        }
        for name, content in pieces.items():
            # Isolate each viewport so an overlong path cannot pollute its neighbour.
            layers[name].append(
                f'<svg x="{128 * x}" y="{128 * y}" width="128" height="128" overflow="hidden"><g transform="translate(14 12)">{content}</g></svg>'
            )
    proof = Image.new("RGBA", (cols * a.tile, rows * a.tile), "#645372")
    for name, items in layers.items():
        svg = a.out / (name + ".svg")
        header = f'<svg xmlns="http://www.w3.org/2000/svg" width="{cols * a.tile}" height="{rows * a.tile}" viewBox="0 0 {128 * cols} {128 * rows}">'
        grad = '<defs><linearGradient id="satin" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="15" y2="100"><stop stop-color="#eeeeee"/><stop offset=".38" stop-color="#ffffff"/><stop offset=".42" stop-color="#d2d2d2"/><stop offset="1" stop-color="#ffffff"/></linearGradient></defs>'
        svg.write_text(header + grad + "\n".join(items) + "</svg>\n", encoding="utf-8")
        png = svg.with_suffix(".png")
        sp.run(["rsvg-convert", str(svg), "-o", str(png)], check=True)
        image = Image.open(png).convert("RGBA")
        alpha = image.getchannel("A")
        for i, g in enumerate(data):
            x, y = i % cols * a.tile, i // cols * a.tile
            bounds = alpha.crop((x, y, x + a.tile, y + a.tile)).getbbox()
            if not bounds and (name != "shine" or g.get("glint")):
                ap.error(f"{name}: no visible ink for {g['key']}.")
            if bounds and (min(bounds[:2]) < 2 or max(bounds[2:]) > a.tile - 2):
                ap.error(f"{name}: {g['key']} reaches the edge. Reduce stroke or inset the shape.")
        proof.alpha_composite(image)
    proof.save(a.out / "proof.png")
    (a.out / "cells.json").write_text(
        json.dumps(cells, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    if a.glyph_set is not None:
        # The SVG has a 12-unit top inset. Compensate for the SDK's symmetric
        # 14-unit padding so the centerlines align with make_font.py's baseline.
        descriptor = {
            "glyphSetVersion": 1,
            "id": a.glyph_set,
            "unitsPerEm": 100,
            "baseline": 85,
            "atlas": {"columns": cols, "rows": rows, "padding": 14},
            "layers": {name: f"art/{name}.png" for name in layers},
            "glyphs": {key: {"cell": index, "offsetY": 2} for index, key in enumerate(cells)},
        }
        (a.out / "glyphSet.json").write_text(
            json.dumps(descriptor, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )


if __name__ == "__main__":
    main()
