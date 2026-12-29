from __future__ import annotations

import argparse
import io
import json
import math
import re
import sys
from pathlib import Path

from PIL import Image
from pypdf import PdfReader

from toeic.trim_audio import parse_id3v2_end

ETS2027_ROOT = Path("ETS 2027")
ETS2027_RC_CLEAN_ROOT = Path("ETS 2027 - reading only/ĐỀ READING")
DEFAULT_OUT_ROOT = Path("extracted/ets-2027")

# Source PDF page anomalies: LC06 duplicates printed pages 94-95 (PDF pp. 10-11 are smudged; pp. 12-13 are clean).
SKIP_LC_PDF_PAGES: dict[int, set[int]] = {
    6: {10, 11},
}

BITRATES_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0]
SAMPLERATES_V1 = [44100, 48000, 32000, 0]


def ets2027_audio_relpath(test_id: int) -> str:
    """Return the repo-relative MP3 path for ETS TOEIC 2027 test 1..10."""
    folder = "ETS_Official_LC_Full_2-1_(2026)" if test_id <= 5 else "ETS_Official_LC_Full_2-2_(2026)"
    return f"ETS 2027/Audio/{folder}/Test_{test_id:02d}_Full_(2026).mp3"


def extract_watermark_free_pages(
    pdf_path: Path,
    pages_dir: Path,
    prefix: str,
    skip_pdf_pages: set[int] | None = None,
) -> list[dict]:
    """Extract the largest /DCTDecode XObject per non-blank page directly (no watermark overlay)."""
    reader = PdfReader(str(pdf_path))
    pages_dir.mkdir(parents=True, exist_ok=True)
    # Remove any stale files with the same prefix so re-runs stay clean.
    for old in pages_dir.glob(f"{prefix}_*.jpg"):
        old.unlink()

    skips = skip_pdf_pages or set()
    meta: list[dict] = []
    out_idx = 0
    for pdf_page_idx, page in enumerate(reader.pages, start=1):
        if pdf_page_idx in skips:
            continue
        res = page.get("/Resources") or {}
        xobjs = res.get("/XObject") or {}
        best_obj = None
        best_area = -1
        best_dims = (0, 0)

        for _, ref in xobjs.items():
            obj = ref.get_object()
            if obj.get("/Subtype") != "/Image":
                continue
            if "DCTDecode" not in str(obj.get("/Filter", "")):
                continue
            w = int(obj.get("/Width", 0))
            h = int(obj.get("/Height", 0))
            area = w * h
            if area > best_area:
                best_area = area
                best_obj = obj
                best_dims = (w, h)

        if best_obj is None:
            continue

        raw_jpg = best_obj.get_data()
        # Verify JPEG integrity before writing.
        with Image.open(io.BytesIO(raw_jpg)) as im:
            im.load()
            w, h = im.size

        out_idx += 1
        fname = f"{prefix}_{out_idx:02d}.jpg"
        out_path = pages_dir / fname
        out_path.write_bytes(raw_jpg)
        meta.append(
            {
                "filename": fname,
                "pdf_page": pdf_page_idx,
                "width": w,
                "height": h,
                "raw_xobject_dims": list(best_dims),
                "bytes": len(raw_jpg),
            }
        )

    return meta


def extract_clean_rc_pages(pdf_path: Path, pages_dir: Path, prefix: str = "rc") -> list[dict]:
    """Extract the drawn full-page image from flat digital-grade Reading_Test_XX.pdf files."""
    reader = PdfReader(str(pdf_path))
    pages_dir.mkdir(parents=True, exist_ok=True)
    for old in pages_dir.glob(f"{prefix}_*.jpg"):
        old.unlink()

    meta: list[dict] = []
    out_idx = 0
    for pdf_page_idx, page in enumerate(reader.pages, start=1):
        contents = page.get_contents()
        data = contents.get_data() if contents is not None else b""
        do_names = [m.decode("ascii", errors="ignore") for m in re.findall(rb"/([A-Za-z0-9._-]+)\s+Do", data)]
        img_map = {Path(img.name).stem: img.image for img in page.images}
        if not img_map:
            continue

        chosen_im = None
        for name in do_names:
            if name in img_map:
                chosen_im = img_map[name]
                break
        if chosen_im is None:
            chosen_im = max(img_map.values(), key=lambda im: im.width * im.height)

        rgb = chosen_im.convert("RGB")
        # Cap at ~1800px tall for fast Vision calls and crisp text legibility.
        if rgb.height > 1800:
            new_w = max(1, int(round(rgb.width * (1800 / rgb.height))))
            rgb = rgb.resize((new_w, 1800), Image.Resampling.LANCZOS)

        buf = io.BytesIO()
        rgb.save(buf, format="JPEG", quality=90, optimize=True)
        raw_jpg = buf.getvalue()

        out_idx += 1
        fname = f"{prefix}_{out_idx:02d}.jpg"
        (pages_dir / fname).write_bytes(raw_jpg)
        meta.append(
            {
                "filename": fname,
                "pdf_page": pdf_page_idx,
                "width": rgb.width,
                "height": rgb.height,
                "source": pdf_path.as_posix(),
                "bytes": len(raw_jpg),
            }
        )
    return meta


def scan_mp3_frames(data: bytes, start_offset: int) -> tuple[list[tuple[int, int]], int]:
    """Return list of (byte_offset, frame_len) for MPEG-1 Layer III frames and sample rate."""
    frames: list[tuple[int, int]] = []
    sample_rate = 44100
    pos = start_offset
    end = len(data)
    while pos + 4 <= end:
        if data[pos] == 0xFF and (data[pos + 1] & 0xE0) == 0xE0:
            b1 = data[pos + 1]
            b2 = data[pos + 2]
            ver = (b1 >> 3) & 0x03
            layer = (b1 >> 1) & 0x03
            br_idx = (b2 >> 4) & 0x0F
            sr_idx = (b2 >> 2) & 0x03
            pad = (b2 >> 1) & 0x01
            if ver == 3 and layer == 1 and 0 < br_idx < 15 and sr_idx < 3:
                br = BITRATES_V1_L3[br_idx] * 1000
                sr = SAMPLERATES_V1[sr_idx]
                flen = (144 * br) // sr + pad
                if pos + flen <= end:
                    frames.append((pos, flen))
                    sample_rate = sr
                    pos += flen
                    continue
        pos += 1
    return frames, sample_rate


def chunk_mp3_audio(
    mp3_path: Path,
    chunks_dir: Path,
    num_chunks: int = 6,
    overlap_sec: float = 20.0,
) -> list[dict]:
    """Slice an MP3 file losslessly on frame boundaries into overlapping chunks."""
    data = mp3_path.read_bytes()
    id3_end = parse_id3v2_end(data)
    frames, sr = scan_mp3_frames(data, id3_end)
    if not frames:
        raise RuntimeError(f"No MPEG-1 Layer III frames found in {mp3_path}")

    fps = sr / 1152.0
    total_frames = len(frames)
    core_len = math.ceil(total_frames / num_chunks)
    overlap_frames = int(round(overlap_sec * fps))

    chunks_dir.mkdir(parents=True, exist_ok=True)
    for old in chunks_dir.glob("chunk_*.mp3"):
        old.unlink()

    meta: list[dict] = []
    for i in range(num_chunks):
        start_f = max(0, i * core_len - (overlap_frames if i > 0 else 0))
        end_f = min(total_frames, (i + 1) * core_len + (overlap_frames if i < num_chunks - 1 else 0))
        if start_f >= end_f:
            continue
        byte_start = frames[start_f][0]
        last_off, last_len = frames[end_f - 1]
        byte_end = last_off + last_len
        chunk_bytes = data[byte_start:byte_end]

        fname = f"chunk_{i + 1:02d}.mp3"
        (chunks_dir / fname).write_bytes(chunk_bytes)
        start_sec = round(start_f / fps, 2)
        end_sec = round(end_f / fps, 2)
        meta.append(
            {
                "chunk": i + 1,
                "filename": fname,
                "start_frame": start_f,
                "end_frame": end_f,
                "start_sec": start_sec,
                "end_sec": end_sec,
                "duration_sec": round(end_sec - start_sec, 2),
                "bytes": len(chunk_bytes),
            }
        )

    (chunks_dir / "chunks_meta.json").write_text(
        json.dumps(
            {
                "source": mp3_path.as_posix(),
                "sample_rate": sr,
                "total_frames": total_frames,
                "total_duration_sec": round(total_frames / fps, 2),
                "num_chunks": len(meta),
                "overlap_sec": overlap_sec,
                "chunks": meta,
            },
            indent=2,
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )
    return meta


def prepare_test(
    test_id: int,
    out_root: Path = DEFAULT_OUT_ROOT,
    pages_only: bool = False,
    audio_only: bool = False,
    rc_only: bool = False,
) -> None:
    test_dir = out_root / f"test-{test_id:02d}"
    lc_pdf = ETS2027_ROOT / "Question/Listening" / f"E27 - LC{test_id:02d}.pdf"
    rc_pdf_clean = ETS2027_RC_CLEAN_ROOT / f"Reading_Test_{test_id:02d}.pdf"
    rc_pdf_fallback = ETS2027_ROOT / "Question/Reading" / f"E27 - RC{test_id:02d}.pdf"
    mp3_path = Path(ets2027_audio_relpath(test_id))

    if not audio_only:
        pages_dir = test_dir / "pages"
        meta_path = pages_dir / "pages_meta.json"
        if rc_only and meta_path.is_file():
            lc_meta = json.loads(meta_path.read_text(encoding="utf-8")).get("listening", [])
        else:
            lc_meta = extract_watermark_free_pages(
                lc_pdf, pages_dir, "lc", skip_pdf_pages=SKIP_LC_PDF_PAGES.get(test_id)
            )
        if rc_pdf_clean.is_file():
            rc_meta = extract_clean_rc_pages(rc_pdf_clean, pages_dir, "rc")
            rc_label = "clean Reading_Test"
        else:
            rc_meta = extract_watermark_free_pages(rc_pdf_fallback, pages_dir, "rc")
            rc_label = "watermark-free /DCTDecode"
        meta_path.write_text(
            json.dumps(
                {"test_id": test_id, "listening": lc_meta, "reading": rc_meta},
                indent=2,
                ensure_ascii=False,
            )
            + "\n",
            encoding="utf-8",
        )
        print(f"[test-{test_id:02d}] pages: {len(lc_meta)} LC + {len(rc_meta)} RC ({rc_label})")

    if not pages_only and not rc_only:
        chunks_dir = test_dir / "audio_chunks"
        chunks = chunk_mp3_audio(mp3_path, chunks_dir, num_chunks=6, overlap_sec=20.0)
        max_mb = max(c["bytes"] for c in chunks) / (1024 * 1024)
        print(
            f"[test-{test_id:02d}] audio: {len(chunks)} chunks "
            f"(max chunk {max_mb:.2f} MiB, ~{chunks[-1]['end_sec']/60:.2f} min total)"
        )


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Extract watermark-free ETS 2027 PDF pages and frame-aligned MP3 chunks."
    )
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--test", type=int, help="Test number 1..10")
    group.add_argument("--all", action="store_true", help="Prepare all 10 tests")
    parser.add_argument("--pages-only", action="store_true")
    parser.add_argument("--rc-only", action="store_true")
    parser.add_argument("--audio-only", action="store_true")
    parser.add_argument("--root", type=Path, default=DEFAULT_OUT_ROOT)
    args = parser.parse_args()

    if args.pages_only and args.audio_only:
        parser.error("Cannot specify both --pages-only and --audio-only")

    targets = list(range(1, 11)) if args.all else [args.test]
    for t in targets:
        prepare_test(
            t,
            out_root=args.root,
            pages_only=args.pages_only,
            audio_only=args.audio_only,
            rc_only=args.rc_only,
        )


if __name__ == "__main__":
    main()
