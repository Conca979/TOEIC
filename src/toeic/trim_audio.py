from __future__ import annotations

import argparse
import hashlib
from pathlib import Path

FRAMES_TO_TRIM = 689  # 689 frames * 1152 / 44100 Hz = 17.998s (Korean intro + jingle)
INTRO_PREFIX_HASHES = {
    "c6b10eee3a950af7",
    "41ac98ed51cc7485",
    "edb9aedd891633a0",
}

# Hackers TOEIC 2: jingle fades by ~17.7s, silence 18.0-20.1s, speech at frame 772 (20.17s).
# Cutting 727 frames (18.991s) leaves 45 frames (1.18s) of clean lead-in silence.
HACKERS2_FRAMES_TO_TRIM = 727
HACKERS2_INTRO_PREFIX_HASHES = {
    "d90d7fa44996b9bd",  # Tests 1, 2, 3, 4, 6, 7, 9
    "0ea21e866480aad0",  # Test 5
    "a936285473d967f5",  # Test 10
}


def parse_id3v2_end(data: bytes) -> int:
    """Return byte offset immediately after the ID3v2 header, or 0 if absent."""
    if len(data) >= 10 and data[:3] == b"ID3":
        size = (
            ((data[6] & 0x7F) << 21)
            | ((data[7] & 0x7F) << 14)
            | ((data[8] & 0x7F) << 7)
            | (data[9] & 0x7F)
        )
        return 10 + size
    return 0


def find_frame_cut_offset(data: bytes, start_offset: int, frame_count: int) -> int:
    """Walk `frame_count` MPEG-1 Layer III 128kbps 44.1kHz frames and return the cut offset."""
    pos = data.find(b"\xff\xfb", start_offset)
    if pos < 0:
        raise RuntimeError(f"No MP3 sync header found at or after offset {start_offset}")
    for idx in range(frame_count):
        if pos + 4 > len(data) or data[pos] != 0xFF or (data[pos + 1] & 0xE0) != 0xE0:
            raise RuntimeError(f"Invalid MP3 frame sync at frame {idx} (offset {pos})")
        padding = (data[pos + 2] >> 1) & 1
        pos += 417 + padding
    if pos + 4 > len(data) or data[pos] != 0xFF or (data[pos + 1] & 0xE0) != 0xE0:
        raise RuntimeError(f"Invalid MP3 frame sync at cut offset {pos}")
    return pos


def trim_mp3_intro(
    mp3_path: Path,
    frames_to_trim: int = FRAMES_TO_TRIM,
    intro_prefix_hashes: set[str] = INTRO_PREFIX_HASHES,
) -> tuple[bool, int]:
    """Losslessly strip the Korean intro from a Hackers TOEIC MP3 file."""
    data = mp3_path.read_bytes()
    id3_end = parse_id3v2_end(data)
    prefix_hash = hashlib.sha256(data[id3_end : id3_end + 16000]).hexdigest()[:16]

    if prefix_hash not in intro_prefix_hashes:
        return False, len(data)

    cut_pos = find_frame_cut_offset(data, id3_end, frames_to_trim)
    trimmed = data[:id3_end] + data[cut_pos:]
    mp3_path.write_bytes(trimmed)
    return True, len(trimmed)


def trim_all_audio(
    audio_dir: Path = Path("Hacker 3/AUDIO"),
    frames_to_trim: int = FRAMES_TO_TRIM,
    intro_prefix_hashes: set[str] = INTRO_PREFIX_HASHES,
    skip_tests: set[int] | None = None,
    label: str = "hackers-3",
) -> None:
    skips = skip_tests or set()
    for test_id in range(1, 11):
        mp3_path = audio_dir / f"TEST {test_id}.mp3"
        if test_id in skips:
            size = mp3_path.stat().st_size if mp3_path.is_file() else 0
            print(f"[{label}] TEST {test_id:02d}: SKIPPED (external audio without intro) ({size:,} bytes)")
            continue
        changed, new_size = trim_mp3_intro(
            mp3_path,
            frames_to_trim=frames_to_trim,
            intro_prefix_hashes=intro_prefix_hashes,
        )
        status = "TRIMMED" if changed else "ALREADY TRIMMED (skipped)"
        print(f"[{label}] TEST {test_id:02d}: {status} ({new_size:,} bytes)")


def main() -> None:
    parser = argparse.ArgumentParser(description="Losslessly trim Korean intro jingles from Hackers TOEIC MP3s.")
    parser.add_argument(
        "--book",
        choices=["hackers-3", "hackers-2", "all"],
        default="hackers-3",
        help="Target book (default: hackers-3)",
    )
    args = parser.parse_args()

    if args.book in ("hackers-3", "all"):
        trim_all_audio(
            audio_dir=Path("Hacker 3/AUDIO"),
            frames_to_trim=FRAMES_TO_TRIM,
            intro_prefix_hashes=INTRO_PREFIX_HASHES,
            label="hackers-3",
        )
    if args.book in ("hackers-2", "all"):
        trim_all_audio(
            audio_dir=Path("HACKER 2/AUDIO HACKER"),
            frames_to_trim=HACKERS2_FRAMES_TO_TRIM,
            intro_prefix_hashes=HACKERS2_INTRO_PREFIX_HASHES,
            skip_tests={8},
            label="hackers-2",
        )


if __name__ == "__main__":
    main()
