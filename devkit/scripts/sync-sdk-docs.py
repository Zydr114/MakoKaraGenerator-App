#!/usr/bin/env python3
"""从 App 的 SDK 文档组装两份可独立安装的 Skill。"""

from __future__ import annotations

import argparse
import re
import shutil
import tempfile
from pathlib import Path

DEVKIT = Path(__file__).resolve().parents[1]
SOURCE = DEVKIT / "skills"
SDK = DEVKIT.parent / "docs/style-reference"
OUT = DEVKIT.parent / ".local/devkit/skills"
REPO = "https://github.com/Zydr114/MakoKaraGenerator-App"
AUTHOR = "mkfx-v2-authoring"
PV = "mkfx-pv-direction"
LINK = re.compile(r"\]\(([^()\s]+)\)")


def assemble(output: Path) -> None:
    for name in (AUTHOR, PV):
        shutil.copytree(SOURCE / name, output / name,
                        ignore=shutil.ignore_patterns("__pycache__", "*.pyc", ".gitattributes"))
    author = output / AUTHOR
    for path in author.rglob("*.md"):
        prefix = "references/" if path.parent == author else ""
        text = re.sub(r"\]\((?:\.\./)+docs/style-reference/", "](" + prefix,
                      path.read_text(encoding="utf-8"))
        path.write_text(text, encoding="utf-8", newline="\n")

    for path in SDK.glob("*.md"):
        target = author / "references" / path.name
        if target.exists():
            raise ValueError(f"SDK 参考与手写 Skill 文件重名：{path.name}")

        def backend_link(match: re.Match[str]) -> str:
            relative = match[1]
            source = SDK / relative.split("#", 1)[0]
            if not source.exists():
                raise ValueError(f"{path.name} 源码链接失效：{relative}")
            kind = "tree" if source.is_dir() else "blob"
            return f"]({REPO}/{kind}/main/{relative.removeprefix('../../')})"

        text = re.sub(r"\]\((\.\./\.\./backend/[^)]+)\)", backend_link,
                      path.read_text(encoding="utf-8"))
        text = text.replace("https://github.com/Zydr114/MakoKaraGenerator-MkfxDevKit",
                            REPO + "/tree/main/devkit")
        target.write_text(text, encoding="utf-8", newline="\n")

    for name in (AUTHOR, PV):
        skill = (output / name).resolve()
        for path in skill.rglob("*.md"):
            for link in LINK.findall(path.read_text(encoding="utf-8")):
                if link.startswith(("https://", "http://", "#")):
                    continue
                resolved = (path.parent / link.split("#", 1)[0]).resolve()
                if not resolved.is_relative_to(skill) or not resolved.exists():
                    raise ValueError(f"{path.relative_to(output)} 离线链接失效：{link}")


def files(directory: Path) -> dict[Path, bytes]:
    return {path.relative_to(directory): path.read_bytes()
            for path in directory.rglob("*") if path.is_file()}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="核对已组装目录与当前源码，不修改产物")
    args = parser.parse_args()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=OUT.parent) as tmp:
        stage = Path(tmp) / "skills"
        assemble(stage)
        if args.check:
            if files(stage) != files(OUT):
                print("发行目录缺失或内容过期，请运行 devkit/scripts/sync-sdk-docs.py 重新组装。")
                return 1
        else:
            if OUT.exists():
                shutil.rmtree(OUT)
            stage.rename(OUT)
    print(f"已核对两份 Skill 和 {len(list(SDK.glob('*.md')))} 份 SDK 文档：{OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
