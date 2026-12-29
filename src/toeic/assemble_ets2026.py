from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from toeic.prepare_ets2026 import find_ets2026_root
from toeic.validate_test import validate_test


def build_audio_tracks(test_id: int, audio_dir: Path | None = None) -> list[dict[str, Any]]:
    """Build the 54 ordered Listening audio track entries for ETS 2026 test_id."""
    if audio_dir is None:
        audio_dir = find_ets2026_root() / "LISTENING/Audio"

    tracks: list[dict[str, Any]] = []

    for q in range(1, 32):
        part = 1 if q <= 6 else 2
        fname = f"E26-T{test_id:02d}-{q:02d}.mp3"
        src = (audio_dir / fname).as_posix()
        tracks.append({
            "key": f"q{q}",
            "label": f"Q{q}",
            "part": part,
            "src": src,
        })

    for q_start in range(32, 70, 3):
        q_end = q_start + 2
        fname = f"E26-T{test_id:02d}-{q_start:02d}-{q_end:02d}.mp3"
        src = (audio_dir / fname).as_posix()
        tracks.append({
            "key": f"q{q_start:02d}-{q_end:02d}",
            "label": f"Q{q_start}-{q_end}",
            "part": 3,
            "src": src,
        })

    for q_start in range(71, 100, 3):
        q_end = q_start + 2
        fname = f"E26-T{test_id:02d}-{q_start:02d}-{q_end:02d}.mp3"
        src = (audio_dir / fname).as_posix()
        tracks.append({
            "key": f"q{q_start:02d}-{q_end:02d}",
            "label": f"Q{q_start}-{q_end}",
            "part": 4,
            "src": src,
        })

    return tracks


def _normalize_p1_p2_options(item: dict[str, Any], is_part1: bool) -> None:
    if is_part1:
        item["options"] = {"A": "(A)", "B": "(B)", "C": "(C)", "D": "(D)"}
    else:
        item["options"] = {"A": "(A)", "B": "(B)", "C": "(C)"}


def _normalize_group_id(prefix_num: int, span: int) -> str:
    return f"q{prefix_num}-{prefix_num + span - 1}"


def assemble_test(test_id: int, out_root: Path = Path("extracted/ets-2026")) -> list[str]:
    """Assemble parts/*.json into extracted/ets-2026/test-XX/test.json and validate it."""
    test_dir = out_root / f"test-{test_id:02d}"
    parts_dir = test_dir / "parts"

    required_base = [
        "listening_p1_2.json",
        "listening_p3.json",
        "listening_p4.json",
        "reading_p5_6.json",
        "reading_p7_a.json",
    ]
    if (parts_dir / "reading_p7_b1.json").is_file() or not (parts_dir / "reading_p7_b.json").is_file():
        p7b_slices = ["reading_p7_b1.json", "reading_p7_b2.json", "reading_p7_b3.json"]
    else:
        p7b_slices = ["reading_p7_b.json"]

    required_slices = required_base + p7b_slices
    missing_files = [name for name in required_slices if not (parts_dir / name).is_file()]
    if missing_files:
        return [f"Missing slice file(s) in {parts_dir}: {', '.join(missing_files)}"]

    def _load(name: str) -> dict[str, Any]:
        return json.loads((parts_dir / name).read_text(encoding="utf-8"))

    p12 = _load("listening_p1_2.json")
    p3 = _load("listening_p3.json")
    p4 = _load("listening_p4.json")
    p56 = _load("reading_p5_6.json")
    p7a = _load("reading_p7_a.json")
    p7b_parts = [_load(name) for name in p7b_slices]

    part1 = p12["part1"]
    for item in part1:
        _normalize_p1_p2_options(item, is_part1=True)

    part2 = p12["part2"]
    for item in part2:
        _normalize_p1_p2_options(item, is_part1=False)

    part3 = p3["part3"]
    for idx, g in enumerate(part3):
        q_start = 32 + idx * 3
        g["group_id"] = f"q{q_start:02d}-{q_start + 2:02d}"

    part4 = p4["part4"]
    for idx, g in enumerate(part4):
        q_start = 71 + idx * 3
        g["group_id"] = f"q{q_start:02d}-{q_start + 2:02d}"

    part5 = p56["part5"]
    part6 = p56["part6"]
    for idx, g in enumerate(part6):
        q_start = 131 + idx * 4
        g["group_id"] = _normalize_group_id(q_start, 4)

    part7 = list(p7a["part7"])
    for pb in p7b_parts:
        part7.extend(pb["part7"])
    for g in part7:
        qs = g.get("questions") or []
        if qs:
            first_q = qs[0]["number"]
            last_q = qs[-1]["number"]
            g["group_id"] = f"q{first_q}-{last_q}"

    assembled = {
        "id": f"ets-2026-test-{test_id:02d}",
        "book": "ets-2026",
        "test_id": test_id,
        "title": f"ETS TOEIC 2026 - Test {test_id:02d}",
        "audio_tracks": build_audio_tracks(test_id),
        "missing_notes": [],
        "listening": {
            "part1": part1,
            "part2": part2,
            "part3": part3,
            "part4": part4,
        },
        "reading": {
            "part5": part5,
            "part6": part6,
            "part7": part7,
        },
    }

    out_path = test_dir / "test.json"
    out_path.write_text(json.dumps(assembled, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return validate_test(test_id, out_root)


def update_index(extracted_root: Path = Path("extracted")) -> None:
    """Update extracted/index.json across Hackers TOEIC 3, Hackers TOEIC 2, and ETS TOEIC 2026."""
    index_path = extracted_root / "index.json"
    existing_h3_notes: dict[int, list[str]] = {}
    if index_path.is_file():
        old = json.loads(index_path.read_text(encoding="utf-8"))
        for entry in old.get("tests", []):
            if entry.get("book", "hackers-3") == "hackers-3":
                existing_h3_notes[int(entry["test_id"])] = entry.get("missing_notes", [])

    tests: list[dict[str, Any]] = []

    # 1. Hackers TOEIC 3 (10 tests under extracted/test-01..10)
    for t in range(1, 11):
        test_dir = extracted_root / f"test-{t:02d}"
        json_path = test_dir / "test.json"
        if not json_path.is_file():
            continue
        data = json.loads(json_path.read_text(encoding="utf-8"))
        manifest_path = test_dir / "images/manifest.json"
        img_count = len(json.loads(manifest_path.read_text(encoding="utf-8"))) if manifest_path.is_file() else 0
        tests.append({
            "id": f"hackers-3-test-{t:02d}",
            "book": "hackers-3",
            "test_id": t,
            "title": data.get("title", f"Hackers TOEIC 3 - Test {t:02d}"),
            "base_dir": f"extracted/test-{t:02d}",
            "json_path": f"test-{t:02d}/test.json",
            "audio_file": data.get("audio_file", f"Hacker 3/AUDIO/TEST {t}.mp3"),
            "audio_asset": f"H3-TEST-{t:02d}.mp3",
            "question_count": 200,
            "image_count": img_count,
            "complete": True,
            "missing_notes": existing_h3_notes.get(t, data.get("missing_notes", [])),
        })

    # 2. Hackers TOEIC 2 (up to 10 tests under extracted/hackers-2/test-01..10)
    h2_root = extracted_root / "hackers-2"
    for t in range(1, 11):
        test_dir = h2_root / f"test-{t:02d}"
        json_path = test_dir / "test.json"
        if not json_path.is_file():
            continue
        data = json.loads(json_path.read_text(encoding="utf-8"))
        manifest_path = test_dir / "images/manifest.json"
        img_count = len(json.loads(manifest_path.read_text(encoding="utf-8"))) if manifest_path.is_file() else 0
        tests.append({
            "id": f"hackers-2-test-{t:02d}",
            "book": "hackers-2",
            "test_id": t,
            "title": data.get("title", f"Hackers TOEIC 2 - Test {t:02d}"),
            "base_dir": f"extracted/hackers-2/test-{t:02d}",
            "json_path": f"hackers-2/test-{t:02d}/test.json",
            "audio_file": data.get("audio_file", f"HACKER 2/AUDIO HACKER/TEST {t}.mp3"),
            "audio_asset": f"H2-TEST-{t:02d}.mp3",
            "question_count": 200,
            "image_count": img_count,
            "complete": len(validate_test(t, h2_root)) == 0,
            "missing_notes": data.get("missing_notes", []),
        })

    # 3. ETS TOEIC 2026 (up to 10 tests under extracted/ets-2026/test-01..10)
    ets_root = extracted_root / "ets-2026"
    for t in range(1, 11):
        test_dir = ets_root / f"test-{t:02d}"
        json_path = test_dir / "test.json"
        if not json_path.is_file():
            continue
        data = json.loads(json_path.read_text(encoding="utf-8"))
        manifest_path = test_dir / "images/manifest.json"
        img_count = len(json.loads(manifest_path.read_text(encoding="utf-8"))) if manifest_path.is_file() else 0
        tests.append({
            "id": f"ets-2026-test-{t:02d}",
            "book": "ets-2026",
            "test_id": t,
            "title": data.get("title", f"ETS TOEIC 2026 - Test {t:02d}"),
            "base_dir": f"extracted/ets-2026/test-{t:02d}",
            "json_path": f"ets-2026/test-{t:02d}/test.json",
            "audio_tracks_count": len(data.get("audio_tracks", [])),
            "question_count": 200,
            "image_count": img_count,
            "complete": len(validate_test(t, ets_root)) == 0,
            "missing_notes": data.get("missing_notes", []),
        })

    # 4. ETS TOEIC 2027 (up to 10 tests under extracted/ets-2027/test-01..10)
    ets27_root = extracted_root / "ets-2027"
    for t in range(1, 11):
        test_dir = ets27_root / f"test-{t:02d}"
        json_path = test_dir / "test.json"
        if not json_path.is_file():
            continue
        data = json.loads(json_path.read_text(encoding="utf-8"))
        manifest_path = test_dir / "images/manifest.json"
        img_count = len(json.loads(manifest_path.read_text(encoding="utf-8"))) if manifest_path.is_file() else 0
        tests.append({
            "id": f"ets-2027-test-{t:02d}",
            "book": "ets-2027",
            "test_id": t,
            "title": data.get("title", f"ETS TOEIC 2027 - Test {t:02d}"),
            "base_dir": f"extracted/ets-2027/test-{t:02d}",
            "json_path": f"ets-2027/test-{t:02d}/test.json",
            "audio_file": data.get("audio_file"),
            "audio_asset": f"E27-TEST-{t:02d}.mp3",
            "question_count": 200,
            "image_count": img_count,
            "complete": len(validate_test(t, ets27_root)) == 0,
            "missing_notes": data.get("missing_notes", []),
        })

    catalog = {
        "books": [
            {
                "id": "hackers-3",
                "title": "Hackers TOEIC 3",
                "audio_release_base": "https://github.com/Conca979/TOEIC/releases/download/audio-hackers-3",
            },
            {
                "id": "hackers-2",
                "title": "Hackers TOEIC 2",
                "audio_release_base": "https://github.com/Conca979/TOEIC/releases/download/audio-hackers-2",
            },
            {
                "id": "ets-2026",
                "title": "ETS TOEIC 2026",
                "audio_release_base": "https://github.com/Conca979/TOEIC/releases/download/audio-ets-2026",
            },
            {
                "id": "ets-2027",
                "title": "ETS TOEIC 2027",
                "audio_release_base": "https://github.com/Conca979/TOEIC/releases/download/audio-ets-2027",
            },
        ],
        "tests": tests,
    }
    index_path.write_text(json.dumps(catalog, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Updated {index_path}: {len(tests)} total tests across {len(catalog['books'])} books.")


def main() -> None:
    parser = argparse.ArgumentParser(description="Assemble ETS 2026 test JSONs and update extracted/index.json.")
    parser.add_argument("--test", type=int, help="Assemble single ETS 2026 test (1..10)")
    parser.add_argument("--all", action="store_true", help="Assemble all ETS 2026 tests 1..10")
    parser.add_argument("--update-index", action="store_true", help="Rebuild extracted/index.json for all books")
    parser.add_argument("--root", type=Path, default=Path("extracted/ets-2026"))
    args = parser.parse_args()

    if not args.test and not args.all and not args.update_index:
        parser.error("Specify --test N, --all, or --update-index")

    any_failed = False
    if args.test or args.all:
        targets = list(range(1, 11)) if args.all else [args.test]
        for t in targets:
            errs = assemble_test(t, args.root)
            if errs:
                any_failed = True
                print(f"INVALID ets-2026/test-{t:02d} ({len(errs)} error(s)):")
                for e in errs[:20]:
                    print(f"  - {e}")
            else:
                print(f"VALID ets-2026/test-{t:02d} (200/200 questions + 54/54 audio tracks)")

    if args.update_index:
        update_index(Path("extracted"))

    sys.exit(1 if any_failed else 0)


if __name__ == "__main__":
    main()
