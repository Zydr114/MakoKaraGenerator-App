#!/usr/bin/env python3
"""用 mkfx 对比封面。每行一个背景，每列一个场景绝对时刻，不修改包或场景。"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


def render(args: argparse.Namespace, directory: Path, background: str, time: int) -> dict:
    command = [args.mkfx, "preview", str(args.package.resolve()), "--format", "webp",
               "--size", "640x360", "--background", background, "--cover-time", f"{time}ms",
               "--json", "-o", str(directory)]
    if args.variant:
        command.extend(["--variant", args.variant])
    if args.layout:
        command.extend(["--layout", args.layout])
    result = subprocess.run(command, stdout=subprocess.PIPE, check=True)
    report = json.loads(result.stdout)
    if "previews" in report:
        raise ValueError("当前场景会输出两套预览，请用 --layout double 或 --layout single 分别选帧。")
    if not report.get("ok") or not (directory / "cover.webp").is_file():
        raise ValueError(f"预览失败，检查 {directory}")
    start = report["startMs"]
    if not start <= time < start + report["durationMs"]:
        print(f"注意：{time} ms 在当前视频窗口外，写回前请调整时间段或换帧。", file=sys.stderr)
    return {key: report[key] for key in ("packageId", "variant", "layout", "background",
                                         "startMs", "durationMs", "coverTimeMs", "coverPath")}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path)
    parser.add_argument("--background", nargs="+", required=True, help="按行排列的背景预设或本地图片")
    parser.add_argument("--times-ms", nargs="+", required=True, type=int, help="按列排列的绝对毫秒")
    parser.add_argument("--variant", help="默认沿用发布时的首个变体")
    parser.add_argument("--layout", choices=("double", "single"), help="省略则沿用场景排版")
    parser.add_argument("--mkfx", default="mkfx", help="CLI 路径")
    parser.add_argument("-o", "--output", type=Path, default=Path("out"), help="在此目录下新建独立对照目录")
    args = parser.parse_args()
    if min(args.times_ms) < 0:
        parser.error("封面时刻不可为负数")
    base = args.output.resolve()
    if any((p / "manifest.json").is_file() for p in (base, *base.parents)):
        parser.error("请在 package/ 或平铺包之外保存对照图")
    base.mkdir(parents=True, exist_ok=True)
    root = Path(tempfile.mkdtemp(prefix="covers-", dir=base))
    rows = []
    for row, background in enumerate(args.background):
        shots = []
        for col, time in enumerate(args.times_ms):
            index = row * len(args.times_ms) + col
            shots.append(render(args, root / f"{index:03d}", background, time))
        rows.append(shots)
    index_path = root / "board.json"
    index_path.write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(index_path)

    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg:
        layout = f"{len(args.times_ms)}x{len(rows)}"
        result = subprocess.run([ffmpeg, "-nostdin", "-v", "error", "-start_number", "0",
                                 "-i", "%03d/cover.webp", "-vf",
                                 f"scale=384:216,tile={layout}:padding=6:margin=6:color=0x14161b",
                                 "-frames:v", "1", "-update", "1", "board.png"], cwd=root)
        if result.returncode == 0:
            print(root / "board.png")
            return
    print("FFmpeg 不可用或拼图失败，请按 board.json 的顺序查看各张 WebP。", file=sys.stderr)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        sys.exit(f"封面对照失败：{error}")
