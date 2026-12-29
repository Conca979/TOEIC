from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from toeic.assemble_ets2026 import update_index
from toeic.validate_test import validate_test


def _normalize_p1_p2_options(item: dict[str, Any], is_part1: bool) -> None:
    if is_part1:
        item["options"] = {"A": "(A)", "B": "(B)", "C": "(C)", "D": "(D)"}
    else:
        item["options"] = {"A": "(A)", "B": "(B)", "C": "(C)"}


def assemble_test(test_id: int, out_root: Path = Path("extracted/hackers-2")) -> list[str]:
    """Assemble parts/*.json into extracted/hackers-2/test-XX/test.json and validate it."""
    test_dir = out_root / f"test-{test_id:02d}"
    parts_dir = test_dir / "parts"
    required = [
        "listening.json",
        "reading_p5_6.json",
        "reading_p7_a.json",
        "reading_p7_b.json",
    ]
    missing = [name for name in required if not (parts_dir / name).is_file()]
    if missing:
        return [f"Missing slice file(s) in {parts_dir}: {', '.join(missing)}"]

    def _load(name: str) -> dict[str, Any]:
        return json.loads((parts_dir / name).read_text(encoding="utf-8"))

    lis = _load("listening.json")
    p56 = _load("reading_p5_6.json")
    p7a = _load("reading_p7_a.json")
    p7b = _load("reading_p7_b.json")

    part1 = lis["part1"]
    for item in part1:
        _normalize_p1_p2_options(item, is_part1=True)

    part2 = lis["part2"]
    for item in part2:
        _normalize_p1_p2_options(item, is_part1=False)

    part3 = lis["part3"]
    for idx, g in enumerate(part3):
        q_start = 32 + idx * 3
        g["group_id"] = f"q{q_start:02d}-{q_start + 2:02d}"

    part4 = lis["part4"]
    for idx, g in enumerate(part4):
        q_start = 71 + idx * 3
        g["group_id"] = f"q{q_start:02d}-{q_start + 2:02d}"

    part5 = p56["part5"]
    part6 = p56["part6"]
    for idx, g in enumerate(part6):
        q_start = 131 + idx * 4
        g["group_id"] = f"q{q_start}-{q_start + 3}"

    part7 = list(p7a["part7"]) + list(p7b["part7"])
    for g in part7:
        qs = g.get("questions") or []
        if qs:
            g["group_id"] = f"q{qs[0]['number']}-{qs[-1]['number']}"

    assembled = {
        "id": f"hackers-2-test-{test_id:02d}",
        "book": "hackers-2",
        "test_id": test_id,
        "title": f"Hackers TOEIC 2 - Test {test_id:02d}",
        "audio_file": f"HACKER 2/AUDIO HACKER/TEST {test_id}.mp3",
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


def main() -> None:
    parser = argparse.ArgumentParser(description="Assemble Hackers TOEIC 2 test JSONs and update extracted/index.json.")
    parser.add_argument("--test", type=int, help="Assemble single Hackers 2 test (1..10)")
    parser.add_argument("--all", action="store_true", help="Assemble all Hackers 2 tests 1..10")
    parser.add_argument("--update-index", action="store_true", help="Rebuild extracted/index.json for all books")
    parser.add_argument("--root", type=Path, default=Path("extracted/hackers-2"))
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
                print(f"INVALID hackers-2/test-{t:02d} ({len(errs)} error(s)):")
                for e in errs[:20]:
                    print(f"  - {e}")
            else:
                print(f"VALID hackers-2/test-{t:02d} (200/200 questions verified)")

    if args.update_index:
        update_index(Path("extracted"))

    sys.exit(1 if any_failed else 0)


if __name__ == "__main__":
    main()
