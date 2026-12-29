from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Any

from toeic.assemble_ets2026 import update_index
from toeic.prepare_ets2027 import ets2027_audio_relpath
from toeic.validate_test import validate_test

AI_KEY_NOTE = (
    "Answer keys verified via 2-pass Gemini Pro multimodal auditing "
    "(no official key sheet in source bundle)."
)
MIXED_KEY_NOTE = (
    "Listening answers verified via 2-pass Gemini Pro multimodal auditing "
    "(no official LC key sheet in source bundle); Reading answers match official ETS 2027 key sheets."
)


def _normalize_p1_p2_options(item: dict[str, Any], is_part1: bool) -> None:
    if is_part1:
        item["options"] = {"A": "(A)", "B": "(B)", "C": "(C)", "D": "(D)"}
    else:
        item["options"] = {"A": "(A)", "B": "(B)", "C": "(C)"}


def _normalize_p5_blank(text: str) -> str:
    # Normalize runs of hyphens/underscores (3+) to the standard 7-underscore blank token.
    s = re.sub(r"_{3,}", "_______", str(text or ""))
    s = re.sub(r"-{3,}", "_______", s)
    return s.strip()


def check_invariants(test_data: dict[str, Any], test_dir: Path) -> list[str]:
    """Enforce ETS 2027 programmatic invariants beyond validate_test."""
    errors: list[str] = []
    manifest_path = test_dir / "images/manifest.json"
    manifest: dict[str, Any] = {}
    if manifest_path.is_file():
        raw_m = json.loads(manifest_path.read_text(encoding="utf-8"))
        if isinstance(raw_m, dict):
            manifest = raw_m
        elif isinstance(raw_m, list):
            manifest = {str(x.get("filename", i)): x for i, x in enumerate(raw_m)}

    # Listening graphic checks
    for part_name in ("part3", "part4"):
        for g in test_data["listening"][part_name]:
            has_look = any(
                "look at the graphic" in (q.get("question") or "").lower()
                for q in g.get("questions", [])
            )
            img = g.get("image")
            if has_look and not img:
                errors.append(f"listening.{part_name}.{g['group_id']}: 'Look at the graphic' missing image")
            if img:
                img_path = test_dir / img
                if not img_path.is_file():
                    errors.append(f"listening.{part_name}.{g['group_id']}: missing image file {img_path}")
                img_name = Path(img).name
                if manifest and img_name not in manifest and img not in manifest:
                    errors.append(f"listening.{part_name}.{g['group_id']}: {img_name} not in manifest.json")

    # Part 5 blank invariant
    for q in test_data["reading"]["part5"]:
        q_text = q.get("question") or ""
        if "_______" not in q_text:
            errors.append(f"reading.part5.q{q['number']}: missing '_______' blank")

    # Part 6 inline [131..146] blank markers invariant
    for g in test_data["reading"]["part6"]:
        passage = g.get("passage") or ""
        for q in g.get("questions", []):
            token = f"[{q['number']}]"
            if token not in passage:
                errors.append(f"reading.part6.{g['group_id']}: passage missing marker {token}")

    # Part 7 sentence insertion [1] [2] [3] [4] invariant
    for g in test_data["reading"]["part7"]:
        combined = "\n".join(p.get("content") or "" for p in g.get("passages", []))
        for q in g.get("questions", []):
            q_text = (q.get("question") or "").lower()
            if (
                "positions marked [1]" in q_text
                or "marked [1], [2]" in q_text
                or "best place to add" in q_text
                or "where would the sentence best belong" in q_text
            ):
                missing_markers = [f"[{m}]" for m in (1, 2, 3, 4) if f"[{m}]" not in combined]
                if missing_markers:
                    errors.append(
                        f"reading.part7.{g['group_id']}.q{q['number']}: "
                        f"insertion markers missing in passage: {missing_markers}"
                    )

    return errors


def assemble_test(test_id: int, out_root: Path = Path("extracted/ets-2027")) -> list[str]:
    """Assemble parts/*.json into extracted/ets-2027/test-XX/test.json and validate."""
    test_dir = out_root / f"test-{test_id:02d}"
    parts_dir = test_dir / "parts"

    required = [
        "lc_p1_solved.json",
        "lc_p2_solved.json",
        "lc_p3_p2.json",
        "lc_p4_p2.json",
        "rc_p5_p2.json",
        "rc_p6_p2.json",
    ]
    missing = [name for name in required if not (parts_dir / name).is_file()]
    p7_files = sorted(parts_dir.glob("rc_p7_chunk_*_p2.json"))
    if not p7_files:
        missing.append("rc_p7_chunk_*_p2.json")
    if missing:
        return [f"Missing slice file(s) in {parts_dir}: {', '.join(missing)}"]

    def _load(path: Path) -> Any:
        return json.loads(path.read_text(encoding="utf-8"))

    def _unwrap(obj: Any, key: str) -> list[Any]:
        items = obj if isinstance(obj, list) else (obj.get(key) or [])
        if len(items) == 1 and isinstance(items[0], dict) and isinstance(items[0].get(key), list):
            items = items[0][key]
        return items

    def _restore_p6_markers(passage: str, qnums: list[int], fallback_passage: str = "") -> str:
        # Strip stray floating "**131.**" label lines under blanks if Pass 2 echoed printed labels.
        passage = re.sub(r"\n[ \t]*\*\*1[34]\d\.\*\*(?:[ \t]+\*\*1[34]\d\.\*\*)*[ \t]*(?=\n|$)", "", passage)
        if all(f"[{qn}]" in passage for qn in qnums):
            return passage
        blank_runs = list(re.finditer(r"(?:\[\s*\d{3}\s*\]|-{3,}|_{3,})", passage))
        if len(blank_runs) == len(qnums):
            out_parts = []
            cur = 0
            for m, qn in zip(blank_runs, qnums):
                out_parts.append(passage[cur : m.start()])
                out_parts.append(f"[{qn}]")
                cur = m.end()
            out_parts.append(passage[cur:])
            return "".join(out_parts)
        if fallback_passage and all(f"[{qn}]" in fallback_passage for qn in qnums):
            return fallback_passage
        return passage

    part1 = _unwrap(_load(parts_dir / "lc_p1_solved.json"), "part1")
    for idx, item in enumerate(part1, start=1):
        item["number"] = idx
        item["image"] = f"images/part1_q{idx:02d}.jpg"
        _normalize_p1_p2_options(item, is_part1=True)

    part2 = _unwrap(_load(parts_dir / "lc_p2_solved.json"), "part2")
    for idx, item in enumerate(part2, start=7):
        item["number"] = idx
        _normalize_p1_p2_options(item, is_part1=False)

    part3 = _unwrap(_load(parts_dir / "lc_p3_p2.json"), "part3")
    part3.sort(key=lambda g: int(g["questions"][0]["number"]) if g.get("questions") else 999)
    for idx, g in enumerate(part3):
        q_start = 32 + idx * 3
        g["group_id"] = f"q{q_start:02d}-{q_start + 2:02d}"

    part4 = _unwrap(_load(parts_dir / "lc_p4_p2.json"), "part4")
    part4.sort(key=lambda g: int(g["questions"][0]["number"]) if g.get("questions") else 999)
    for idx, g in enumerate(part4):
        q_start = 71 + idx * 3
        g["group_id"] = f"q{q_start:02d}-{q_start + 2:02d}"

    part5 = _unwrap(_load(parts_dir / "rc_p5_p2.json"), "part5")
    for q in part5:
        q["question"] = _normalize_p5_blank(q.get("question", ""))

    p6_p1_fallback: list[dict[str, Any]] = []
    p6_p1_path = parts_dir / "rc_p6_p1.json"
    if p6_p1_path.is_file():
        p6_p1_fallback = _unwrap(_load(p6_p1_path), "part6")
    part6 = _unwrap(_load(parts_dir / "rc_p6_p2.json"), "part6")
    for idx, g in enumerate(part6):
        q_start = 131 + idx * 4
        g["group_id"] = f"q{q_start}-{q_start + 3}"
        qnums = [int(q["number"]) for q in g.get("questions", []) if "number" in q]
        fb_psg = str(p6_p1_fallback[idx].get("passage", "")) if idx < len(p6_p1_fallback) else ""
        if qnums:
            g["passage"] = _restore_p6_markers(str(g.get("passage", "")), qnums, fb_psg)

    part7: list[dict[str, Any]] = []
    for p7f in p7_files:
        chunk_data = _load(p7f)
        part7.extend(_unwrap(chunk_data, "part7"))
    part7.sort(key=lambda g: g["questions"][0]["number"] if g.get("questions") else 999)
    for g in part7:
        qs = g.get("questions") or []
        if qs:
            g["group_id"] = f"q{qs[0]['number']}-{qs[-1]['number']}"
        for p in g.get("passages") or []:
            t = str(p.get("title", "")).strip()
            if len(t) >= 2 and t.startswith("*") and t.endswith("*") and not t.startswith("**"):
                p["title"] = t[1:-1].strip()

    has_official_rc_key = (parts_dir / "reading_answers.json").is_file()
    assembled = {
        "id": f"ets-2027-test-{test_id:02d}",
        "book": "ets-2027",
        "test_id": test_id,
        "title": f"ETS TOEIC 2027 - Test {test_id:02d}",
        "audio_file": ets2027_audio_relpath(test_id),
        "missing_notes": [MIXED_KEY_NOTE if has_official_rc_key else AI_KEY_NOTE],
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

    errs = validate_test(test_id, out_root)
    errs.extend(check_invariants(assembled, test_dir))
    return errs


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Assemble ETS TOEIC 2027 test JSONs and update extracted/index.json."
    )
    parser.add_argument("--test", type=int, help="Assemble single ETS 2027 test (1..10)")
    parser.add_argument("--all", action="store_true", help="Assemble all ETS 2027 tests 1..10")
    parser.add_argument("--update-index", action="store_true", help="Rebuild extracted/index.json for all books")
    parser.add_argument("--root", type=Path, default=Path("extracted/ets-2027"))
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
                print(f"INVALID ets-2027/test-{t:02d} ({len(errs)} error(s)):")
                for e in errs[:30]:
                    print(f"  - {e}")
            else:
                print(f"VALID ets-2027/test-{t:02d} (200/200 questions + invariants passed)")

    if args.update_index:
        update_index(Path("extracted"))

    sys.exit(1 if any_failed else 0)


if __name__ == "__main__":
    main()
