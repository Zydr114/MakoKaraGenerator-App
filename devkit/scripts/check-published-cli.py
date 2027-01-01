#!/usr/bin/env python3
"""Check the CLI in an empty directory, with no executable or SDK on PATH."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile


def smoke(exe: Path, directory: Path) -> dict:
    env = dict(os.environ, PATH="", MKFX_CACHE_DIR=str(directory / "cache"),
               DOTNET_ROOT=str(directory / "empty"), DOTNET_MULTILEVEL_LOOKUP="0",
               DOTNET_BUNDLE_EXTRACT_BASE_DIR=str(directory / "bundle"))

    def invoke(*args):
        print("mkfx", *args, flush=True)
        result = subprocess.run([exe, *args, "--json"], env=env, cwd=directory,
                                stdout=subprocess.PIPE, timeout=180)
        if result.returncode:
            print(result.stdout.decode("utf-8", errors="replace"), file=sys.stderr)
            result.check_returncode()
        return json.loads(result.stdout)

    doctor = invoke("doctor")
    if not doctor["ok"] or not doctor["scriptSdk"]["ready"] or not doctor["embeddedFont"]["ready"]:
        raise RuntimeError(doctor)
    api = invoke("api", "TextOutput.RequestReplacement", "--exact")
    if "visuals.replacement" not in api["results"][0]["contract"]["requires"]:
        raise RuntimeError("Embedded SDK query failed")
    for template in ("controller", "visual", "graph", "material", "hybrid"):
        name = "pkg-" + template
        invoke("init", name, "--template", template)
        invoke("check", name, "--compile", "--strict")
        invoke("pack", name, "-o", name + ".mkfx", "--strict")
    package = invoke("inspect", "pkg-controller.mkfx")
    if package["sdkVersion"] != doctor["sdkVersion"]:
        raise RuntimeError("Template and compiler SDKs differ")
    if doctor["vulkanReady"]:
        invoke("verify", "pkg-controller", "--backend", "vulkan", "--layout", "both",
               "--debug-overlay", "-o", "out")
        for layout in ("single", "double"):
            if not (directory / "out" / layout / "default-contact-sheet.png").stat().st_size:
                raise RuntimeError(f"Empty {layout} preview")
    return {
        "commit": os.environ.get("GITHUB_SHA"),
        "cliVersion": doctor["cliVersion"],
        "engineVersion": doctor["engineVersion"],
        "sdkVersion": doctor["sdkVersion"],
        "analysisRulesVersion": doctor["scriptSdk"]["analysisRulesVersion"],
        "packageVersion": package["packageVersion"],
        "shaderProfile": package["shaderProfile"],
    }


if __name__ == "__main__":
    source = Path(sys.argv[1])
    with tempfile.TemporaryDirectory() as tmp:
        isolated = Path(tmp) / source.name
        shutil.copy2(source, isolated)
        summary = smoke(isolated, Path(tmp))
    Path(sys.argv[2]).write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8", newline="\n")
