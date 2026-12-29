from __future__ import annotations

import argparse
import io
import json
import re
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image
from pypdf import PdfReader

from toeic.extract_images import _find_runs, _merge_horizontal_lines, extract_page_scan

LISTENING_PDF = Path("HACKER 2/HACKER 2 LISTENING.pdf")
READING_PDF = Path("HACKER 2/HACKER 2 READING.pdf")
TRANSCRIPT_PDF = Path("HACKER 2/HACKER 2 LISTENING TRANSCRIPT.pdf")
READING_KEY_DIR = Path("HACKER 2/KEY RC HACKER 2")

HANGUL_RE = re.compile(r"[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]+")
PRONUNCIATION_RE = re.compile(
    r"(?:미국식|영국식|캐나다식|호주식)\s*발음(?:\s*[→\-–>/]+\s*(?:미국식|영국식|캐나다식|호주식)\s*발음)*",
)
HEADER_NOISE_RE = re.compile(
    r"^(?:\d{1,2}|12345678910\s*TEST.*|TEST\s*0?\d{1,2}|해커스.*|저작권자의.*)$",
    re.IGNORECASE,
)
ANSWER_PAIR_RE = re.compile(r"\b(\d{1,3})\s*\(([A-D])\)")
PART_HEADER_RE = re.compile(r"^PART\s+([1-4])$", re.IGNORECASE)
GROUP_HEADER_RE = re.compile(
    r"^Questions?\s+(\d{2})\s*[-–—]\s*(\d{2,3})\s+refer\s+to\b",
    re.IGNORECASE,
)
ITEM_NUM_RE = re.compile(r"^(\d{1,2})\s*(.*)$")
SPEAKER_RE = re.compile(r"^(M|W)(\d)?\s*:\s*(.*)$")


@dataclass
class ExtractedImage:
    test: int
    part: int
    questions: str
    page: int
    bbox: list[int]
    width: int
    height: int
    file: str
    fallback: bool = False


def _save_downscaled(
    im: Image.Image,
    out_path: Path,
    max_width: int = 1250,
    quality: int = 80,
) -> None:
    work = im.convert("L")
    if work.width > max_width:
        ratio = max_width / work.width
        work = work.resize((max_width, int(round(work.height * ratio))), Image.Resampling.LANCZOS)
    work.save(out_path, format="JPEG", quality=quality, optimize=True)


def _save_crop(
    scan: Image.Image,
    box: tuple[int, int, int, int],
    out_path: Path,
    pad: int = 6,
    max_width: int = 900,
    quality: int = 90,
) -> tuple[list[int], int, int]:
    x1, y1, x2, y2 = box
    crop_box = (
        max(0, x1 - pad),
        max(0, y1 - pad),
        min(scan.width, x2 + pad),
        min(scan.height, y2 + pad),
    )
    cropped = scan.crop(crop_box).convert("L")
    if cropped.width > max_width:
        ratio = max_width / cropped.width
        cropped = cropped.resize(
            (max_width, int(round(cropped.height * ratio))),
            Image.Resampling.LANCZOS,
        )
    cropped.save(out_path, format="JPEG", quality=quality, optimize=True)
    return list(crop_box), cropped.width, cropped.height


def _expand_speaker_label(prefix: str, num: str | None) -> str:
    base = "Man" if prefix == "M" else "Woman"
    return f"{base} {num}:" if num else f"{base}:"


def _clean_script_text(raw: str) -> str:
    s = raw.replace("\t", " ")
    s = PRONUNCIATION_RE.sub(" ", s)
    s = HANGUL_RE.sub(" ", s)
    s = s.replace("→", " ")
    s = s.replace("\u2019", "'").replace("\u2018", "'")
    s = s.replace("\u201c", '"').replace("\u201d", '"')
    s = s.replace("\u00a0", " ")
    s = re.sub(r"\s+", " ", s).strip()
    return s


def _strip_pdf_noise_lines(pages_text: list[str], test_id: int) -> list[str]:
    lines: list[str] = []
    for p_text in pages_text:
        for raw_line in p_text.splitlines():
            line = raw_line.replace("\t", " ").strip()
            if not line:
                continue
            if HEADER_NOISE_RE.match(line):
                continue
            if "해커스" in line or "저작권자의" in line:
                continue
            if re.fullmatch(rf"TEST\s*0?{test_id}", line, flags=re.IGNORECASE):
                continue
            lines.append(line)
    return lines


def _format_options_block(lines: list[str], expected_opts: tuple[str, ...]) -> str:
    """Group prompt lines and (A)-(D)/(A)-(C) lines cleanly."""
    joined = _clean_script_text(" ".join(lines))
    # Split on (A), (B), (C), (D) markers
    parts = re.split(r"(?=\([A-D]\)\s*)", joined)
    out: list[str] = []
    for p in parts:
        p = p.strip()
        if not p:
            continue
        out.append(p)
    result = "\n".join(out)
    for opt in expected_opts:
        if f"({opt})" not in result:
            raise ValueError(f"Missing option ({opt}) in parsed script: {result[:160]!r}")
    return result


def _format_dialogue_or_talk(lines: list[str], is_part3: bool) -> str:
    if not is_part3:
        text = _clean_script_text(" ".join(lines))
        if not text:
            raise ValueError("Empty Part 4 talk script")
        return text

    turns: list[str] = []
    cur_label: str | None = None
    cur_chunks: list[str] = []
    for raw in lines:
        cleaned = _clean_script_text(raw)
        if not cleaned:
            continue
        sm = SPEAKER_RE.match(cleaned)
        if sm:
            if cur_label is not None:
                turns.append(f"{cur_label} {' '.join(cur_chunks)}".strip())
            elif cur_chunks:
                turns.append(" ".join(cur_chunks).strip())
            cur_label = _expand_speaker_label(sm.group(1), sm.group(2))
            rest = sm.group(3).strip()
            cur_chunks = [rest] if rest else []
        else:
            cur_chunks.append(cleaned)
    if cur_label is not None:
        turns.append(f"{cur_label} {' '.join(cur_chunks)}".strip())
    elif cur_chunks:
        turns.append(" ".join(cur_chunks).strip())

    result = "\n".join(t for t in turns if t)
    if not result:
        raise ValueError("Empty Part 3 dialogue script")
    return result


def parse_test_transcript(t_reader: PdfReader, test_id: int) -> dict[str, Any]:
    start_p = 2 + (test_id - 1) * 6
    pages_text = [(t_reader.pages[p - 1].extract_text() or "") for p in range(start_p, start_p + 6)]

    # 1. Extract Answer Keys from first page of this test
    first_page = pages_text[0]
    m_ak = re.search(rf"TEST\s*0?{test_id}\s*Answer\s*Keys", first_page, flags=re.IGNORECASE)
    if not m_ak:
        raise RuntimeError(f"Test {test_id:02d}: missing Answer Keys header on transcript p{start_p}")
    m_p1 = re.search(r"\bPART\s+1\b", first_page[m_ak.end() :], flags=re.IGNORECASE)
    if not m_p1:
        raise RuntimeError(f"Test {test_id:02d}: missing PART 1 marker after Answer Keys")
    ak_block = first_page[m_ak.end() : m_ak.end() + m_p1.start()]

    answers: dict[str, str] = {}
    for num_s, letter in ANSWER_PAIR_RE.findall(ak_block):
        num = int(num_s)
        if 1 <= num <= 100:
            answers[str(num)] = letter.upper()

    if len(answers) != 100:
        missing = [i for i in range(1, 101) if str(i) not in answers]
        raise RuntimeError(f"Test {test_id:02d}: expected 100 listening answers, got {len(answers)} (missing {missing})")
    for i in range(1, 101):
        valid = ("A", "B", "C") if 7 <= i <= 31 else ("A", "B", "C", "D")
        if answers[str(i)] not in valid:
            raise RuntimeError(f"Test {test_id:02d}: invalid answer for Q{i}: {answers[str(i)]}")

    # 2. Parse scripts from PART 1 onward
    # Slice first page from PART 1 to avoid answer key digits interfering
    first_p1_idx = re.search(r"\bPART\s+1\b", first_page, flags=re.IGNORECASE)
    assert first_p1_idx is not None
    body_pages = [first_page[first_p1_idx.start() :]] + pages_text[1:]
    lines = _strip_pdf_noise_lines(body_pages, test_id)

    scripts: dict[str, str] = {}
    current_part = 0
    current_key: str | None = None
    buf: list[str] = []

    def _flush() -> None:
        nonlocal buf
        if current_key is None:
            buf = []
            return
        if current_part == 1:
            scripts[current_key] = _format_options_block(buf, ("A", "B", "C", "D"))
        elif current_part == 2:
            scripts[current_key] = _format_options_block(buf, ("A", "B", "C"))
        elif current_part == 3:
            scripts[current_key] = _format_dialogue_or_talk(buf, is_part3=True)
        elif current_part == 4:
            scripts[current_key] = _format_dialogue_or_talk(buf, is_part3=False)
        buf = []

    idx = 0
    while idx < len(lines):
        line = lines[idx]
        pm = PART_HEADER_RE.match(line)
        if pm:
            _flush()
            current_key = None
            current_part = int(pm.group(1))
            idx += 1
            continue

        if current_part in (1, 2):
            nm = ITEM_NUM_RE.match(line)
            if nm:
                q_num = int(nm.group(1))
                rest = nm.group(2).strip()
                expected_ok = (1 <= q_num <= 6) if current_part == 1 else (7 <= q_num <= 31)
                # Ensure this is an actual question header (followed by pronunciation marker, blank, or end of line)
                has_marker = bool(PRONUNCIATION_RE.search(rest)) or rest == "" or HANGUL_RE.search(rest)
                next_ok = False
                if current_key is None:
                    next_ok = (q_num == (1 if current_part == 1 else 7))
                else:
                    prev_num = int(current_key[1:])
                    next_ok = (q_num == prev_num + 1)
                if expected_ok and next_ok and has_marker:
                    _flush()
                    current_key = f"q{q_num}"
                    cleaned_rest = _clean_script_text(rest)
                    if cleaned_rest:
                        buf.append(cleaned_rest)
                    idx += 1
                    continue
            if current_key is not None:
                buf.append(line)
        elif current_part in (3, 4):
            gm = GROUP_HEADER_RE.match(line)
            if gm:
                g_start, g_end = int(gm.group(1)), int(gm.group(2))
                _flush()
                current_key = f"q{g_start:02d}-{g_end:02d}"
                # Skip trailing line of wrapped "Questions XX-YY refer to the following ..." header
                idx += 1
                while idx < len(lines):
                    nxt = lines[idx]
                    if PRONUNCIATION_RE.search(nxt) or HANGUL_RE.search(nxt) or SPEAKER_RE.match(_clean_script_text(nxt)):
                        break
                    # Usually ends with period ("conversation.", "graph.", "announcement.")
                    if len(nxt) < 60 and not nxt.startswith("(") and (
                        lines[idx - 1].endswith(("and", "to", "following", "recorded", "telephone", "voice", "radio", "tour", "staff", "club", "store", "company", "news", "exhibit", "award", "conference", "business"))
                        or nxt.lower().endswith(("conversation.", "talk.", "announcement.", "message.", "broadcast.", "report.", "excerpt.", "advertisement.", "introduction.", "instructions.", "graph.", "table.", "map.", "schedule.", "chart.", "coupon.", "menu.", "ticket.", "receipt.", "form.", "list.", "floor plan.", "directory.", "invoice.", "flyer.", "guide.", "calendar.", "order.", "sign.", "notice.", "label.", "card.", "brochure.", "plan.", "diagram.", "screen.", "page."))
                    ):
                        idx += 1
                        continue
                    break
                continue
            if current_key is not None:
                buf.append(line)
        idx += 1

    _flush()

    expected_keys = (
        [f"q{i}" for i in range(1, 32)]
        + [f"q{s:02d}-{s + 2:02d}" for s in range(32, 70, 3)]
        + [f"q{s:02d}-{s + 2:02d}" for s in range(71, 100, 3)]
    )
    missing_scripts = [k for k in expected_keys if not scripts.get(k, "").strip()]
    if missing_scripts:
        raise RuntimeError(f"Test {test_id:02d}: missing scripts: {missing_scripts}")

    return {
        "test_id": test_id,
        "answers": answers,
        "scripts": {k: scripts[k] for k in expected_keys},
    }


def detect_part1_photos_scaled(gray: np.ndarray) -> list[tuple[int, int, int, int]]:
    h, w = gray.shape
    sx, sy = w / 1234.0, h / 1742.0
    x_min, x_max = int(240 * sx), min(int(1130 * sx), w - int(50 * sx))
    y_min, y_max = int(40 * sy), min(int(1550 * sy), h - int(80 * sy))
    body = gray[y_min:y_max, x_min:x_max]
    row_dark = (body < 240).mean(axis=1)
    y_bands = _find_runs(row_dark > 0.04, min_len=int(240 * sy), max_gap=max(6, int(10 * sy)))
    boxes: list[tuple[int, int, int, int]] = []
    for yt_r, yb_r in y_bands:
        yt, yb = y_min + yt_r, y_min + yb_r
        band = gray[yt : yb + 1, x_min:x_max]
        col_dark = (band < 240).mean(axis=0)
        x_runs = _find_runs(col_dark > 0.04, min_len=int(350 * sx), max_gap=max(8, int(12 * sx)))
        if not x_runs:
            continue
        xl = x_min + min(s for s, _ in x_runs)
        xr = x_min + max(e for _, e in x_runs)
        crop = gray[yt : yb + 1, xl : xr + 1]
        ys, xs = np.where(crop < 245)
        if len(ys) == 0:
            continue
        boxes.append((
            int(xl + xs.min()),
            int(yt + ys.min()),
            int(xl + xs.max() + 1),
            int(yt + ys.max() + 1),
        ))
    return boxes


def detect_boxed_graphics_scaled(gray: np.ndarray) -> list[tuple[int, int, int, int]]:
    h, w = gray.shape
    sx, sy = w / 1234.0, h / 1742.0
    x_min, x_max = int(40 * sx), min(int(1150 * sx), w - int(40 * sx))
    y_min, y_max = int(40 * sy), min(int(1550 * sy), h - int(80 * sy))
    dark = gray < 210
    raw_h: list[tuple[int, int, int]] = []
    min_hl = int(230 * sx)
    mg = max(4, int(6 * sx))
    for y in range(y_min + 1, y_max - 1):
        band = dark[y - 1 : y + 2, x_min:x_max].any(axis=0)
        for s, e in _find_runs(band, min_len=min_hl, max_gap=mg):
            raw_h.append((y, x_min + s, x_min + e))

    h_lines = _merge_horizontal_lines(raw_h)
    cands: list[tuple[int, int, int, int]] = []
    for i, (yt, xt1, xt2) in enumerate(h_lines):
        for yb, xb1, xb2 in h_lines[i + 1 :]:
            if yb - yt < int(60 * sy):
                continue
            if abs(xt1 - xb1) > int(90 * sx) or abs(xt2 - xb2) > int(25 * sx):
                continue
            xl, xr = min(xt1, xb1), max(xt2, xb2)
            if xr - xl < int(250 * sx):
                continue
            left_x = xb1 if abs(xt1 - xb1) > int(8 * sx) else xl
            right_x = xb2 if abs(xt2 - xb2) <= int(10 * sx) else xr
            rad = max(5, int(6 * sx))
            left_s = dark[yt : yb + 1, max(0, left_x - rad) : left_x + rad + 1].any(axis=1)
            right_s = dark[yt : yb + 1, max(0, right_x - rad) : right_x + rad + 1].any(axis=1)
            tr_c = dark[yt + 3 : min(yb, yt + int(24 * sy)), max(0, right_x - rad) : right_x + rad + 1].any(axis=1)
            bl_c = dark[max(yt, yb - int(24 * sy)) : max(yt + 1, yb - 2), max(0, left_x - rad) : left_x + rad + 1].any(axis=1)
            if left_s.mean() >= 0.70 and right_s.mean() >= 0.75 and tr_c.mean() >= 0.60 and bl_c.mean() >= 0.60:
                cands.append((left_x, yt, right_x + 1, yb + 1))

    outer: list[tuple[int, int, int, int]] = []
    for idx, (x1, y1, x2, y2) in enumerate(cands):
        area = (x2 - x1) * (y2 - y1)
        contained = any(
            (ox2 - ox1) * (oy2 - oy1) > area
            and ox1 - 12 <= x1
            and oy1 - 12 <= y1
            and ox2 + 12 >= x2
            and oy2 + 12 >= y2
            for jdx, (ox1, oy1, ox2, oy2) in enumerate(cands)
            if jdx != idx
        )
        if not contained:
            outer.append((x1, y1, x2, y2))

    dedup: list[tuple[int, int, int, int]] = []
    for b in sorted(outer, key=lambda b: (b[2] - b[0]) * (b[3] - b[1]), reverse=True):
        if any(
            abs(b[0] - d[0]) <= 18
            and abs(b[1] - d[1]) <= 18
            and abs(b[2] - d[2]) <= 18
            and abs(b[3] - d[3]) <= 18
            for d in dedup
        ):
            continue
        dedup.append(b)

    mid_x = w / 2
    dedup.sort(key=lambda b: (0 if (b[0] + b[2]) / 2 < mid_x else 1, b[1]))
    return dedup


def _find_question_y_cutoff_col(
    page,
    q_start: int,
    is_right: bool,
    page_width: int,
    page_height: int,
    default_y: int,
) -> int:
    pdf_w = float(page.mediabox.width)
    pdf_h = float(page.mediabox.height)
    hits: list[float] = []

    def visitor(text, cm, tm, font_dict, font_size):
        if not text:
            return
        if re.match(rf"^\s*{q_start}\.", text) or re.search(rf"\b{q_start}\.\s", text):
            x_px = (tm[4] / pdf_w) * page_width
            if (x_px >= page_width * 0.48) == is_right:
                hits.append(tm[5])

    try:
        page.extract_text(visitor_text=visitor)
    except Exception:
        return default_y

    if not hits:
        return default_y
    img_y = int((1.0 - (max(hits) / pdf_h)) * page_height)
    return max(int(page_height * 0.14), min(int(page_height * 0.58), img_y - 10))


def _column_band_fallback_scaled(
    gray: np.ndarray,
    page,
    is_right: bool,
    q_start: int,
) -> tuple[int, int, int, int]:
    h, w = gray.shape
    sx, sy = w / 1234.0, h / 1742.0
    mid_x = w // 2
    x0, x1 = (mid_x + int(4 * sx), min(int(1165 * sx), w - int(35 * sx))) if is_right else (int(55 * sx), mid_x - int(6 * sx))
    y0 = int(60 * sy)
    y1 = _find_question_y_cutoff_col(page, q_start, is_right, w, h, default_y=int(h * 0.43))

    sub = gray[y0:y1, x0:x1]
    dark = sub < 232
    row_has_ink = dark.sum(axis=1) >= max(8, int(12 * sx))
    runs = _find_runs(row_has_ink, min_len=int(80 * sy), max_gap=max(16, int(24 * sy)))
    best_box = None
    best_score = -1
    for rs, re_ in runs:
        block = dark[rs : re_ + 1, :]
        xs = np.flatnonzero(block.sum(axis=0) >= 3)
        if len(xs) == 0:
            continue
        bx1 = x0 + int(xs.min())
        bx2 = x0 + int(xs.max()) + 1
        by1 = y0 + rs
        by2 = y0 + re_ + 1
        bw, bh = bx2 - bx1, by2 - by1
        if bw < int(240 * sx) or bh < int(80 * sy):
            continue
        score = bw * bh
        if score > best_score:
            best_score = score
            best_box = (bx1, by1, bx2, by2)
    if best_box is None:
        return (x0 + int(10 * sx), y0 + int(10 * sy), x1 - int(10 * sx), y1 - int(10 * sy))
    return best_box


def _expand_attached_label(gray: np.ndarray, box: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    x1, y1, x2, y2 = box
    h, w = gray.shape
    scan_end = min(h, y2 + max(24, int(28 * (h / 1742.0))))
    sub = gray[y2:scan_end, max(0, x1) : min(w, x2)] < 210
    row_ink = sub.sum(axis=1) >= 6
    extra_y = 0
    gap = 0
    for idx, has in enumerate(row_ink):
        if has:
            extra_y = idx + 1
            gap = 0
        else:
            gap += 1
            if gap > 8:
                break
    return (x1, y1, x2, y2 + extra_y)


def _graphic_layout_for_test(test_id: int) -> dict[int, list[tuple[str, int, str]]]:
    """Deterministic odd/even Hackers TOEIC 2 graphic positions."""
    if test_id % 2 == 1:
        return {
            10: [("left", 3, "q65-67"), ("right", 3, "q68-70")],
            12: [("right", 4, "q92-94")],
            13: [("left", 4, "q95-97"), ("right", 4, "q98-100")],
        }
    return {
        9: [("right", 3, "q62-64")],
        10: [("left", 3, "q65-67"), ("right", 3, "q68-70")],
        13: [("left", 4, "q95-97"), ("right", 4, "q98-100")],
    }


def prepare_reading_key_image(src_png: Path, out_png: Path) -> None:
    with Image.open(src_png) as im:
        bg = Image.new("RGB", im.size, (255, 255, 255))
        if im.mode == "RGBA":
            bg.paste(im, mask=im.split()[3])
        else:
            bg.paste(im.convert("RGB"))
        up = bg.resize((bg.width * 3, bg.height * 3), Image.Resampling.LANCZOS)
        up.save(out_png, format="PNG")


def _write_ocr_dump(reader: PdfReader, page_start: int, local_pages: range, out_txt: Path) -> None:
    chunks: list[str] = []
    for lp in local_pages:
        src_p = page_start + lp - 1
        text = reader.pages[src_p - 1].extract_text() or ""
        chunks.append(f"=== LOCAL PAGE {lp:02d} (SOURCE PAGE {src_p}) ===\n{text.strip()}")
    out_txt.write_text("\n\n".join(chunks) + "\n", encoding="utf-8")


def prepare_test(
    test_id: int,
    l_reader: PdfReader,
    r_reader: PdfReader | None,
    t_reader: PdfReader | None,
    out_root: Path = Path("extracted/hackers-2"),
    images_only: bool = False,
) -> tuple[list[ExtractedImage], dict[str, Any] | None]:
    test_dir = out_root / f"test-{test_id:02d}"
    pages_dir = test_dir / "pages"
    images_dir = test_dir / "images"
    pages_dir.mkdir(parents=True, exist_ok=True)
    images_dir.mkdir(parents=True, exist_ok=True)

    # 1. Transcript + Listening Answer Keys
    seed: dict[str, Any] | None = None
    if not images_only:
        assert t_reader is not None
        seed = parse_test_transcript(t_reader, test_id)
        (test_dir / "listening_seed.json").write_text(
            json.dumps(seed, indent=2, ensure_ascii=False) + "\n",
            encoding="utf-8",
        )

    # 2. Listening images (6 Part 1 photos + 5 Part 3/4 graphics) & L pages 7..13
    l_start = (test_id - 1) * 14 + 1
    part1_map = {3: [1, 2], 4: [3, 4], 5: [5, 6]}
    graphic_layout = _graphic_layout_for_test(test_id)
    records: list[ExtractedImage] = []

    for lp in range(3, 14):
        if lp == 6:
            continue
        if images_only and lp not in part1_map and lp not in graphic_layout:
            continue

        src_p = l_start + lp - 1
        page = l_reader.pages[src_p - 1]
        scan = extract_page_scan(page)
        gray = np.asarray(scan)

        if lp in part1_map:
            q_nums = part1_map[lp]
            boxes = detect_part1_photos_scaled(gray)
            if len(boxes) != len(q_nums):
                raise RuntimeError(
                    f"Hackers 2 Test {test_id:02d} L p{src_p} (local {lp}): "
                    f"expected {len(q_nums)} Part 1 photos, found {len(boxes)}"
                )
            for q_num, box in zip(q_nums, boxes):
                fname = f"part1_q{q_num:02d}.jpg"
                crop_box, cw, ch = _save_crop(scan, box, images_dir / fname, pad=4, max_width=900, quality=90)
                records.append(
                    ExtractedImage(
                        test=test_id,
                        part=1,
                        questions=f"q{q_num:02d}",
                        page=src_p,
                        bbox=crop_box,
                        width=cw,
                        height=ch,
                        file=fname,
                    )
                )
            continue

        if not images_only:
            _save_downscaled(scan, pages_dir / f"L_p{lp:02d}.jpg", max_width=1250, quality=80)

        if lp in graphic_layout:
            detected = detect_boxed_graphics_scaled(gray)
            mid_x = scan.width / 2.0
            for side, part, label in graphic_layout[lp]:
                is_right = side == "right"
                q_start = int(label[1:3])
                matching = [
                    b for b in detected
                    if ((b[0] + b[2]) / 2.0 >= mid_x) == is_right and b[1] < scan.height * 0.55
                ]
                used_fallback = False
                if matching:
                    # Prefer the largest box in the upper half of that column
                    box = max(matching, key=lambda b: (b[2] - b[0]) * (b[3] - b[1]))
                else:
                    used_fallback = True
                    box = _column_band_fallback_scaled(gray, page, is_right=is_right, q_start=q_start)
                box = _expand_attached_label(gray, box)
                fname = f"part{part}_{label}.jpg"
                crop_box, cw, ch = _save_crop(scan, box, images_dir / fname, pad=6, max_width=900, quality=90)
                records.append(
                    ExtractedImage(
                        test=test_id,
                        part=part,
                        questions=label,
                        page=src_p,
                        bbox=crop_box,
                        width=cw,
                        height=ch,
                        file=fname,
                        fallback=used_fallback,
                    )
                )

    (images_dir / "manifest.json").write_text(
        json.dumps([asdict(r) for r in records], indent=2) + "\n",
        encoding="utf-8",
    )

    if not images_only:
        assert r_reader is not None
        r_start = (test_id - 1) * 30 + 1
        _write_ocr_dump(l_reader, l_start, range(7, 14), test_dir / "ocr_listening.txt")
        _write_ocr_dump(r_reader, r_start, range(2, 30), test_dir / "ocr_reading.txt")

        for lp in range(2, 30):
            src_p = r_start + lp - 1
            scan = extract_page_scan(r_reader.pages[src_p - 1])
            _save_downscaled(scan, pages_dir / f"R_p{lp:02d}.jpg", max_width=1250, quality=80)

        key_src = READING_KEY_DIR / f"TEST {test_id}.png"
        if not key_src.is_file():
            raise FileNotFoundError(f"Missing reading key PNG: {key_src}")
        prepare_reading_key_image(key_src, pages_dir / "key_reading.png")

    return records, seed


def main() -> None:
    parser = argparse.ArgumentParser(description="Prepare Hackers TOEIC 2 assets (images, pages, OCR, listening seed).")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--test", type=int, help="Test number 1..10")
    group.add_argument("--all", action="store_true", help="Prepare all 10 tests")
    parser.add_argument("--images-only", action="store_true", help="Re-crop Part 1/3/4 images only")
    parser.add_argument("--out", type=Path, default=Path("extracted/hackers-2"))
    args = parser.parse_args()

    l_reader = PdfReader(str(LISTENING_PDF))
    r_reader = None if args.images_only else PdfReader(str(READING_PDF))
    t_reader = None
    if not args.images_only:
        t_reader = PdfReader(str(TRANSCRIPT_PDF))
        if t_reader.is_encrypted:
            t_reader.decrypt("")

    targets = list(range(1, 11)) if args.all else [args.test]
    for t in targets:
        records, seed = prepare_test(
            t,
            l_reader,
            r_reader,
            t_reader,
            out_root=args.out,
            images_only=args.images_only,
        )
        fb = [r.file for r in records if r.fallback]
        seed_info = (
            f"seed={len(seed['answers'])}ans/{len(seed['scripts'])}scr"
            if seed is not None
            else "images-only"
        )
        print(
            f"Prepared hackers-2/test-{t:02d}: {len(records)} imgs "
            f"(fallback={fb}), {seed_info}"
        )


if __name__ == "__main__":
    main()
