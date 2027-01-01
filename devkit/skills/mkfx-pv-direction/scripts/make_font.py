#!/usr/bin/env python3
"""Turn single-character letterpress centerlines into a monochrome, full-width TrueType font."""

import argparse
import re
from io import BytesIO
from pathlib import Path

from _lettering import read_letters


def build_font(items, family):
    import pathops
    from fontTools.fontBuilder import FontBuilder
    from fontTools.pens.cu2quPen import Cu2QuPen
    from fontTools.pens.ttGlyphPen import TTGlyphPen
    from fontTools.svgLib.path import parse_path

    # Use the same cap and join as the letterpress body. SVG Y increases down.
    caps = {
        "round": pathops.LineCap.ROUND_CAP,
        "square": pathops.LineCap.SQUARE_CAP,
        "butt": pathops.LineCap.BUTT_CAP,
    }
    em, ascent, descent = 1000, 850, -150
    glyphs = {".notdef": TTGlyphPen(None).glyph(), "space": TTGlyphPen(None).glyph()}
    metrics = {".notdef": (em, 0), "space": (em // 2, 0)}
    cmap = {32: "space"}
    for item in items:
        key = item["key"]
        if len(key) != 1 or not key.isprintable():
            raise ValueError(f"{key!r}: use one printable Unicode character per glyph.")
        cap = item.get("cap", "round")
        join = pathops.LineJoin.ROUND_JOIN if cap == "round" else pathops.LineJoin.BEVEL_JOIN
        path = pathops.Path()
        try:
            parse_path(item["path"], path.getPen())
            path = path.transform(10, 0, 0, -10, 0, ascent)
            path.stroke(item["width"] * 10, caps[cap], join, 4)
            path.convertConicsToQuads(0.25)
            path.simplify(clockwise=True)
            pen = TTGlyphPen(None)
            path.draw(Cu2QuPen(pen, max_err=0.5))
            glyph = pen.glyph()
        except (ValueError, IndexError, pathops.PathOpsError) as error:
            raise ValueError(f"Invalid shape for {key!r}: {error}") from error
        if not glyph.numberOfContours:
            raise ValueError(f"{key!r} has no ink.")
        glyph.recalcBounds(None)
        if (
            min(glyph.xMin, glyph.yMin - descent) < -100
            or max(glyph.xMax - em, glyph.yMax - ascent) > 100
        ):
            raise ValueError(f"{key!r} extends more than 10 units outside its cell.")
        name = f"u{ord(key):04X}"
        cmap[ord(key)] = name
        glyphs[name] = glyph
        metrics[name] = (em, glyph.xMin)

    font = FontBuilder(em, isTTF=True)
    font.setupGlyphOrder(list(glyphs))
    font.setupCharacterMap(cmap)
    font.setupGlyf(glyphs)
    font.setupHorizontalMetrics(metrics)
    font.setupHorizontalHeader(ascent=ascent, descent=descent)
    font.setupNameTable(
        {
            "familyName": family,
            "styleName": "Bold",
            "fullName": family + " Bold",
            "psName": family.replace(" ", "") + "-Bold",
            "uniqueFontIdentifier": family + " Bold 1.0",
        }
    )
    font.setupOS2(
        sTypoAscender=ascent,
        sTypoDescender=descent,
        usWinAscent=ascent,
        usWinDescent=-descent,
        usWeightClass=700,
        fsSelection=1 << 5,
    )
    font.setupPost()
    font.font["head"].macStyle = 1
    # Stable font bytes keep the package manifest reproducible across builds.
    font.font["head"].created = font.font["head"].modified = 3_029_529_600
    stream = BytesIO()
    font.save(stream)
    return stream.getvalue()


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("art", type=Path, help="JSON as in letterpress.py. Glints stay in the atlas.")
    ap.add_argument("out", type=Path, help="New .ttf file")
    ap.add_argument(
        "--family", required=True, help="Unique internal family name, e.g. My Song Lettering"
    )
    a = ap.parse_args()
    if (
        not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9 -]{0,47}", a.family)
        or a.family != a.family.strip()
    ):
        ap.error(
            "Choose a 1–48 character family name with ASCII letters, digits, spaces or hyphens."
        )
    if a.out.suffix.lower() != ".ttf" or a.out.exists():
        ap.error("Choose a new .ttf file.")
    try:
        items = read_letters(a.art)
        data = build_font(items, a.family)
    except (TypeError, ValueError) as error:
        ap.error(str(error))
    a.out.parent.mkdir(parents=True, exist_ok=True)
    with a.out.open("xb") as dest:
        dest.write(data)
    print(f"{a.family}: {len(items)} custom glyphs in {a.out}")


if __name__ == "__main__":
    main()
