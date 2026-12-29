"""Build the unmodified 2.10 reference in isolation and test old and new WordEmphasis binaries."""

import os
from pathlib import Path
import subprocess
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[2]
BASELINE = "430a6a5cb835f614ba2b7c1e9f760c8a702e2cfd"
SDK = "MakoKaraGenerator.Scripting.Abstractions"


def main():
    # No checkout, network access or binary fixtures in the repository. The commit must be
    # available locally. Keep the real package byte-identical to the one in the baseline.
    with tempfile.TemporaryDirectory(prefix="mako-sdk210-") as directory:
        output = Path(directory)
        archive = output / "source.zip"
        fixture = "backend/tests/Fixtures/ScriptEffectsV2/WordEmphasis"
        subprocess.run([
            "git", "archive", "--format=zip", "-o", str(archive), BASELINE,
            "backend/global.json", "backend/Directory.Build.props", "backend/Directory.Packages.props",
            "backend/src/Shared/OklchMath.cs", f"backend/src/{SDK}", fixture,
        ], cwd=ROOT, check=True)
        with zipfile.ZipFile(archive) as source:
            source.extractall(output)
        for path in (output / fixture).rglob("*"):
            if path.is_file() and path.read_bytes() != (ROOT / path.relative_to(output)).read_bytes():
                raise RuntimeError(f"WordEmphasis fixture differs from SDK 2.10 baseline: {path.name}")
        subprocess.run(["dotnet", "build", f"src/{SDK}", "-c", "Release", "-p:NuGetAudit=false"],
                       cwd=output / "backend", check=True)
        reference = output / f"backend/src/{SDK}/bin/Release/net10.0/{SDK}.dll"
        subprocess.run([
            "dotnet", "test", "tests/MakoKaraGenerator.Scripting.Tests", "--no-restore",
            "-p:MakoMediaPresentationEnabled=false", "--filter", "FullyQualifiedName~EffectPackageCompilationTests",
        ], env={**os.environ, "MAKO_TEST_SDK_210_REFERENCE": str(reference)}, cwd=ROOT / "backend", check=True)


if __name__ == "__main__":
    main()
