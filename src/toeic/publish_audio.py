from __future__ import annotations

import argparse
import concurrent.futures
import http.client
import json
import os
import re
import subprocess
import sys
import time
import urllib.parse
from dataclasses import dataclass
from pathlib import Path
from typing import Callable

DEFAULT_REPO = "Conca979/TOEIC"
UPLOAD_HOST = "uploads.github.com"
API_HOST = "api.github.com"


@dataclass(frozen=True)
class AudioAsset:
    local_path: Path
    asset_name: str
    size: int


@dataclass(frozen=True)
class BookPreset:
    book_id: str
    tag: str
    title: str
    notes: str
    source_dir: Path
    asset_namer: Callable[[Path], str]
    recursive: bool = False


def _hackers3_namer(path: Path) -> str:
    match = re.fullmatch(r"TEST\s*(\d+)\.mp3", path.name, flags=re.IGNORECASE)
    if not match:
        raise ValueError(f"Unexpected Hackers 3 audio filename: {path.name}")
    return f"H3-TEST-{int(match.group(1)):02d}.mp3"


def _hackers2_namer(path: Path) -> str:
    match = re.fullmatch(r"Test\s*(\d+)\.mp3", path.name, flags=re.IGNORECASE)
    if not match:
        raise ValueError(f"Unexpected Hackers 2 audio filename: {path.name}")
    return f"H2-TEST-{int(match.group(1)):02d}.mp3"


def _ets2027_namer(path: Path) -> str:
    match = re.fullmatch(r"Test_(\d+)_Full_\(\d+\)\.mp3", path.name, flags=re.IGNORECASE)
    if not match:
        raise ValueError(f"Unexpected ETS 2027 audio filename: {path.name}")
    return f"E27-TEST-{int(match.group(1)):02d}.mp3"


def _sanitize_basename(path: Path) -> str:
    # Keep deterministic ASCII-safe space-free asset names for GitHub Releases.
    return re.sub(r"\s+", "-", path.name.strip())


PRESETS: dict[str, BookPreset] = {
    "hackers-3": BookPreset(
        book_id="hackers-3",
        tag="audio-hackers-3",
        title="Hackers TOEIC 3 Audio",
        notes="Listening MP3 assets for Hackers TOEIC 3 (Tests 01-10, H3-TEST-01.mp3..H3-TEST-10.mp3).",
        source_dir=Path("Hacker 3/AUDIO"),
        asset_namer=_hackers3_namer,
    ),
    "ets-2026": BookPreset(
        book_id="ets-2026",
        tag="audio-ets-2026",
        title="ETS TOEIC 2026 Audio",
        notes="Listening MP3 assets for ETS TOEIC 2026 (540 tracks, E26-T01-01.mp3..E26-T10-98-100.mp3).",
        source_dir=Path("ETS_2026/ETS 2026 BẢN FULL/LISTENING/Audio"),
        asset_namer=_sanitize_basename,
    ),
    "hackers-2": BookPreset(
        book_id="hackers-2",
        tag="audio-hackers-2",
        title="Hackers TOEIC 2 Audio",
        notes="Listening MP3 assets for Hackers TOEIC 2 (H2-TEST-01.mp3..H2-TEST-10.mp3).",
        source_dir=Path("HACKER 2/AUDIO HACKER"),
        asset_namer=_hackers2_namer,
    ),
    "ets-2027": BookPreset(
        book_id="ets-2027",
        tag="audio-ets-2027",
        title="ETS TOEIC 2027 Audio",
        notes="Listening MP3 assets for ETS TOEIC 2027 (Tests 01-10, E27-TEST-01.mp3..E27-TEST-10.mp3).",
        source_dir=Path("ETS 2027/Audio"),
        asset_namer=_ets2027_namer,
        recursive=True,
    ),
}


def get_github_token() -> str:
    env_token = os.environ.get("GH_TOKEN") or os.environ.get("GITHUB_TOKEN")
    if env_token:
        return env_token.strip()
    proc = subprocess.run(
        ["gh", "auth", "token"],
        check=True,
        capture_output=True,
        text=True,
    )
    token = proc.stdout.strip()
    if not token:
        raise RuntimeError("Empty GitHub token from `gh auth token`. Run `gh auth login`.")
    return token


def _api_request(
    method: str,
    path: str,
    token: str,
    body: dict | None = None,
    host: str = API_HOST,
) -> tuple[int, dict | list | str]:
    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "toeic-publish-audio/1.0",
    }
    payload = None
    if body is not None:
        payload = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"

    conn = http.client.HTTPSConnection(host, timeout=60)
    try:
        conn.request(method, path, body=payload, headers=headers)
        resp = conn.getresponse()
        raw = resp.read().decode("utf-8", errors="replace")
        status = resp.status
    finally:
        conn.close()

    if not raw:
        return status, ""
    try:
        return status, json.loads(raw)
    except json.JSONDecodeError:
        return status, raw


def get_or_create_release(repo: str, tag: str, title: str, notes: str, token: str) -> int:
    encoded_tag = urllib.parse.quote(tag, safe="")
    status, data = _api_request("GET", f"/repos/{repo}/releases/tags/{encoded_tag}", token)
    if status == 200 and isinstance(data, dict):
        return int(data["id"])
    if status != 404:
        raise RuntimeError(f"Failed to query release {tag} (HTTP {status}): {data}")

    create_payload = {
        "tag_name": tag,
        "name": title,
        "body": notes,
        "draft": False,
        "prerelease": False,
        "make_latest": "false",
    }
    status, data = _api_request("POST", f"/repos/{repo}/releases", token, body=create_payload)
    if status not in (200, 201) or not isinstance(data, dict):
        raise RuntimeError(f"Failed to create release {tag} (HTTP {status}): {data}")
    print(f"Created release {tag} (id={data['id']})")
    return int(data["id"])


def list_release_assets(repo: str, release_id: int, token: str) -> dict[str, dict]:
    assets: dict[str, dict] = {}
    page = 1
    while True:
        status, data = _api_request(
            "GET",
            f"/repos/{repo}/releases/{release_id}/assets?per_page=100&page={page}",
            token,
        )
        if status != 200 or not isinstance(data, list):
            raise RuntimeError(f"Failed to list assets page {page} (HTTP {status}): {data}")
        if not data:
            break
        for item in data:
            assets[item["name"]] = {"id": int(item["id"]), "size": int(item["size"])}
        if len(data) < 100:
            break
        page += 1
    return assets


def delete_release_asset(repo: str, asset_id: int, token: str) -> None:
    status, data = _api_request("DELETE", f"/repos/{repo}/releases/assets/{asset_id}", token)
    if status not in (204, 404):
        raise RuntimeError(f"Failed to delete asset {asset_id} (HTTP {status}): {data}")


def upload_single_asset(
    repo: str,
    release_id: int,
    asset: AudioAsset,
    token: str,
    max_retries: int = 5,
) -> str:
    encoded_name = urllib.parse.quote(asset.asset_name, safe="")
    path = f"/repos/{repo}/releases/{release_id}/assets?name={encoded_name}"
    data_bytes = asset.local_path.read_bytes()

    for attempt in range(1, max_retries + 1):
        conn = http.client.HTTPSConnection(UPLOAD_HOST, timeout=300)
        try:
            headers = {
                "Authorization": f"Bearer {token}",
                "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
                "User-Agent": "toeic-publish-audio/1.0",
                "Content-Type": "audio/mpeg",
                "Content-Length": str(len(data_bytes)),
            }
            conn.request("POST", path, body=data_bytes, headers=headers)
            resp = conn.getresponse()
            body = resp.read().decode("utf-8", errors="replace")
            status = resp.status
        except Exception as exc:
            if attempt == max_retries:
                raise RuntimeError(f"Upload failed for {asset.asset_name}: {exc}") from exc
            time.sleep(min(2**attempt, 20))
            continue
        finally:
            conn.close()

        if status in (200, 201):
            return f"uploaded {asset.asset_name} ({asset.size:,} bytes)"

        if status == 422 and "already_exists" in body:
            # Verify whether a prior retry already landed completely.
            remote = list_release_assets(repo, release_id, token).get(asset.asset_name)
            if remote and remote["size"] == asset.size:
                return f"verified {asset.asset_name} (already present)"
            if remote:
                delete_release_asset(repo, remote["id"], token)

        if attempt == max_retries:
            raise RuntimeError(f"Upload failed for {asset.asset_name} (HTTP {status}): {body[:300]}")
        time.sleep(min(2**attempt, 20))

    raise RuntimeError(f"Exhausted retries for {asset.asset_name}")


def collect_assets(
    source_dir: Path,
    pattern: str,
    namer: Callable[[Path], str],
    recursive: bool = False,
) -> list[AudioAsset]:
    if not source_dir.is_dir():
        raise FileNotFoundError(f"Audio directory not found: {source_dir}")
    files = sorted(source_dir.rglob(pattern) if recursive else source_dir.glob(pattern))
    if not files:
        raise FileNotFoundError(f"No files matching {pattern!r} in {source_dir}")

    assets: list[AudioAsset] = []
    seen_names: set[str] = set()
    for p in files:
        if not p.is_file():
            continue
        asset_name = namer(p)
        if asset_name in seen_names:
            raise ValueError(f"Duplicate target asset name {asset_name!r} from {p}")
        seen_names.add(asset_name)
        assets.append(AudioAsset(local_path=p, asset_name=asset_name, size=p.stat().st_size))

    assets.sort(key=lambda a: a.asset_name)
    return assets


def publish(
    repo: str,
    tag: str,
    title: str,
    notes: str,
    assets: list[AudioAsset],
    workers: int,
    dry_run: bool,
    verify_only: bool,
) -> int:
    total_bytes = sum(a.size for a in assets)
    print(f"Target release: {repo}@{tag} ({len(assets)} files, {total_bytes / (1024 * 1024):.1f} MiB)")

    if dry_run:
        for sample in assets[:5]:
            print(f"  {sample.local_path.as_posix()} -> {sample.asset_name} ({sample.size:,} bytes)")
        if len(assets) > 5:
            print(f"  ... ({len(assets) - 6} more) ...")
            last = assets[-1]
            print(f"  {last.local_path.as_posix()} -> {last.asset_name} ({last.size:,} bytes)")
        return 0

    token = get_github_token()
    release_id = get_or_create_release(repo, tag, title, notes, token)
    existing = list_release_assets(repo, release_id, token)

    to_upload: list[AudioAsset] = []
    mismatched: list[tuple[AudioAsset, int]] = []
    skipped = 0

    for asset in assets:
        remote = existing.get(asset.asset_name)
        if remote is None:
            to_upload.append(asset)
        elif remote["size"] != asset.size:
            mismatched.append((asset, remote["id"]))
            to_upload.append(asset)
        else:
            skipped += 1

    print(
        f"Status before sync: {skipped} already synced, "
        f"{len(to_upload)} to upload ({len(mismatched)} size mismatch)"
    )

    if verify_only:
        return 0 if not to_upload else 1

    for asset, remote_id in mismatched:
        print(f"Deleting mismatched asset {asset.asset_name} (id={remote_id})")
        delete_release_asset(repo, remote_id, token)

    if to_upload:
        completed = 0
        failures: list[str] = []
        with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
            future_map = {
                pool.submit(upload_single_asset, repo, release_id, asset, token): asset
                for asset in to_upload
            }
            for fut in concurrent.futures.as_completed(future_map):
                asset = future_map[fut]
                try:
                    fut.result()
                    completed += 1
                    if completed == len(to_upload) or completed <= 5 or completed % 25 == 0:
                        print(f"  [{completed}/{len(to_upload)}] uploaded {asset.asset_name}")
                except Exception as exc:
                    failures.append(f"{asset.asset_name}: {exc}")
                    print(f"  ERROR: {asset.asset_name}: {exc}", file=sys.stderr)

        if failures:
            print(f"FAILED: {len(failures)} upload(s) failed.", file=sys.stderr)
            return 1

    # Final verification against remote release assets
    final_remote = list_release_assets(repo, release_id, token)
    missing = [a.asset_name for a in assets if a.asset_name not in final_remote]
    bad_size = [
        a.asset_name
        for a in assets
        if a.asset_name in final_remote and final_remote[a.asset_name]["size"] != a.size
    ]
    if missing or bad_size:
        print(
            f"VERIFICATION FAILED for {tag}: {len(missing)} missing, {len(bad_size)} bad size",
            file=sys.stderr,
        )
        return 1

    print(
        f"VERIFIED: {repo}@{tag} has all {len(assets)}/{len(assets)} assets "
        f"(total remote assets: {len(final_remote)})."
    )
    return 0


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Idempotently upload TOEIC Listening MP3 assets to GitHub Releases."
    )
    parser.add_argument(
        "--book",
        choices=[*PRESETS.keys(), "all"],
        help="Use a built-in book preset (hackers-3, ets-2026, hackers-2, or all active books)",
    )
    parser.add_argument("--tag", help="Custom GitHub Release tag (e.g. audio-ets-2027)")
    parser.add_argument("--dir", type=Path, help="Custom directory containing MP3 files")
    parser.add_argument("--title", help="Custom release title")
    parser.add_argument("--notes", help="Custom release notes")
    parser.add_argument("--pattern", default="*.mp3", help="Glob pattern inside audio dir (default: *.mp3)")
    parser.add_argument("--repo", default=DEFAULT_REPO, help=f"GitHub owner/repo (default: {DEFAULT_REPO})")
    parser.add_argument("--workers", type=int, default=4, help="Concurrent upload workers (default: 4)")
    parser.add_argument("--dry-run", action="store_true", help="Print planned uploads without calling GitHub")
    parser.add_argument("--verify-only", action="store_true", help="Verify remote assets without uploading")
    args = parser.parse_args()

    if not args.book and not (args.tag and args.dir):
        parser.error("Provide --book <preset|all> OR both --tag and --dir")

    exit_code = 0
    if args.book:
        targets = ["hackers-3", "ets-2026", "hackers-2", "ets-2027"] if args.book == "all" else [args.book]
        for book_key in targets:
            preset = PRESETS[book_key]
            assets = collect_assets(
                preset.source_dir,
                args.pattern,
                preset.asset_namer,
                recursive=preset.recursive,
            )
            rc = publish(
                repo=args.repo,
                tag=preset.tag,
                title=preset.title,
                notes=preset.notes,
                assets=assets,
                workers=args.workers,
                dry_run=args.dry_run,
                verify_only=args.verify_only,
            )
            if rc != 0:
                exit_code = rc
    else:
        title = args.title or f"Audio assets ({args.tag})"
        notes = args.notes or f"Listening MP3 assets uploaded from {args.dir.as_posix()}."
        assets = collect_assets(args.dir, args.pattern, _sanitize_basename)
        exit_code = publish(
            repo=args.repo,
            tag=args.tag,
            title=title,
            notes=notes,
            assets=assets,
            workers=args.workers,
            dry_run=args.dry_run,
            verify_only=args.verify_only,
        )

    sys.exit(exit_code)


if __name__ == "__main__":
    main()
