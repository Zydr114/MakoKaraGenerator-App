"""Run with python3 tests/test_pv_direction.py. Optional tool tests skip missing dependencies."""

import hashlib
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from importlib.util import find_spec
from pathlib import Path

SKILL = Path(__file__).resolve().parents[1] / "skills/mkfx-pv-direction"
BRUSH = SKILL / "assets/brush.json"


class DirectionTools(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.work = Path(temp.name)

    def tool(self, script, *args, reject=False):
        result = subprocess.run(
            [sys.executable, SKILL / "scripts" / (script + ".py"), *args],
            cwd=self.work,
            capture_output=True,
            check=False,
        )
        self.assertEqual(result.returncode, 2 if reject else 0, result.stderr)

    def test_fixture_integrity(self):
        package = SKILL / "assets/TypeProbe/package"
        for item in json.loads((package / "manifest.json").read_bytes())["files"]:
            self.assertEqual(
                hashlib.sha256((package / item["path"]).read_bytes()).hexdigest(), item["sha256"]
            )

    def score(self, cues, reject=False):
        src = self.work / "score.json"
        src.write_text(
            json.dumps(
                {
                    "durationMs": 3000,
                    "sourceStartMs": 43000,
                    "cues": [{"atMs": t, "act": act} for t, act in cues],
                }
            ),
            encoding="utf-8",
        )
        self.tool("score", src, "generated", reject=reject)

    def test_clip_timing(self):
        self.score([(0, "Verse"), (2400, "Answer"), (2700, "Verse")])
        out = self.work / "generated"
        tests = json.loads((out / "boundaries.json").read_bytes())
        self.assertEqual(tests["outsideTestsMs"], [42999, 46000])
        self.assertTrue({45399, 45400, 45699, 45700}.issubset(tests["sourceTimesMs"]))
        if shutil.which("dotnet"):
            (out / "Check.csproj").write_text(
                '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net10.0</TargetFramework>'
                "<OutputType>Exe</OutputType><NuGetAudit>false</NuGetAudit></PropertyGroup></Project>",
                encoding="utf-8",
            )
            (out / "Program.cs").write_text(
                """
if (PvScore.At(42999999, 0) != PvAct.Outside ||
    PvScore.At(0, -43000) != PvAct.Verse ||
    PvScore.At(45399999, 0) != PvAct.Verse ||
    PvScore.At(45400000, 0) != PvAct.Answer ||
    PvScore.At(47400000, 2000) != PvAct.Answer ||
    PvScore.At(45999999, 0) != PvAct.Verse ||
    PvScore.At(46000000, 0) != PvAct.Outside)
    throw new System.Exception("Wrong cue");
""",
                encoding="utf-8",
            )
            subprocess.run(
                ["dotnet", "run", "--project", out / "Check.csproj"], check=True, cwd=out
            )

    def test_invalid_cues_do_not_write(self):
        for cues in [
            [(1, "Verse")],
            [(0, "Verse"), (0, "End")],
            [(0, "A"), (3000, "B")],
            [(0, "Outside")],
            [(0, "X;")],
        ]:
            with self.subTest(cues=cues):
                self.score(cues, reject=True)
                self.assertFalse((self.work / "generated").exists())

    @unittest.skipUnless(find_spec("fontTools") and find_spec("pathops"), "font tools unavailable")
    def test_font(self):
        from fontTools.ttLib import TTFont

        for name in ("a.ttf", "b.ttf"):
            self.tool("make_font", BRUSH, name, "--family", "MKFX Test")
        self.assertEqual((self.work / "a.ttf").read_bytes(), (self.work / "b.ttf").read_bytes())
        with TTFont(self.work / "a.ttf") as font:
            self.assertEqual(font["name"].getBestFamilyName(), "MKFX Test")
            for key in "しレ":
                glyph = font.getBestCmap()[ord(key)]
                self.assertEqual(font["hmtx"][glyph][0], font["head"].unitsPerEm)
                self.assertGreater(font["glyf"][glyph].numberOfContours, 0)

    @unittest.skipUnless(
        find_spec("PIL") and shutil.which("rsvg-convert"), "atlas tools unavailable"
    )
    def test_plates(self):
        from PIL import Image

        self.tool("letterpress", BRUSH, "plates", "--tile", "128")
        out = self.work / "plates"
        self.assertFalse((out / "glyphSet.json").exists())
        self.assertEqual(json.loads((out / "cells.json").read_bytes())["レ"], [0.5, 0, 1, 1])
        with Image.open(out / "shine.png") as image:
            self.assertIsNotNone(image.crop((0, 0, 128, 128)).getbbox())
            self.assertIsNone(image.crop((128, 0, 256, 128)).getbbox())
        self.tool("letterpress", BRUSH, "plates", reject=True)

    @unittest.skipUnless(
        find_spec("PIL") and shutil.which("rsvg-convert"), "atlas tools unavailable"
    )
    def test_glyph_set_description_preserves_clusters_and_rows(self):
        source = json.loads(BRUSH.read_bytes())
        source[0]["key"] = "し\u3099"
        (self.work / "art.json").write_text(json.dumps(source), encoding="utf-8")
        self.tool("letterpress", "art.json", "atlas", "--columns", "1", "--glyph-set", "brush")
        out = self.work / "atlas"
        doc = json.loads((out / "glyphSet.json").read_bytes())
        self.assertEqual((doc["id"], doc["glyphSetVersion"]), ("brush", 1))
        self.assertEqual(doc["atlas"], {"columns": 1, "rows": 2, "padding": 14})
        self.assertEqual(doc["glyphs"]["し\u3099"], {"cell": 0, "offsetY": 2})
        self.assertEqual(doc["glyphs"]["レ"]["cell"], 1)
        self.assertEqual((doc["unitsPerEm"], doc["baseline"]), (100, 85))
        self.assertEqual(set(doc["layers"]), {"body", "shell", "shine"})
        for name, path in doc["layers"].items():
            self.assertEqual(path, f"art/{name}.png")
            self.assertTrue((out / Path(path).name).is_file())
        for key in (" ", "a\nb", "𠮷" * 129):
            self.tool("letterpress", BRUSH, "invalid", "--glyph-set", key, reject=True)
        self.assertFalse((self.work / "invalid").exists())

    @unittest.skipUnless(
        shutil.which("ffmpeg")
        and shutil.which("ffprobe")
        and find_spec("PIL")
        and find_spec("numpy"),
        "media tools unavailable",
    )
    def test_scan_and_overlay(self):
        from PIL import Image

        subprocess.run(
            [
                "ffmpeg",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "testsrc2=size=160x90:rate=10:duration=2",
                "-c:v",
                "ffv1",
                "clip.mkv",
            ],
            cwd=self.work,
            check=True,
        )
        self.tool("scan_pv", "clip.mkv", "scan", "--step", "0.5")
        scan = json.loads((self.work / "scan/scan.json").read_bytes())
        self.assertEqual(scan["sheet_times_s"], [0, 0.5, 1, 1.5])
        self.assertEqual(scan["tempo_candidates"], [])
        report = {
            "ok": True,
            "format": "png-seq",
            "transparent": True,
            "hadRuntimeError": False,
            "sequenceDir": ".",
            "renderedFrames": 4,
            "fps": 10,
            "width": 160,
            "height": 90,
            "startMs": 3000,
            "layout": "single",
        }
        (self.work / "render.json").write_text(json.dumps(report), encoding="utf-8")
        for n in range(1, 5):
            Image.new("RGBA", (160, 90), (255, 255, 255, 127)).save(
                self.work / f"frame-{n:04d}.png"
            )
        self.tool("overlay", "clip.mkv", "render.json", "proof.mp4", reject=True)
        self.tool("overlay", "clip.mkv", "render.json", "proof.mp4", "--zero-ms", "2000")
        self.assertGreater((self.work / "proof.mp4").stat().st_size, 0)
        self.tool(
            "overlay", "clip.mkv", "render.json", "proof.mp4", "--zero-ms", "2000", reject=True
        )


if __name__ == "__main__":
    unittest.main()
