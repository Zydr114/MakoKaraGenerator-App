"""Shared 100-unit SVG centerline input for the atlas and font tools."""

import json
import re


def read_letters(source):
    items = json.loads(source.read_text(encoding="utf-8-sig"))
    if not isinstance(items, list) or not items:
        raise ValueError("Expected a nonempty array of letters.")
    keys = set()
    for i, item in enumerate(items):
        if not isinstance(item, dict):
            raise TypeError(f"Expected an object at index {i}.")
        key, width = item.get("key"), item.get("width")
        if not isinstance(key, str) or not key.strip() or key in keys:
            raise ValueError(f"Missing or repeated key at index {i}.")
        keys.add(key)
        if type(width) not in (int, float) or not 0 < width <= 40:
            raise ValueError(f"{key}: width must be a number in (0, 40].")
        if item.get("cap", "round") not in ("round", "butt", "square"):
            raise ValueError(f"{key}: expected round, butt or square cap.")
        for field in ("path", "glint"):
            path = item.get(field, "")
            if field == "glint" and path == "":
                continue
            if not isinstance(path, str) or not re.fullmatch(
                r"[mM][0-9mMlLhHvVqQtTcCsSaAzZeE,. +\s-]+", path
            ):
                raise ValueError(f"{key}: expected SVG path data in {field}.")
    return items
