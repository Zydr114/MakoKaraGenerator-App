"""Install from local fixtures without network access or changes to the user's PATH."""

import hashlib
import os
import platform
from pathlib import Path
import subprocess
import tarfile
import tempfile
import unittest
import zipfile


SCRIPTS = Path(__file__).resolve().parents[1] / "scripts"
WINDOWS = os.name == "nt"
EXE = "mkfx.exe" if WINDOWS else "mkfx"
ASSET = "mkfx-win-x64.zip" if WINDOWS else "mkfx-linux-x64.tar.gz"


@unittest.skipUnless(platform.machine().lower() in {"amd64", "x86_64"} and
                     (platform.system() == "Linux" or (WINDOWS and "MKFX_TEST_EXE" in os.environ)),
                     "requires Linux x64 or a published Windows x64 MKFX_TEST_EXE")
class Install(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.root = Path(tmp.name)
        cls.sums = cls.root / "SHA256SUMS.txt"
        cls.archive = cls.root / ASSET
        cls.installed = cls.root / "install dir" / EXE
        cls.installed.parent.mkdir()
        if WINDOWS:
            with zipfile.ZipFile(cls.archive, "w") as archive:
                archive.write(os.environ["MKFX_TEST_EXE"], EXE)
            cls.command = ["pwsh", "-NoProfile", "-Command", """
                $ErrorActionPreference = 'Stop'
                function Invoke-WebRequest($Uri, $OutFile, [switch]$UseBasicParsing) {
                    Write-Output $Uri
                    Copy-Item ([System.Uri]$Uri).Segments[-1] $OutFile
                }
                & $env:INSTALLER -Version $env:MKFX_VERSION -InstallDir $env:MKFX_INSTALL_DIR -NoPath
            """]
        else:
            script = cls.root / EXE
            script.write_text('#!/bin/sh\necho "mkfx fixture"\n')
            with tarfile.open(cls.archive, "w:gz") as archive:
                archive.add(script, EXE)
            curl = cls.root / "curl"
            curl.write_text("""#!/bin/bash
set -eu
while (($#)); do
  case "$1" in
    https://*) url="$1" ;;
    -o) cp "${url##*/}" "$2"; exit ;;
  esac
  shift
done
exit 1
""")
            curl.chmod(0o755)
            cls.command = ["bash", SCRIPTS / "install.sh"]
        cls.checksum = f"{hashlib.sha256(cls.archive.read_bytes()).hexdigest()}  {ASSET}\n"

    def install(self, version="latest", success=True):
        self.installed.write_bytes(b"old")
        env = dict(os.environ, MKFX_VERSION=version, MKFX_INSTALL_DIR=str(self.installed.parent),
                   MKFX_REPO="", MKFX_MIRROR="", INSTALLER=str(SCRIPTS / "install.ps1"))
        if not WINDOWS:
            env["PATH"] = f'{self.root}{os.pathsep}{env["PATH"]}'
        result = subprocess.run(self.command, env=env, cwd=self.root, capture_output=True, timeout=90)
        self.assertEqual(result.returncode == 0, success, result.stderr)
        self.assertEqual(self.installed.read_bytes() != b"old", success)
        return result.stdout

    def test_index_and_explicit_tags(self):
        self.sums.write_bytes(self.checksum.encode())
        default = (SCRIPTS / "cli-version.txt").read_text().strip()
        for tag in ("latest", "v0.3.0", "mkfx-v1.2.3"):
            output = self.install(tag)
            resolved = default if tag == "latest" else tag
            repo = "App" if resolved.startswith("mkfx-") else "MkfxDevKit"
            self.assertIn(f"/MakoKaraGenerator-{repo}/releases/download/{resolved}/".encode(), output)

    def test_missing_malformed_duplicate_or_mismatched_checksum_preserves_cli(self):
        self.sums.unlink(missing_ok=True)
        self.install(success=False)
        for invalid in ("", self.checksum * 2, "0" * 64 + f"  {ASSET}\n", "bad"):
            self.sums.write_bytes(invalid.encode())
            self.install(success=False)

    def test_rejects_app_channels(self):
        self.sums.write_bytes(self.checksum.encode())
        for tag in ("nightly", "../latest"):
            self.install(tag, success=False)


if __name__ == "__main__":
    unittest.main()
