#!/usr/bin/env python3
"""Check manually directed cue starts and emit C# plus a list of useful inspection times."""

import argparse
import json
import re
from pathlib import Path


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("score", type=Path)
    ap.add_argument("out", type=Path, help="New or empty directory outside package/")
    a = ap.parse_args()
    data = json.loads(a.score.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict):
        ap.error("Expected a score object.")
    end, cues = data.get("durationMs"), data.get("cues")
    if type(end) is not int or end <= 0 or not isinstance(cues, list) or not cues:
        ap.error("Need durationMs > 0 and at least one cue.")
    start = data.get("sourceStartMs", 0)
    if type(start) is not int or start < 0:
        ap.error("sourceStartMs must be a nonnegative integer.")
    if data.get("outsideClip", "bypass") != "bypass":
        ap.error(
            "Only outsideClip=bypass is supported. Use a full-song score to define other sections."
        )
    acts, starts = [], []
    for i, row in enumerate(cues):
        if not isinstance(row, dict):
            ap.error(f"Cue {i}: expected an object.")
        t, act = row.get("atMs"), row.get("act")
        if (
            type(t) is not int
            or t < 0
            or t >= end
            or (i == 0 and t != 0)
            or (i and starts[-1] >= t)
        ):
            ap.error(
                f"Cue {i}: start at 0, use strictly increasing integer milliseconds below durationMs."
            )
        if (
            not isinstance(act, str)
            or not re.fullmatch("[A-Z][a-zA-Z0-9_]*", act)
            or act in ("PvAct", "Outside")
        ):
            ap.error(
                f"Cue {i}: use an ASCII identifier such as Verse or Chorus. PvAct and Outside are reserved."
            )
        acts.append(act)
        starts.append(t)
    rows = [
        "// Raw source-line start in us. Positive offset = PV starts later in project.",
        "public enum PvAct { Outside, " + ", ".join(dict.fromkeys(acts)) + " }",
        "public static class PvScore",
        "{",
        "    public static PvAct At(long lineStartUs, double pvZeroMs) =>",
        f"        (lineStartUs / 1000.0 - pvZeroMs - {start}) switch",
        "        {",
        "            < 0 => PvAct.Outside,",
    ]
    for t, key in zip(starts[1:], acts):
        rows.append(f"            < {t} => PvAct.{key},")
    rows.extend(
        [
            f"            < {end} => PvAct.{acts[-1]},",
            "            _ => PvAct.Outside",
            "        };",
            "}",
        ]
    )
    checks = sorted(
        {
            t
            for left, right in zip(starts, starts[1:] + [end])
            for t in (left, (left + right) // 2, right - 1)
        }
    )
    a.out.mkdir(parents=True, exist_ok=True)
    if any(a.out.iterdir()):
        ap.error("Output directory is not empty.")
    (a.out / "PvScore.cs").write_text("\n".join(rows) + "\n", encoding="utf-8")
    (a.out / "boundaries.json").write_text(
        json.dumps(
            {
                "sourceTimesMs": [start + t for t in checks],
                "outsideTestsMs": [start - 1, start + end],
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    print(f"{len(cues)} cues, {len(set(acts))} shared acts, {len(checks)} inspection times.")


if __name__ == "__main__":
    main()
