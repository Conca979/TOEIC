from __future__ import annotations

import argparse
import io
import json
from dataclasses import asdict, dataclass
from pathlib import Path

import numpy as np
from PIL import Image
from pypdf import PdfReader


@dataclass(frozen=True)
class ETS2026Spec:
    test_id: int
    listening_range: tuple[int, int]
    reading_range: tuple[int, int]
    transcript_range: tuple[int, int]
    listening_key_page: int
    reading_key_page: int
    key_quadrant: str  # "tl", "tr", "bl", "br"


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


# Verified 1-based page ranges across the three ETS 2026 PDFs.
TRANSCRIPT_RANGES: list[tuple[int, int]] = [
    (6, 34),
    (35, 64),
    (65, 93),
    (94, 122),
    (123, 151),
    (152, 180),
    (181, 209),
    (210, 238),
    (239, 267),
    (268, 296),
]

QUADRANTS = ("tl", "tr", "bl", "br")

ETS2026_SPECS: list[ETS2026Spec] = [
    ETS2026Spec(
        test_id=t,
        listening_range=((t - 1) * 14 + 1, t * 14),
        reading_range=((t - 1) * 30 + 1, t * 30),
        transcript_range=TRANSCRIPT_RANGES[t - 1],
        listening_key_page=142 + ((t - 1) // 4),
        reading_key_page=302 + ((t - 1) // 4),
        key_quadrant=QUADRANTS[(t - 1) % 4],
    )
    for t in range(1, 11)
]


def find_ets2026_root(base: Path = Path("ETS_2026")) -> Path:
    """Locate the ETS 2026 book directory inside ETS_2026/."""
    for child in sorted(base.iterdir()):
        if child.is_dir():
            return child
    raise FileNotFoundError(f"No subdirectory found under {base}")


def stitch_page(page) -> Image.Image:
    """Concatenate the main full-width JPEG strips on a scanned ETS 2026 PDF page."""
    resources = page.get("/Resources")
    if not resources or "/XObject" not in resources:
        raise RuntimeError("PDF page missing /Resources/XObject")
    xobjects = resources["/XObject"].get_object()
    strips: list[Image.Image] = []
    for obj_ref in xobjects.values():
        obj = obj_ref.get_object()
        if obj.get("/Subtype") == "/Image" and int(obj.get("/Width", 0)) > 1500:
            strips.append(Image.open(io.BytesIO(obj.get_data())).convert("RGB"))
    if not strips:
        raise RuntimeError("No full-width image strips found on PDF page")

    width = max(im.width for im in strips)
    height = sum(im.height for im in strips)
    canvas = Image.new("RGB", (width, height), (255, 255, 255))
    y = 0
    for im in strips:
        canvas.paste(im, (0, y))
        y += im.height
    return canvas


def _save_downscaled(im: Image.Image, out_path: Path, max_width: int = 1250, quality: int = 78, grayscale: bool = False) -> None:
    work = im.convert("L") if grayscale else im.convert("RGB")
    if work.width > max_width:
        ratio = max_width / work.width
        work = work.resize((max_width, int(round(work.height * ratio))), Image.Resampling.LANCZOS)
    work.save(out_path, format="JPEG", quality=quality, optimize=True)


def _crop_quadrant(im: Image.Image, quadrant: str) -> Image.Image:
    w, h = im.size
    mx_l, mx_r = int(w * 0.48), int(w * 0.52)
    my_t, my_b = int(h * 0.48), int(h * 0.52)
    if quadrant == "tl":
        return im.crop((0, 0, mx_r, my_b))
    if quadrant == "tr":
        return im.crop((mx_l, 0, w, my_b))
    if quadrant == "bl":
        return im.crop((0, my_t, mx_r, h))
    if quadrant == "br":
        return im.crop((mx_l, my_t, w, h))
    raise ValueError(f"Unknown quadrant: {quadrant}")


def _find_runs(mask: np.ndarray, min_len: int, max_gap: int = 0) -> list[tuple[int, int]]:
    """Find contiguous True runs in a 1D boolean array, bridging gaps up to max_gap."""
    if max_gap > 0 and mask.any():
        padded = mask.copy()
        idx = np.flatnonzero(mask)
        for a, b in zip(idx[:-1], idx[1:]):
            if 1 < (b - a) <= max_gap + 1:
                padded[a:b] = True
        mask = padded

    diff = np.diff(mask.astype(np.int8), prepend=0, append=0)
    starts = np.flatnonzero(diff == 1)
    ends = np.flatnonzero(diff == -1) - 1
    return [(int(s), int(e)) for s, e in zip(starts, ends) if (e - s + 1) >= min_len]


def detect_part1_photos_hi(gray: np.ndarray) -> list[tuple[int, int, int, int]]:
    """Detect the two Part 1 photographs on a ~2430x3290 scanned page."""
    h, w = gray.shape
    x_min_body, x_max_body = 420, min(2160, w - 80)
    y_min_body, y_max_body = 80, min(3020, h - 160)

    body = gray[y_min_body:y_max_body, x_min_body:x_max_body]
    row_dark_frac = (body < 240).mean(axis=1)
    y_bands = _find_runs(row_dark_frac > 0.04, min_len=480, max_gap=20)

    boxes: list[tuple[int, int, int, int]] = []
    for yt_rel, yb_rel in y_bands:
        yt = y_min_body + yt_rel
        yb = y_min_body + yb_rel
        band = gray[yt : yb + 1, x_min_body:x_max_body]
        col_dark_frac = (band < 240).mean(axis=0)
        x_runs = _find_runs(col_dark_frac > 0.04, min_len=650, max_gap=24)
        if not x_runs:
            continue
        xl = x_min_body + min(s for s, _ in x_runs)
        xr = x_min_body + max(e for _, e in x_runs)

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


def _merge_horizontal_lines(lines: list[tuple[int, int, int]]) -> list[tuple[int, int, int]]:
    if not lines:
        return []
    lines.sort()
    merged: list[list[int]] = []
    for y, x1, x2 in lines:
        placed = False
        for m in reversed(merged):
            if y - m[1] > 8:
                break
            overlap = min(x2, m[3]) - max(x1, m[2])
            if overlap >= 220:
                m[1] = y
                m[2] = min(m[2], x1)
                m[3] = max(m[3], x2)
                placed = True
                break
        if not placed:
            merged.append([y, y, x1, x2])
    return [((y0 + y1) // 2, x1, x2) for y0, y1, x1, x2 in merged]


def detect_boxed_graphics_hi(gray: np.ndarray) -> list[tuple[int, int, int, int]]:
    """Detect outermost rectangular bordered graphics on a ~2430x3290 Part 3/4 page."""
    h, w = gray.shape
    x_min_body, x_max_body = 100, min(2260, w - 50)
    y_min_body, y_max_body = 80, min(2960, h - 180)

    dark = gray < 218
    raw_h_lines: list[tuple[int, int, int]] = []
    for y in range(y_min_body + 2, y_max_body - 2):
        band = dark[y - 2 : y + 3, x_min_body:x_max_body].any(axis=0)
        for s, e in _find_runs(band, min_len=460, max_gap=12):
            raw_h_lines.append((y, x_min_body + s, x_min_body + e))

    h_lines = _merge_horizontal_lines(raw_h_lines)

    candidates: list[tuple[int, int, int, int]] = []
    for i, (yt, xt1, xt2) in enumerate(h_lines):
        for yb, xb1, xb2 in h_lines[i + 1 :]:
            height = yb - yt
            if height < 120:
                continue
            if abs(xt1 - xb1) > 180 or abs(xt2 - xb2) > 50:
                continue
            xl = min(xt1, xb1)
            xr = max(xt2, xb2)
            if xr - xl < 480:
                continue

            left_x = xb1 if abs(xt1 - xb1) > 16 else xl
            right_x = xb2 if abs(xt2 - xb2) <= 20 else xr
            left_strip = dark[yt : yb + 1, max(0, left_x - 10) : left_x + 11].any(axis=1)
            right_strip = dark[yt : yb + 1, max(0, right_x - 10) : right_x + 11].any(axis=1)
            top_right_conn = dark[yt + 6 : min(yb, yt + 48), max(0, right_x - 10) : right_x + 11].any(axis=1)
            bot_left_conn = dark[max(yt, yb - 48) : max(yt + 1, yb - 4), max(0, left_x - 10) : left_x + 11].any(axis=1)
            if (
                left_strip.mean() >= 0.70
                and right_strip.mean() >= 0.76
                and top_right_conn.mean() >= 0.62
                and bot_left_conn.mean() >= 0.62
            ):
                candidates.append((left_x, yt, right_x + 1, yb + 1))

    outermost: list[tuple[int, int, int, int]] = []
    for idx, (x1, y1, x2, y2) in enumerate(candidates):
        area = (x2 - x1) * (y2 - y1)
        contained = False
        for jdx, (ox1, oy1, ox2, oy2) in enumerate(candidates):
            if idx == jdx:
                continue
            o_area = (ox2 - ox1) * (oy2 - oy1)
            if o_area <= area:
                continue
            if ox1 - 20 <= x1 and oy1 - 20 <= y1 and ox2 + 20 >= x2 and oy2 + 20 >= y2:
                contained = True
                break
        if not contained:
            outermost.append((x1, y1, x2, y2))

    deduped: list[tuple[int, int, int, int]] = []
    for box in sorted(outermost, key=lambda b: (b[2] - b[0]) * (b[3] - b[1]), reverse=True):
        if any(
            abs(box[0] - d[0]) <= 30
            and abs(box[1] - d[1]) <= 30
            and abs(box[2] - d[2]) <= 30
            and abs(box[3] - d[3]) <= 30
            for d in deduped
        ):
            continue
        deduped.append(box)

    mid_x = w / 2
    deduped.sort(key=lambda b: (0 if (b[0] + b[2]) / 2 < mid_x else 1, b[1]))
    return deduped


def _detect_column_band_fallback_hi(
    gray: np.ndarray,
    is_right: bool,
) -> tuple[int, int, int, int] | None:
    """Fallback detector for dashed/borderless graphic blocks at the top of a column."""
    h, w = gray.shape
    mid_x = w // 2
    x0, x1 = (mid_x + 10, min(2260, w - 50)) if is_right else (120, mid_x - 10)
    y0, y1 = 100, int(h * 0.42)
    sub = gray[y0:y1, x0:x1]
    dark = sub < 232
    row_has_ink = dark.sum(axis=1) >= 24
    # Keep gap tight (32px) so question paragraphs below never merge with top graphic
    runs = _find_runs(row_has_ink, min_len=140, max_gap=32)
    if not runs:
        return None
    for rs, re_ in runs:
        block = dark[rs : re_ + 1, :]
        xs = np.flatnonzero(block.sum(axis=0) >= 6)
        if len(xs) == 0:
            continue
        bx1 = x0 + int(xs.min())
        bx2 = x0 + int(xs.max()) + 1
        by1 = y0 + rs
        by2 = y0 + re_ + 1
        bw, bh = bx2 - bx1, by2 - by1
        if bw >= 450 and bh >= 140:
            return (bx1, by1, bx2, by2)
    return None


def _expand_for_attached_label(gray: np.ndarray, box: tuple[int, int, int, int]) -> tuple[int, int, int, int]:
    """Include attached bottom labels (like 'Entrance' breaking the bottom map border)."""
    x1, y1, x2, y2 = box
    h, w = gray.shape
    # Check rows immediately below y2 (up to 48px) within [x1, x2] for connected label ink
    scan_end = min(h, y2 + 48)
    sub = gray[y2:scan_end, max(0, x1):min(w, x2)] < 210
    row_ink = sub.sum(axis=1) >= 8
    extra_y = 0
    gap = 0
    for idx, has in enumerate(row_ink):
        if has:
            extra_y = idx + 1
            gap = 0
        else:
            gap += 1
            if gap > 14:
                break
    return (x1, y1, x2, y2 + extra_y)


def _map_graphic_label(local_p: int, box: tuple[int, int, int, int], page_width: int) -> tuple[int, str]:
    cx = (box[0] + box[2]) / 2
    is_right = cx >= page_width / 2
    if local_p == 9:
        return (3, "q62-64" if is_right else "q59-61")
    if local_p == 10:
        return (3, "q68-70" if is_right else "q65-67")
    if local_p == 12:
        return (4, "q92-94" if is_right else "q89-91")
    if local_p == 13:
        return (4, "q98-100" if is_right else "q95-97")
    part = 3 if local_p <= 10 else 4
    side = "right" if is_right else "left"
    return (part, f"p{local_p:02d}_{side}")


def prepare_test(
    spec: ETS2026Spec,
    l_reader: PdfReader,
    r_reader: PdfReader | None,
    t_reader: PdfReader | None,
    out_root: Path = Path("extracted/ets-2026"),
    images_only: bool = False,
) -> list[ExtractedImage]:
    test_dir = out_root / f"test-{spec.test_id:02d}"
    pages_dir = test_dir / "pages"
    images_dir = test_dir / "images"
    pages_dir.mkdir(parents=True, exist_ok=True)
    images_dir.mkdir(parents=True, exist_ok=True)

    records: list[ExtractedImage] = []
    pad = 10

    # 1. Answer keys (cropped quadrants from key pages)
    if not images_only:
        l_key_full = stitch_page(l_reader.pages[spec.listening_key_page - 1])
        _save_downscaled(_crop_quadrant(l_key_full, spec.key_quadrant), pages_dir / "key_listening.jpg", max_width=1100, quality=85, grayscale=True)

        assert r_reader is not None
        r_key_full = stitch_page(r_reader.pages[spec.reading_key_page - 1])
        _save_downscaled(_crop_quadrant(r_key_full, spec.key_quadrant), pages_dir / "key_reading.jpg", max_width=1100, quality=85, grayscale=True)

    # 2. Listening Part 1 photos (local pp. 3, 4, 5) + Part 3/4 page renders (local pp. 7..13) & graphic crops
    l_start, l_end = spec.listening_range
    part1_map = {3: [1, 2], 4: [3, 4], 5: [5, 6]}
    expected_graphic_cols: dict[int, list[bool]] = {
        9: [True],
        10: [False, True],
        13: [False, True],
    }
    for local_p, src_p in enumerate(range(l_start, l_end + 1), start=1):
        if local_p in (1, 2, 6, 14):
            # Cover, Part 1 directions, Part 2 directions-only, divider -> not needed as page JPEGs
            continue
        if images_only and local_p not in part1_map and local_p not in expected_graphic_cols:
            continue

        full_im = stitch_page(l_reader.pages[src_p - 1])
        gray = np.asarray(full_im.convert("L"))

        if local_p in part1_map:
            q_nums = part1_map[local_p]
            boxes = detect_part1_photos_hi(gray)
            if len(boxes) != len(q_nums):
                raise RuntimeError(
                    f"ETS 2026 Test {spec.test_id} L p{src_p} (local {local_p}): "
                    f"expected {len(q_nums)} Part 1 photos, found {len(boxes)}"
                )
            for q_num, (x1, y1, x2, y2) in zip(q_nums, boxes):
                crop_box = (
                    max(0, x1 - pad),
                    max(0, y1 - pad),
                    min(full_im.width, x2 + pad),
                    min(full_im.height, y2 + pad),
                )
                cropped = full_im.crop(crop_box).convert("L")
                if cropped.width > 900:
                    ratio = 900 / cropped.width
                    cropped = cropped.resize((900, int(round(cropped.height * ratio))), Image.Resampling.LANCZOS)
                fname = f"part1_q{q_num:02d}.jpg"
                cropped.save(images_dir / fname, format="JPEG", quality=88, optimize=True)
                records.append(
                    ExtractedImage(
                        test=spec.test_id,
                        part=1,
                        questions=f"q{q_num:02d}",
                        page=src_p,
                        bbox=list(crop_box),
                        width=cropped.width,
                        height=cropped.height,
                        file=fname,
                    )
                )
            continue

        # Local pages 7..13 (Part 3 and Part 4)
        if not images_only:
            _save_downscaled(full_im, pages_dir / f"L_p{local_p:02d}.jpg", max_width=1250, quality=78, grayscale=True)

        if local_p in expected_graphic_cols:
            boxes = detect_boxed_graphics_hi(gray)
            mid_x = full_im.width / 2
            final_boxes: list[tuple[int, int, int, int]] = []
            for is_right in expected_graphic_cols[local_p]:
                matching = [
                    b for b in boxes
                    if ((b[0] + b[2]) / 2 >= mid_x) == is_right and b[1] < full_im.height * 0.45
                ]
                if matching:
                    final_boxes.append(matching[0])
                else:
                    fb = _detect_column_band_fallback_hi(gray, is_right=is_right)
                    if fb is None:
                        raise RuntimeError(
                            f"ETS 2026 Test {spec.test_id} L p{src_p} (local {local_p}, right={is_right}): "
                            f"failed to detect graphic box"
                        )
                    final_boxes.append(fb)

            for box in final_boxes:
                box = _expand_for_attached_label(gray, box)
                part, label = _map_graphic_label(local_p, box, full_im.width)
                x1, y1, x2, y2 = box
                crop_box = (
                    max(0, x1 - pad),
                    max(0, y1 - pad),
                    min(full_im.width, x2 + pad),
                    min(full_im.height, y2 + pad),
                )
                cropped = full_im.crop(crop_box).convert("L")
                if cropped.width > 900:
                    ratio = 900 / cropped.width
                    cropped = cropped.resize((900, int(round(cropped.height * ratio))), Image.Resampling.LANCZOS)
                fname = f"part{part}_{label}.jpg"
                cropped.save(images_dir / fname, format="JPEG", quality=88, optimize=True)
                records.append(
                    ExtractedImage(
                        test=spec.test_id,
                        part=part,
                        questions=label,
                        page=src_p,
                        bbox=list(crop_box),
                        width=cropped.width,
                        height=cropped.height,
                        file=fname,
                    )
                )

    (images_dir / "manifest.json").write_text(
        json.dumps([asdict(r) for r in records], indent=2),
        encoding="utf-8",
    )

    if not images_only:
        assert r_reader is not None and t_reader is not None
        # 3. Reading pages (local pp. 2..29)
        r_start, r_end = spec.reading_range
        for local_p, src_p in enumerate(range(r_start, r_end + 1), start=1):
            if local_p in (1, 30):
                continue
            full_im = stitch_page(r_reader.pages[src_p - 1])
            _save_downscaled(full_im, pages_dir / f"R_p{local_p:02d}.jpg", max_width=1250, quality=78, grayscale=True)

        # 4. Transcript pages (RGB to preserve pink answer highlighting)
        t_start, t_end = spec.transcript_range
        for local_p, src_p in enumerate(range(t_start, t_end + 1), start=1):
            full_im = stitch_page(t_reader.pages[src_p - 1])
            _save_downscaled(full_im, pages_dir / f"T_p{local_p:02d}.jpg", max_width=1250, quality=78, grayscale=False)

    return records


def main() -> None:
    parser = argparse.ArgumentParser(description="Pre-slice ETS 2026 PDFs into per-test pages and cropped Listening images.")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--test", type=int, help="Test number 1..10")
    group.add_argument("--all", action="store_true", help="Prepare all 10 tests")
    parser.add_argument("--images-only", action="store_true", help="Re-crop Part 1/3/4 images only")
    parser.add_argument("--out", type=Path, default=Path("extracted/ets-2026"))
    args = parser.parse_args()

    book_root = find_ets2026_root()
    l_reader = PdfReader(str(book_root / "LISTENING/LISTENING ETS 2026.pdf"))
    r_reader = None if args.images_only else PdfReader(str(book_root / "READING/READING ETS 2026.pdf"))
    t_reader = None if args.images_only else PdfReader(str(book_root / "LISTENING/TRANSCRIPT.pdf"))

    targets = ETS2026_SPECS if args.all else [ETS2026_SPECS[args.test - 1]]
    for spec in targets:
        records = prepare_test(
            spec,
            l_reader,
            r_reader,
            t_reader,
            out_root=args.out,
            images_only=args.images_only,
        )
        t_cnt = spec.transcript_range[1] - spec.transcript_range[0] + 1
        print(
            f"Prepared ets-2026/test-{spec.test_id:02d}: "
            f"{len(records)} images ({sum(1 for r in records if r.part == 1)} P1, "
            f"{sum(1 for r in records if r.part in (3, 4))} P3/4), "
            f"7 L pages, 28 R pages, {t_cnt} T pages"
        )


if __name__ == "__main__":
    main()
