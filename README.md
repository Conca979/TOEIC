# TOEIC Practice Interactive Web Platform

Static, responsive web application for practicing 40 full-length TOEIC tests across Hackers TOEIC 3 (10 tests), Hackers TOEIC 2 (10 tests), ETS TOEIC 2026 (10 tests), and ETS TOEIC 2027 (10 tests) with official section timers, ETS scaled scoring (`10-990`), Listening script toggles, and `localStorage` persistence.

## Features

- 40 independent TOEIC test datasets (`extracted/test-01/test.json`..`extracted/test-10/test.json` for Hackers TOEIC 3, `extracted/hackers-2/test-01/test.json`..`extracted/hackers-2/test-10/test.json` for Hackers TOEIC 2, `extracted/ets-2026/test-01/test.json`..`extracted/ets-2026/test-10/test.json` for ETS TOEIC 2026, and `extracted/ets-2027/test-01/test.json`..`extracted/ets-2027/test-10/test.json` for ETS TOEIC 2027) covering 8,000 questions across Listening (Parts 1-4) and Reading (Parts 5-7).
- Timed mode (`50:00` Listening + `75:00` Reading) and untimed practice mode, with a sticky desktop reading/graphic pane alongside long question lists.
- Standard raw-to-scaled scoring (`5-495` per section, `10-990` total) with per-part accuracy breakdown and Review Mode.
- Single-track audio players for Hackers TOEIC 3, Hackers TOEIC 2, and ETS TOEIC 2027, plus a 54-track per-item/group audio player (with Prev/Next track controls, auto-advance, and per-card `Play Audio` buttons) for ETS TOEIC 2026.
- Global and per-item Listening Script toggles, per-question explanations, optional Blind Listening mode, and right-click/mobile option cross-out.
- Automatic `localStorage` persistence for answers, flags, timers, audio position, transcript notes, and attempt history, plus JSON export/import and optional cross-device cloud sync via Firebase Auth (Google sign-in) and Cloud Firestore.

## Project Layout

- `index.html`, `styles.css`, `app.js`, `sync.js`: zero-build static web application and optional Firebase Auth/Firestore sync module.
- `firebase.json`, `.firebaserc`, `firestore.rules`, `firestore.indexes.json`: Firebase CLI configuration and per-user Firestore Security Rules.
- `extracted/index.json`: multi-book catalog covering all 40 tests across 4 books.
- `extracted/test-XX/`, `extracted/hackers-2/test-XX/`, `extracted/ets-2026/test-XX/`, and `extracted/ets-2027/test-XX/`: per-test `test.json` and `images/` (cropped Listening visuals).
- `Hacker 3/AUDIO/TEST 1.mp3` ... `TEST 10.mp3`: local Listening audio tracks for Hackers TOEIC 3 (gitignored; hosted on GitHub Release `audio-hackers-3` as `H3-TEST-01.mp3`..`H3-TEST-10.mp3`).
- `HACKER 2/AUDIO HACKER/TEST 1.mp3` ... `TEST 10.mp3`: local Listening audio tracks for Hackers TOEIC 2 (gitignored; hosted on GitHub Release `audio-hackers-2` as `H2-TEST-01.mp3`..`H2-TEST-10.mp3`).
- `ETS_2026/ETS 2026 BẢN FULL/LISTENING/Audio/`: local 540 per-question/group MP3 tracks for ETS TOEIC 2026 (gitignored; hosted on GitHub Release `audio-ets-2026`).
- `ETS 2027/Audio/`: local Listening audio tracks for ETS TOEIC 2027 (gitignored; hosted on GitHub Release `audio-ets-2027` as `E27-TEST-01.mp3`..`E27-TEST-10.mp3`).
- `src/toeic/`: Python extraction, OCR fallback, assembly, audio trimming/publishing, and validation utilities (`extract_images.py`, `prepare_tests.py`, `prepare_hackers2.py`, `prepare_ets2026.py`, `prepare_ets2027.py`, `extract_ets2027.py`, `assemble_hackers2.py`, `assemble_ets2026.py`, `assemble_ets2027.py`, `trim_audio.py`, `publish_audio.py`, `win_ocr.py`, `validate_test.py`).
- `.github/workflows/deploy.yml`: GitHub Actions workflow for deploying `_site/` (HTML/CSS/JS, JSON datasets, and Listening images; MP3s streamed from GitHub Releases) to GitHub Pages.

## Local Development

Serve the repository root with any static HTTP server:

```sh
uv run python -m http.server 8123 --bind 127.0.0.1
```

Then open `http://127.0.0.1:8123/` in your browser. Local development serves local MP3 files by default; append `?audio=remote` to test GitHub Releases playback locally.

## Publishing Audio Assets

Audio files are hosted per book on GitHub Releases to keep the repository and GitHub Pages artifact well under 1 GB. To upload or verify release assets (requires authenticated `gh` CLI):

```sh
uv run python -m toeic.publish_audio --book all
uv run python -m toeic.publish_audio --book all --verify-only
uv run python -m toeic.publish_audio --tag audio-ets-2027 --dir "<path-to-mp3s>"
```

## Validation

Run the dataset schema validator across all four books:

```sh
uv run python -m toeic.validate_test --all
uv run python -m toeic.validate_test --all --root extracted/hackers-2
uv run python -m toeic.validate_test --all --root extracted/ets-2026
uv run python -m toeic.validate_test --all --root extracted/ets-2027
```
