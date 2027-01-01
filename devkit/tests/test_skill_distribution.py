"""离线版 Skill 必须可独立复制，SDK 文档由主仓库生成。"""

import importlib.util
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "scripts/sync-sdk-docs.py"
SPEC = importlib.util.spec_from_file_location("sync_sdk_docs", SCRIPT)
sync = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(sync)


class SkillDistribution(unittest.TestCase):
    def test_stale_edition_is_rejected_without_overwriting(self):
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "skills"
            with patch.object(sync, "OUT", output), patch.object(sys, "argv", [str(SCRIPT)]):
                self.assertEqual(sync.main(), 0)
                sys.argv.append("--check")
                self.assertEqual(sync.main(), 0)
                self.assertTrue((output / sync.PV / "SKILL.md").is_file())
                author = output / sync.AUTHOR
                self.assertNotIn("../../../docs/", (author / "SKILL.md").read_text(encoding="utf-8"))
                for page in sync.SDK.glob("*.md"):
                    self.assertTrue((author / "references" / page.name).is_file())
                index = author / "references/08-api-signature-index.md"
                index.write_bytes(b"stale")
                self.assertEqual(sync.main(), 1)
                self.assertEqual(index.read_bytes(), b"stale")

    def test_new_sdk_document_cannot_replace_handwritten_reference(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "10-cli-and-verify-schema.md").touch()
            with patch.object(sync, "SDK", root), self.assertRaisesRegex(ValueError, "重名"):
                sync.assemble(root / "skills")


if __name__ == "__main__":
    unittest.main()
