import hashlib
import importlib.util
import json
import sys
import unittest
from pathlib import Path
from unittest import mock

SCRIPT_PATH = Path(__file__).resolve().with_name("sync-r2-releases.py")
SPEC = importlib.util.spec_from_file_location("sync_r2_releases", SCRIPT_PATH)
assert SPEC and SPEC.loader
sync_mod = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = sync_mod
SPEC.loader.exec_module(sync_mod)


def make_asset(name: str, data: bytes, content_type: str = "application/octet-stream", updated_at: str = "2026-12-10T17:53:00Z") -> dict:
    digest = hashlib.sha256(data).hexdigest()
    return {
        "name": name,
        "size": len(data),
        "digest": f"sha256:{digest}",
        "browser_download_url": f"https://example.invalid/download/{name}",
        "content_type": content_type,
        "updated_at": updated_at,
    }


def make_formal_release(tag: str, published_at: str, *, draft: bool = False, prerelease: bool = False) -> tuple[dict, dict[str, bytes]]:
    ver = tag.lstrip("v")
    linux_name = f"MakoKaraGenerator-{ver}-x86_64.AppImage"
    win_name = f"MakoKaraGenerator-{ver}-windows-x64.zip"
    linux_bytes = f"appimage-{ver}".encode("utf-8")
    win_bytes = f"zip-{ver}".encode("utf-8")
    sums_bytes = (
        f"{hashlib.sha256(linux_bytes).hexdigest()}  {linux_name}\n"
        f"{hashlib.sha256(win_bytes).hexdigest()}  {win_name}\n"
    ).encode("utf-8")

    release = {
        "tag_name": tag,
        "name": f"MakoKara Generator {tag}",
        "draft": draft,
        "prerelease": prerelease,
        "published_at": published_at,
        "created_at": published_at,
        "html_url": f"https://github.com/Zydr114/MakoKaraGenerator-App/releases/tag/{tag}",
        "assets": [
            make_asset(linux_name, linux_bytes, "application/vnd.appimage"),
            make_asset(win_name, win_bytes, "application/zip"),
            make_asset("SHA256SUMS.txt", sums_bytes, "text/plain; charset=utf-8"),
        ],
    }
    blobs = {
        f"https://example.invalid/download/{linux_name}": linux_bytes,
        f"https://example.invalid/download/{win_name}": win_bytes,
        f"https://example.invalid/download/SHA256SUMS.txt": sums_bytes,
    }
    return release, blobs


class FakeS3Paginator:
    def __init__(self, objects: dict[str, dict]):
        self.objects = objects

    def paginate(self, *, Bucket: str, Prefix: str):
        contents = [
            {"Key": key, "Size": len(entry["body"])}
            for key, entry in sorted(self.objects.items())
            if key.startswith(Prefix)
        ]
        yield {"Contents": contents}


class FakeS3Client:
    def __init__(self, initial: dict[str, dict] | None = None):
        self.objects: dict[str, dict] = dict(initial or {})
        self.operations: list[tuple[str, str]] = []

    def get_paginator(self, name: str):
        assert name == "list_objects_v2"
        return FakeS3Paginator(self.objects)

    def head_object(self, *, Bucket: str, Key: str):
        if Key not in self.objects:
            raise KeyError(Key)
        entry = self.objects[Key]
        return {
            "ContentLength": len(entry["body"]),
            "Metadata": dict(entry.get("metadata") or {}),
        }

    def upload_file(self, filename: str, bucket: str, key: str, ExtraArgs: dict | None = None):
        extra = ExtraArgs or {}
        self.objects[key] = {
            "body": Path(filename).read_bytes(),
            "content_type": extra.get("ContentType"),
            "cache_control": extra.get("CacheControl"),
            "metadata": dict(extra.get("Metadata") or {}),
        }
        self.operations.append(("upload", key))

    def put_object(self, *, Bucket: str, Key: str, Body: bytes, ContentType: str, CacheControl: str):
        self.objects[Key] = {
            "body": Body,
            "content_type": ContentType,
            "cache_control": CacheControl,
            "metadata": {},
        }
        self.operations.append(("put", Key))

    def delete_object(self, *, Bucket: str, Key: str):
        self.objects.pop(Key, None)
        self.operations.append(("delete", Key))


class SyncR2ReleasesTests(unittest.TestCase):
    def test_select_releases_filters_non_semver_drafts_and_sorts_by_semver(self):
        r120_4, _ = make_formal_release("v0.120.4", "2026-12-04T15:00:00Z")
        r121_0, _ = make_formal_release("v0.121.0", "2026-12-06T14:00:00Z")
        r121_1, _ = make_formal_release("v0.121.1", "2026-12-07T09:00:00Z")
        # Older patch published later should still rank below v0.121.1/v0.121.0
        r119_9, _ = make_formal_release("v0.119.9", "2026-12-09T09:00:00Z")
        draft_122, _ = make_formal_release("v0.122.0", "2026-12-11T00:00:00Z", draft=True)
        pre_122, _ = make_formal_release("v0.122.0", "2026-12-11T00:00:00Z", prerelease=True)
        naist_release = {
            "tag_name": "naist-jdic-0.6.3b",
            "name": "NAIST-jdic 0.6.3b",
            "draft": False,
            "prerelease": False,
            "assets": [],
        }
        nightly = {
            "tag_name": "nightly",
            "name": "Nightly Build (main)",
            "draft": False,
            "prerelease": True,
            "assets": [],
        }

        selected_nightly, selected_formal = sync_mod.select_releases(
            [naist_release, r119_9, r120_4, draft_122, pre_122, r121_0, nightly, r121_1],
            max_releases=3,
        )

        self.assertIsNotNone(selected_nightly)
        self.assertEqual(selected_nightly["tag_name"], "nightly")
        self.assertEqual(
            [rel["tag_name"] for _, rel in selected_formal],
            ["v0.121.1", "v0.121.0", "v0.120.4"],
        )

    def test_build_sync_plan_parses_nightly_and_generates_manifest(self):
        nightly_linux = b"nightly-linux"
        nightly_win = b"nightly-win"
        nightly_sums = (
            f"{hashlib.sha256(nightly_linux).hexdigest()}  MakoKaraGenerator-0.121.1-5a81366-x86_64.AppImage\n"
            f"{hashlib.sha256(nightly_win).hexdigest()}  MakoKaraGenerator-0.121.1-5a81366-windows-x64.zip\n"
        ).encode("utf-8")
        nightly = {
            "tag_name": "nightly",
            "name": "Nightly Build (main)",
            "draft": False,
            "prerelease": True,
            "published_at": "2026-12-05T12:11:39Z",
            "created_at": "2026-12-10T17:38:47Z",
            "html_url": "https://github.com/Zydr114/MakoKaraGenerator-App/releases/tag/nightly",
            "body": (
                "Automated unstable development build from `main`.\n\n"
                "- **Commit**: `5a81366d38648879c4a0304c015d6a6268c4e8ed` (`5a81366`)\n"
                "- **Base Version**: `0.121.1`\n"
                "- **Built**: 2026-12-10 17:52:49 UTC\n"
            ),
            "assets": [
                make_asset("MakoKaraGenerator-0.121.1-5a81366-x86_64.AppImage", nightly_linux, "application/vnd.appimage"),
                make_asset("MakoKaraGenerator-0.121.1-5a81366-windows-x64.zip", nightly_win, "application/zip"),
                make_asset("SHA256SUMS.txt", nightly_sums, "text/plain; charset=utf-8"),
            ],
        }
        r121_1, _ = make_formal_release("v0.121.1", "2026-12-07T09:54:51Z")

        assets, manifest = sync_mod.build_sync_plan(
            [nightly, r121_1],
            repository="Zydr114/MakoKaraGenerator-App",
            public_base_url="https://dl.example.com/",
            generated_at="2026-12-11T00:00:00Z",
        )

        self.assertEqual(manifest["publicBaseUrl"], "https://dl.example.com")
        self.assertEqual(manifest["nightly"]["version"], "0.121.1-5a81366")
        self.assertEqual(manifest["nightly"]["builtAt"], "2026-12-10T17:52:49Z")
        self.assertEqual(
            manifest["nightly"]["assets"]["linux"]["url"],
            "https://dl.example.com/nightly/MakoKaraGenerator-0.121.1-5a81366-x86_64.AppImage",
        )
        self.assertEqual(len(manifest["releases"]), 1)
        self.assertEqual(manifest["releases"][0]["tag"], "v0.121.1")
        self.assertEqual(
            [a.key for a in assets],
            [
                "nightly/MakoKaraGenerator-0.121.1-5a81366-x86_64.AppImage",
                "nightly/MakoKaraGenerator-0.121.1-5a81366-windows-x64.zip",
                "nightly/SHA256SUMS.txt",
                "releases/v0.121.1/MakoKaraGenerator-0.121.1-x86_64.AppImage",
                "releases/v0.121.1/MakoKaraGenerator-0.121.1-windows-x64.zip",
                "releases/v0.121.1/SHA256SUMS.txt",
            ],
        )

    def test_sync_to_r2_skips_unchanged_uploads_new_updates_manifest_then_deletes_stale(self):
        r121_1, blobs_121_1 = make_formal_release("v0.121.1", "2026-12-07T09:54:51Z")
        r121_0, blobs_121_0 = make_formal_release("v0.121.0", "2026-12-06T14:28:53Z")
        r120_4, blobs_120_4 = make_formal_release("v0.120.4", "2026-12-04T15:20:00Z")
        r120_3, _ = make_formal_release("v0.120.3", "2026-12-01T10:00:00Z")

        nightly_linux = b"nightly-new-linux"
        nightly_win = b"nightly-new-win"
        nightly_sums = (
            f"{hashlib.sha256(nightly_linux).hexdigest()}  MakoKaraGenerator-0.121.1-newsha1-x86_64.AppImage\n"
            f"{hashlib.sha256(nightly_win).hexdigest()}  MakoKaraGenerator-0.121.1-newsha1-windows-x64.zip\n"
        ).encode("utf-8")
        nightly = {
            "tag_name": "nightly",
            "name": "Nightly Build (main)",
            "draft": False,
            "prerelease": True,
            "html_url": "https://github.com/Zydr114/MakoKaraGenerator-App/releases/tag/nightly",
            "body": "- **Commit**: `aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa` (`newsha1`)\n- **Base Version**: `0.121.1`\n- **Built**: 2026-12-11 01:00:00 UTC\n",
            "assets": [
                make_asset("MakoKaraGenerator-0.121.1-newsha1-x86_64.AppImage", nightly_linux, "application/vnd.appimage"),
                make_asset("MakoKaraGenerator-0.121.1-newsha1-windows-x64.zip", nightly_win, "application/zip"),
                make_asset("SHA256SUMS.txt", nightly_sums, "text/plain; charset=utf-8"),
            ],
        }

        all_blobs = {
            **blobs_121_1,
            **blobs_121_0,
            **blobs_120_4,
            "https://example.invalid/download/MakoKaraGenerator-0.121.1-newsha1-x86_64.AppImage": nightly_linux,
            "https://example.invalid/download/MakoKaraGenerator-0.121.1-newsha1-windows-x64.zip": nightly_win,
            "https://example.invalid/download/SHA256SUMS.txt": nightly_sums,
        }
        # Disambiguate per-release SHA256SUMS.txt URLs in mock download
        for rel, rel_blobs in [(r121_1, blobs_121_1), (r121_0, blobs_121_0), (r120_4, blobs_120_4)]:
            tag = rel["tag_name"]
            for asset in rel["assets"]:
                url = f"https://example.invalid/{tag}/{asset['name']}"
                old_url = asset["browser_download_url"]
                if old_url in rel_blobs:
                    all_blobs[url] = rel_blobs[old_url]
                asset["browser_download_url"] = url
        for asset in nightly["assets"]:
            url = f"https://example.invalid/nightly/{asset['name']}"
            asset["browser_download_url"] = url
        all_blobs["https://example.invalid/nightly/MakoKaraGenerator-0.121.1-newsha1-x86_64.AppImage"] = nightly_linux
        all_blobs["https://example.invalid/nightly/MakoKaraGenerator-0.121.1-newsha1-windows-x64.zip"] = nightly_win
        all_blobs["https://example.invalid/nightly/SHA256SUMS.txt"] = nightly_sums

        # Pre-populate R2 with v0.121.0 (already synced), stale v0.120.3, stale nightly, and an unrelated file
        existing_r2 = {
            "unrelated/readme.txt": {"body": b"keep-me", "metadata": {}},
            "nightly/MakoKaraGenerator-0.121.1-oldsha0-x86_64.AppImage": {"body": b"old", "metadata": {}},
            "releases/v0.120.3/MakoKaraGenerator-0.120.3-x86_64.AppImage": {"body": b"old3", "metadata": {}},
        }
        for asset in r121_0["assets"]:
            raw = all_blobs[asset["browser_download_url"]]
            existing_r2[f"releases/v0.121.0/{asset['name']}"] = {
                "body": raw,
                "metadata": {"sha256": hashlib.sha256(raw).hexdigest()},
            }

        fake_s3 = FakeS3Client(existing_r2)
        desired_assets, manifest = sync_mod.build_sync_plan(
            [nightly, r121_1, r121_0, r120_4, r120_3],
            repository="Zydr114/MakoKaraGenerator-App",
            public_base_url="https://dl.example.com",
            max_releases=3,
            generated_at="2026-12-11T01:05:00Z",
        )

        def fake_download(asset, dest_path: Path, *, max_attempts: int = 3):
            data = all_blobs[asset.download_url]
            dest_path.write_bytes(data)
            return hashlib.sha256(data).hexdigest()

        with mock.patch.object(sync_mod, "download_and_verify_asset", side_effect=fake_download):
            result = sync_mod.sync_to_r2(fake_s3, "my-bucket", desired_assets, manifest)

        self.assertEqual(
            sorted(result["skipped"]),
            [
                "releases/v0.121.0/MakoKaraGenerator-0.121.0-windows-x64.zip",
                "releases/v0.121.0/MakoKaraGenerator-0.121.0-x86_64.AppImage",
                "releases/v0.121.0/SHA256SUMS.txt",
            ],
        )
        self.assertEqual(
            result["deleted"],
            [
                "nightly/MakoKaraGenerator-0.121.1-oldsha0-x86_64.AppImage",
                "releases/v0.120.3/MakoKaraGenerator-0.120.3-x86_64.AppImage",
            ],
        )
        # Unrelated key must remain untouched
        self.assertIn("unrelated/readme.txt", fake_s3.objects)
        # manifest.json must be uploaded before deletions
        op_names = [op[0] for op in fake_s3.operations]
        put_idx = fake_s3.operations.index(("put", "manifest.json"))
        first_delete_idx = op_names.index("delete")
        self.assertLess(put_idx, first_delete_idx)

        stored_manifest = json.loads(fake_s3.objects["manifest.json"]["body"].decode("utf-8"))
        self.assertEqual([r["tag"] for r in stored_manifest["releases"]], ["v0.121.1", "v0.121.0", "v0.120.4"])
        self.assertEqual(fake_s3.objects["manifest.json"]["cache_control"], sync_mod.NO_CACHE_CONTROL)


if __name__ == "__main__":
    unittest.main()
