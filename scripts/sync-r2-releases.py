#!/usr/bin/env python3
"""Sync GitHub Nightly and top-N SemVer formal releases to Cloudflare R2 and update manifest.json."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import tempfile
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

SEMVER_TAG_RE = re.compile(r"^v(\d+)\.(\d+)\.(\d+)$")
NIGHTLY_COMMIT_RE = re.compile(r"\*\*Commit\*\*:\s*`([0-9a-f]{40})`\s*\(`([0-9a-f]{7,12})`\)")
NIGHTLY_BASE_VERSION_RE = re.compile(r"\*\*Base Version\*\*:\s*`([^`]+)`")
NIGHTLY_BUILT_RE = re.compile(r"\*\*Built\*\*:\s*(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})\s+UTC")
NIGHTLY_ASSET_VERSION_RE = re.compile(
    r"^MakoKaraGenerator-(.+)-(?:x86_64\.AppImage|windows-x64\.zip)$"
)
SHA256_LINE_RE = re.compile(r"^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$")

IMMUTABLE_CACHE_CONTROL = "public, max-age=31536000, immutable"
NO_CACHE_CONTROL = "no-cache, max-age=0, must-revalidate"
DEFAULT_MAX_RELEASES = 3
MANAGED_PREFIXES = ("nightly/", "releases/")


@dataclass(frozen=True)
class SyncAsset:
    key: str
    name: str
    size: int
    sha256: str | None
    download_url: str
    content_type: str
    cache_control: str
    platform: str | None = None

    def to_manifest_dict(self, public_base_url: str) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "name": self.name,
            "key": self.key,
            "url": f"{public_base_url}/{self.key}",
            "size": self.size,
        }
        if self.platform is not None:
            payload["platform"] = self.platform
        if self.sha256 is not None:
            payload["sha256"] = self.sha256
        if self.platform is not None:
            payload["contentType"] = self.content_type
        return payload


def parse_semver_tag(tag_name: str) -> tuple[int, int, int] | None:
    match = SEMVER_TAG_RE.fullmatch(tag_name.strip())
    if not match:
        return None
    return (int(match.group(1)), int(match.group(2)), int(match.group(3)))


def parse_asset_digest(digest: str | None) -> str | None:
    if not digest:
        return None
    prefix, sep, value = digest.partition(":")
    if sep == ":" and prefix.lower() == "sha256" and re.fullmatch(r"[0-9a-fA-F]{64}", value):
        return value.lower()
    return None


def parse_sha256sums_text(content: str) -> dict[str, str]:
    sums: dict[str, str] = {}
    for line in content.splitlines():
        line = line.strip()
        if not line:
            continue
        match = SHA256_LINE_RE.fullmatch(line)
        if match:
            sums[match.group(2)] = match.group(1).lower()
    return sums


def classify_release_assets(
    raw_assets: list[dict[str, Any]],
    key_prefix: str,
    *,
    checksums_immutable: bool,
) -> tuple[dict[str, SyncAsset], SyncAsset | None]:
    platforms: dict[str, SyncAsset] = {}
    sha256sums: SyncAsset | None = None

    for asset in raw_assets:
        name = str(asset.get("name") or "")
        size = int(asset.get("size") or 0)
        download_url = str(asset.get("browser_download_url") or "")
        sha256 = parse_asset_digest(asset.get("digest"))
        if not name or not download_url:
            continue

        if name.endswith("-x86_64.AppImage"):
            platforms["linux"] = SyncAsset(
                key=f"{key_prefix}/{name}",
                name=name,
                size=size,
                sha256=sha256,
                download_url=download_url,
                content_type=str(asset.get("content_type") or "application/vnd.appimage"),
                cache_control=IMMUTABLE_CACHE_CONTROL,
                platform="linux-x64",
            )
        elif name.endswith("-windows-x64.zip"):
            platforms["windows"] = SyncAsset(
                key=f"{key_prefix}/{name}",
                name=name,
                size=size,
                sha256=sha256,
                download_url=download_url,
                content_type=str(asset.get("content_type") or "application/zip"),
                cache_control=IMMUTABLE_CACHE_CONTROL,
                platform="windows-x64",
            )
        elif name == "SHA256SUMS.txt":
            sha256sums = SyncAsset(
                key=f"{key_prefix}/{name}",
                name=name,
                size=size,
                sha256=sha256,
                download_url=download_url,
                content_type="text/plain; charset=utf-8",
                cache_control=IMMUTABLE_CACHE_CONTROL if checksums_immutable else NO_CACHE_CONTROL,
                platform=None,
            )

    return platforms, sha256sums


def parse_nightly_metadata(
    release: dict[str, Any],
    platforms: dict[str, SyncAsset],
) -> dict[str, Any]:
    body = str(release.get("body") or "")

    commit_sha: str | None = None
    short_sha: str | None = None
    commit_match = NIGHTLY_COMMIT_RE.search(body)
    if commit_match:
        commit_sha = commit_match.group(1)
        short_sha = commit_match.group(2)

    base_version: str | None = None
    base_match = NIGHTLY_BASE_VERSION_RE.search(body)
    if base_match:
        base_version = base_match.group(1).strip()

    built_at: str | None = None
    built_match = NIGHTLY_BUILT_RE.search(body)
    if built_match:
        dt = datetime.strptime(built_match.group(1), "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc)
        built_at = dt.isoformat().replace("+00:00", "Z")
    else:
        asset_times = [
            str(asset.get("updated_at"))
            for asset in release.get("assets") or []
            if asset.get("updated_at")
        ]
        if asset_times:
            built_at = max(asset_times)
        else:
            built_at = release.get("created_at") or release.get("published_at")

    artifact_version: str | None = None
    for key in ("linux", "windows"):
        asset = platforms.get(key)
        if asset:
            ver_match = NIGHTLY_ASSET_VERSION_RE.fullmatch(asset.name)
            if ver_match:
                artifact_version = ver_match.group(1)
                break
    if not artifact_version and base_version and short_sha:
        artifact_version = f"{base_version}-{short_sha}"

    return {
        "version": artifact_version,
        "baseVersion": base_version,
        "commitSha": commit_sha,
        "shortSha": short_sha,
        "builtAt": built_at,
    }


def select_releases(
    releases: list[dict[str, Any]],
    *,
    max_releases: int = DEFAULT_MAX_RELEASES,
) -> tuple[dict[str, Any] | None, list[tuple[tuple[int, int, int], dict[str, Any]]]]:
    nightly_release: dict[str, Any] | None = None
    formal_candidates: list[tuple[tuple[int, int, int], dict[str, Any]]] = []

    for release in releases:
        if release.get("draft"):
            continue
        tag_name = str(release.get("tag_name") or "")
        if tag_name == "nightly":
            nightly_release = release
            continue
        if release.get("prerelease"):
            continue
        semver = parse_semver_tag(tag_name)
        if semver is None:
            continue
        formal_candidates.append((semver, release))

    formal_candidates.sort(key=lambda item: item[0], reverse=True)
    return nightly_release, formal_candidates[:max_releases]


def build_sync_plan(
    releases: list[dict[str, Any]],
    *,
    repository: str,
    public_base_url: str,
    max_releases: int = DEFAULT_MAX_RELEASES,
    generated_at: str | None = None,
) -> tuple[list[SyncAsset], dict[str, Any]]:
    base_url = public_base_url.rstrip("/")
    nightly_raw, formal_top = select_releases(releases, max_releases=max_releases)

    desired_assets: list[SyncAsset] = []

    nightly_entry: dict[str, Any] | None = None
    if nightly_raw is not None:
        platforms, sha256sums = classify_release_assets(
            list(nightly_raw.get("assets") or []),
            "nightly",
            checksums_immutable=False,
        )
        if platforms:
            for key in ("linux", "windows"):
                if key in platforms:
                    desired_assets.append(platforms[key])
            if sha256sums is not None:
                desired_assets.append(sha256sums)

            meta = parse_nightly_metadata(nightly_raw, platforms)
            nightly_entry = {
                "tag": "nightly",
                "name": str(nightly_raw.get("name") or "Nightly Build (main)"),
                "version": meta["version"],
                "baseVersion": meta["baseVersion"],
                "commitSha": meta["commitSha"],
                "shortSha": meta["shortSha"],
                "builtAt": meta["builtAt"],
                "releaseUrl": str(nightly_raw.get("html_url") or ""),
                "sha256sums": sha256sums.to_manifest_dict(base_url) if sha256sums else None,
                "assets": {
                    platform_key: platforms[platform_key].to_manifest_dict(base_url)
                    for platform_key in ("linux", "windows")
                    if platform_key in platforms
                },
            }

    release_entries: list[dict[str, Any]] = []
    for semver, release in formal_top:
        tag_name = str(release["tag_name"])
        platforms, sha256sums = classify_release_assets(
            list(release.get("assets") or []),
            f"releases/{tag_name}",
            checksums_immutable=True,
        )
        if not platforms:
            continue
        for key in ("linux", "windows"):
            if key in platforms:
                desired_assets.append(platforms[key])
        if sha256sums is not None:
            desired_assets.append(sha256sums)

        release_entries.append(
            {
                "tag": tag_name,
                "name": str(release.get("name") or tag_name),
                "version": f"{semver[0]}.{semver[1]}.{semver[2]}",
                "publishedAt": release.get("published_at") or release.get("created_at"),
                "releaseUrl": str(release.get("html_url") or ""),
                "sha256sums": sha256sums.to_manifest_dict(base_url) if sha256sums else None,
                "assets": {
                    platform_key: platforms[platform_key].to_manifest_dict(base_url)
                    for platform_key in ("linux", "windows")
                    if platform_key in platforms
                },
            }
        )

    timestamp = generated_at or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    manifest = {
        "schemaVersion": 1,
        "generatedAt": timestamp,
        "repository": repository,
        "publicBaseUrl": base_url,
        "nightly": nightly_entry,
        "releases": release_entries,
    }
    return desired_assets, manifest


def fetch_github_releases(repository: str, gh_token: str | None) -> list[dict[str, Any]]:
    releases: list[dict[str, Any]] = []
    page = 1
    while True:
        url = f"https://api.github.com/repos/{repository}/releases?per_page=100&page={page}"
        headers = {
            "Accept": "application/vnd.github+json",
            "User-Agent": "MakoKaraGenerator-R2-Sync/1.0",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        if gh_token:
            headers["Authorization"] = f"Bearer {gh_token}"

        request = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(request, timeout=30) as response:
            batch = json.loads(response.read().decode("utf-8"))
        if not batch:
            break
        releases.extend(batch)
        if len(batch) < 100:
            break
        page += 1
    return releases


def list_managed_r2_objects(s3_client: Any, bucket: str) -> dict[str, int]:
    objects: dict[str, int] = {}
    paginator = s3_client.get_paginator("list_objects_v2")
    for prefix in MANAGED_PREFIXES:
        for page in paginator.paginate(Bucket=bucket, Prefix=prefix):
            for obj in page.get("Contents") or []:
                objects[str(obj["Key"])] = int(obj["Size"])
    return objects


def object_matches_remote(
    s3_client: Any,
    bucket: str,
    asset: SyncAsset,
    existing_objects: dict[str, int],
) -> bool:
    if existing_objects.get(asset.key) != asset.size:
        return False
    if asset.sha256 is None:
        return False
    try:
        head = s3_client.head_object(Bucket=bucket, Key=asset.key)
    except Exception:
        return False
    metadata = {k.lower(): v for k, v in (head.get("Metadata") or {}).items()}
    return metadata.get("sha256", "").lower() == asset.sha256.lower()


def download_and_verify_asset(asset: SyncAsset, dest_path: Path, *, max_attempts: int = 3) -> str:
    last_error: Exception | None = None
    for attempt in range(1, max_attempts + 1):
        try:
            request = urllib.request.Request(
                asset.download_url,
                headers={"User-Agent": "MakoKaraGenerator-R2-Sync/1.0"},
            )
            hasher = hashlib.sha256()
            bytes_written = 0
            with urllib.request.urlopen(request, timeout=300) as response, dest_path.open("wb") as out:
                while True:
                    chunk = response.read(1024 * 1024)
                    if not chunk:
                        break
                    out.write(chunk)
                    hasher.update(chunk)
                    bytes_written += len(chunk)

            actual_sha256 = hasher.hexdigest()
            if asset.size and bytes_written != asset.size:
                raise RuntimeError(
                    f"Size mismatch for {asset.name}: got {bytes_written} bytes, expected {asset.size}"
                )
            if asset.sha256 and actual_sha256 != asset.sha256:
                raise RuntimeError(
                    f"SHA-256 mismatch for {asset.name}: got {actual_sha256}, expected {asset.sha256}"
                )
            return actual_sha256
        except (urllib.error.URLError, TimeoutError, OSError, RuntimeError) as exc:
            last_error = exc
            if dest_path.exists():
                dest_path.unlink()
            if attempt < max_attempts:
                time.sleep(2 * attempt)
                continue
            raise RuntimeError(f"Failed to download {asset.download_url}: {last_error}") from exc
    raise RuntimeError(f"Failed to download {asset.download_url}: {last_error}")


def backfill_sha256_from_local_checksums(
    desired_assets: list[SyncAsset],
    manifest: dict[str, Any],
    downloaded_sha256sums: dict[str, str],
) -> None:
    """Verify and fill SHA-256 values from SHA256SUMS.txt if GitHub asset digest was absent."""
    by_prefix: dict[str, dict[str, str]] = {}
    for key, text in downloaded_sha256sums.items():
        prefix = key.rsplit("/", 1)[0]
        by_prefix[prefix] = parse_sha256sums_text(text)

    for idx, asset in enumerate(desired_assets):
        if asset.name == "SHA256SUMS.txt":
            continue
        prefix = asset.key.rsplit("/", 1)[0]
        expected = by_prefix.get(prefix, {}).get(asset.name)
        if expected and asset.sha256 and expected != asset.sha256:
            raise RuntimeError(
                f"SHA256SUMS.txt mismatch for {asset.key}: {expected} != {asset.sha256}"
            )
        if expected and asset.sha256 is None:
            desired_assets[idx] = SyncAsset(
                key=asset.key,
                name=asset.name,
                size=asset.size,
                sha256=expected,
                download_url=asset.download_url,
                content_type=asset.content_type,
                cache_control=asset.cache_control,
                platform=asset.platform,
            )

    def update_manifest_entry(entry: dict[str, Any] | None) -> None:
        if not entry:
            return
        sums_info = entry.get("sha256sums")
        if not sums_info:
            return
        prefix = str(sums_info["key"]).rsplit("/", 1)[0]
        parsed = by_prefix.get(prefix, {})
        for asset_info in (entry.get("assets") or {}).values():
            name = asset_info.get("name")
            if name in parsed and not asset_info.get("sha256"):
                asset_info["sha256"] = parsed[name]

    update_manifest_entry(manifest.get("nightly"))
    for rel in manifest.get("releases") or []:
        update_manifest_entry(rel)


def sync_to_r2(
    s3_client: Any,
    bucket: str,
    desired_assets: list[SyncAsset],
    manifest: dict[str, Any],
    *,
    dry_run: bool = False,
) -> dict[str, list[str]]:
    existing_objects = list_managed_r2_objects(s3_client, bucket)
    desired_keys = {asset.key for asset in desired_assets}
    stale_keys = sorted(set(existing_objects.keys()) - desired_keys)

    uploaded: list[str] = []
    skipped: list[str] = []

    with tempfile.TemporaryDirectory(prefix="mako-r2-sync-") as tmp_dir:
        tmp_root = Path(tmp_dir)
        downloaded_sha256sums: dict[str, str] = {}

        # Download SHA256SUMS.txt files first so we can verify/backfill asset hashes when needed.
        sums_assets = [asset for asset in desired_assets if asset.name == "SHA256SUMS.txt"]
        other_assets = [asset for asset in desired_assets if asset.name != "SHA256SUMS.txt"]

        for sums_asset in sums_assets:
            if not dry_run:
                local_sums = tmp_root / sums_asset.key
                local_sums.parent.mkdir(parents=True, exist_ok=True)
                actual_sha = download_and_verify_asset(sums_asset, local_sums)
                downloaded_sha256sums[sums_asset.key] = local_sums.read_text(encoding="utf-8")
                if object_matches_remote(s3_client, bucket, sums_asset, existing_objects):
                    skipped.append(sums_asset.key)
                    print(f"[skip] {sums_asset.key}")
                else:
                    s3_client.upload_file(
                        str(local_sums),
                        bucket,
                        sums_asset.key,
                        ExtraArgs={
                            "ContentType": sums_asset.content_type,
                            "CacheControl": sums_asset.cache_control,
                            "Metadata": {"sha256": actual_sha},
                        },
                    )
                    uploaded.append(sums_asset.key)
                    print(f"[upload] {sums_asset.key}")

        if downloaded_sha256sums:
            backfill_sha256_from_local_checksums(other_assets, manifest, downloaded_sha256sums)

        for asset in other_assets:
            if object_matches_remote(s3_client, bucket, asset, existing_objects):
                skipped.append(asset.key)
                print(f"[skip] {asset.key}")
                continue
            if dry_run:
                uploaded.append(asset.key)
                print(f"[dry-run upload] {asset.key}")
                continue

            local_path = tmp_root / asset.key
            local_path.parent.mkdir(parents=True, exist_ok=True)
            print(f"[download] {asset.download_url}")
            actual_sha = download_and_verify_asset(asset, local_path)
            s3_client.upload_file(
                str(local_path),
                bucket,
                asset.key,
                ExtraArgs={
                    "ContentType": asset.content_type,
                    "CacheControl": asset.cache_control,
                    "Metadata": {"sha256": actual_sha},
                },
            )
            uploaded.append(asset.key)
            print(f"[upload] {asset.key}")

    manifest_bytes = (json.dumps(manifest, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    if dry_run:
        print("[dry-run upload] manifest.json")
    else:
        s3_client.put_object(
            Bucket=bucket,
            Key="manifest.json",
            Body=manifest_bytes,
            ContentType="application/json; charset=utf-8",
            CacheControl=NO_CACHE_CONTROL,
        )
        print("[upload] manifest.json")

    for stale_key in stale_keys:
        if dry_run:
            print(f"[dry-run delete] {stale_key}")
        else:
            s3_client.delete_object(Bucket=bucket, Key=stale_key)
            print(f"[delete] {stale_key}")

    return {
        "uploaded": uploaded,
        "skipped": skipped,
        "deleted": stale_keys,
    }


def create_r2_client(endpoint: str, access_key_id: str, secret_access_key: str) -> Any:
    import boto3
    from botocore.config import Config

    return boto3.client(
        "s3",
        endpoint_url=endpoint.rstrip("/"),
        aws_access_key_id=access_key_id,
        aws_secret_access_key=secret_access_key,
        region_name="auto",
        config=Config(
            signature_version="s3v4",
            s3={"addressing_style": "path"},
            request_checksum_calculation="when_required",
            response_checksum_validation="when_required",
            retries={"max_attempts": 5, "mode": "standard"},
        ),
    )


def require_env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise SystemExit(f"Missing required environment variable: {name}")
    return value


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--repository",
        default=os.environ.get("GITHUB_REPOSITORY", "Zydr114/MakoKaraGenerator-App"),
    )
    parser.add_argument("--max-releases", type=int, default=DEFAULT_MAX_RELEASES)
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--manifest-out", type=Path, default=None)
    args = parser.parse_args(argv)

    if args.max_releases < 1:
        raise SystemExit("--max-releases must be >= 1")

    endpoint = require_env("R2_ENDPOINT")
    bucket = require_env("R2_BUCKET_NAME")
    access_key_id = require_env("R2_ACCESS_KEY_ID")
    secret_access_key = require_env("R2_SECRET_ACCESS_KEY")
    public_base_url = require_env("R2_PUBLIC_BASE_URL").rstrip("/")
    if not (public_base_url.startswith("https://") or public_base_url.startswith("http://")):
        raise SystemExit("R2_PUBLIC_BASE_URL must start with https:// or http://")
    gh_token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")

    releases = fetch_github_releases(args.repository, gh_token)
    desired_assets, manifest = build_sync_plan(
        releases,
        repository=args.repository,
        public_base_url=public_base_url,
        max_releases=args.max_releases,
    )

    if args.manifest_out is not None:
        args.manifest_out.parent.mkdir(parents=True, exist_ok=True)
        args.manifest_out.write_text(
            json.dumps(manifest, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )

    s3_client = create_r2_client(endpoint, access_key_id, secret_access_key)
    summary = sync_to_r2(
        s3_client,
        bucket,
        desired_assets,
        manifest,
        dry_run=args.dry_run,
    )
    print(
        f"R2 sync complete: uploaded={len(summary['uploaded'])}, "
        f"skipped={len(summary['skipped'])}, deleted={len(summary['deleted'])}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
