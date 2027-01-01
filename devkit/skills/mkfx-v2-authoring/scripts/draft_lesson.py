#!/usr/bin/env python3
"""从 mkfx verify --json 抽取一次复盘的证据。仅写标准输出，不修改 Skill。"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys


def label(value: str) -> str:
    # 证据只保留文件名，不把本机绝对路径或多行文本带进经验库。
    return " ".join(value.replace("\\", "/").split("/")[-1].split()).replace("`", "'")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    parser.add_argument("--variant", help="指定一个变体名")
    parser.add_argument("--layout", help="只看一种布局")
    args = parser.parse_args()
    report = json.loads(args.report.read_bytes())
    package = report["package"]
    variants = [v for v in report["variants"]
                if (not args.variant or v["name"] == args.variant)
                and (not args.layout or v["layout"] == args.layout)]
    if not variants:
        parser.error("没有匹配的渲染变体，请检查报告、--variant 和 --layout")

    lines = [
        f"## 复盘草稿 · `{label(package['packageId'])}` · 待复核",
        "",
        f"- 修订 `{package['revision']}`，后端 `{report['backend']}`，报告 ok={report['ok']}",
        "- 补充 SDK、场景、画布、种子、参数差异与希望保护的跟唱信息。",
        "- 写下问题帧、只改变的一项、改前与改后的目视差别。",
        "- 写下下次遇到什么条件应采取什么动作、例外、复验方法和未验证部分。",
        "",
        "### 验证取样（绝对毫秒 → 相对无效果基准的变化像素）",
    ]
    for variant in variants:
        lines.extend(["", f"- `{label(variant['name'])}` / {variant['layout']} / "
                      f"`{label(variant['background'])}` / `{label(variant['exportId'])}` / "
                      f"{variant['binding']}，ok={variant['ok']}"])
        for mode in ("normal", "transparent"):
            samples = []
            for frame in variant["frames"]:
                if frame["mode"] == mode:
                    codes = ", ".join(frame["diagnostics"])
                    status = " ERROR" if frame["hasError"] else ""
                    time_ms = f"{frame['timeUs'] / 1000:.3f}".rstrip("0").rstrip(".")
                    samples.append(f"{time_ms} → {frame['changedPixels']}{status}"
                                   + (f" ({codes})" if codes else ""))
            lines.append(f"  - {mode} " + ("，".join(samples) or "无采样"))
    sys.stdout.buffer.write(("\n".join(lines) + "\n").encode("utf-8"))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        sys.exit(f"请提供含 package、variants 和 frames 的 verify JSON 报告。读取失败：{error}")
