# Project Overview

TOEIC interactive learning platform built from local Hacker 3 (`Hacker 3/`), Hackers TOEIC 2 (`HACKER 2/`), ETS TOEIC 2026 (`ETS_2026/`), and ETS TOEIC 2027 (`ETS 2027/` + `ETS 2027 - reading only/`) PDF and MP3 resources.

## Environment and Tooling

- Python project managed with `uv` (`pyproject.toml`, `uv.lock`, Python `>=3.10`).
- Dependencies: `pypdf`, `pillow`, `numpy`, `cryptography` (for AES-encrypted PDF text extraction).
- Run scripts via `uv run python -m ...`.

## Source Data Notes

- `Hacker 3/HAKER 3 LISTENING.pdf` (125 pages): each page stores one main full-page grayscale JPEG scan (`1234x1742`) plus a separate watermark overlay PNG in a nested Form XObject and an invisible OCR text layer (`3 Tr`). Extracting the main `/Image` XObject directly from `/Resources/XObject` avoids the overlay watermark.
- `Hacker 3/HACKER 3 READING.pdf` (290 pages): 29 pages per test across 10 tests (`pp. 1-29`, `30-58`, ..., `262-290`), combining vector text with embedded passage/layout images.
- Listening Tests 04-05 anomaly: pages 40-60 total 21 pages instead of 26:
  - Test 04 (`pp. 40-48`, 9 pages) originally omitted source pages for Listening Part 1 Q1-Q2, Part 3 Q65-Q70, and Part 4 Q71-Q82. Those missing items and graphics (`part1_q01.jpg`, `part1_q02.jpg`, `part3_q65-67.jpg`, `part3_q68-70.jpg`) have been simulated from `extracted/test-04/script.md` and aligned with official answers in `Hacker 3/Hacker 3 Key/AK-Listening-Test04.jpg` (marked `"simulated": true` in `extracted/test-04/test.json`).
  - Test 05 (`pp. 49-60`, 12 pages) is missing only its cover page.
- `HACKER 2/`: modern TOEIC format, 10 complete 200-question tests:
  - `HACKER 2 LISTENING.pdf` (140 pages, 14 pages per test): clean single JPEG scan per page (`1433x2024` for Test 01, `1177x1662` for Tests 02-10, `1177x1660` for Test 08) with embedded OCR text layer. Odd tests place graphics on local pp. 10 (L/R), 12 (R), 13 (L/R); even tests place graphics on local pp. 9 (R), 10 (L/R), 13 (L/R).
  - `HACKER 2 READING.pdf` (300 pages, 30 pages per test): clean JPEG scan plus embedded OCR text layer.
  - `HACKER 2 LISTENING TRANSCRIPT.pdf` (61 pages, AES-encrypted with empty user password): `p. 1` cover, then 6 pages per test (`2-7` .. `56-61`) containing Listening Answer Keys (`Q1-100`) and all 540 verbatim Listening scripts.
  - `KEY RC HACKER 2/TEST 1.png` .. `TEST 10.png`: Reading Answer Keys (`Q101-200`).
  - `AUDIO HACKER/TEST 1.mp3` .. `TEST 10.mp3`: Listening MP3s. The original truncated 3.5 MB `Test 8.mp3` is preserved as `Test 8.truncated.bak` (gitignored) and replaced by the complete external recording as `TEST 8.mp3` (33.5 MB, 49m59s, no intro jingle).
- `ETS_2026/ETS 2026 BẢN FULL/`: three pure-scan PDFs (`0` embedded OCR text; 4 full-width horizontal JPEG strips `/Im0`..`/Im3` per page at ~2430 px width):
  - `LISTENING/LISTENING ETS 2026.pdf` (144 pages): 14 pages per test (`pp. 1-14` .. `127-140`), plus Listening Answer Keys on `pp. 142-144`.
  - `READING/READING ETS 2026.pdf` (304 pages): 30 pages per test (`pp. 1-30` .. `271-300`), plus Reading Answer Keys on `pp. 302-304`.
  - `LISTENING/TRANSCRIPT.pdf` (296 pages): `p. 1` cover, `pp. 2-4` keys, `p. 5` title, followed by Tests 01-10 (`6-34`, `35-64`, `65-93`, `94-122`, `123-151`, `152-180`, `181-209`, `210-238`, `239-267`, `268-296`).
  - `LISTENING/Audio/`: 540 per-question/group MP3 files (`E26-T01-01.mp3`..`E26-T10-98-100.mp3`, 54 tracks per test).
- `ETS 2027/` and `ETS 2027 - reading only/`: 10 complete 200-question tests (modern TOEIC format):
  - `ETS 2027/Question/Listening/E27 - LC01.pdf` .. `E27 - LC10.pdf`: pure scans with separate watermark overlay (`/FlateDecode`, `383x160`); extracting the largest `/DCTDecode` XObject yields clean watermark-free page JPEGs. `LC06` duplicates printed pages 94-95 (PDF pp. 10-11 are smudged; pp. 12-13 are clean), skipped deterministically in `prepare_ets2027.py`.
  - `ETS 2027/Question/Reading/E27 - RC01.pdf` .. `E27 - RC10.pdf`: genuine physical Korean YBM book scans (skip cover PDF p. 1 on all 10 tests; `RC01` blank PDF p. 2 has no `/DCTDecode` image and is skipped automatically, yielding exact 28 content pages per test: `rc_01-03` Part 5, `rc_04-07` Part 6, `rc_08-18` Part 7 Single, `rc_19-28` Part 7 Double/Triple). `ETS 2027` Reading (`Q101-200`) is extracted verbatim from these genuine scans via parallel visual extraction subagents and audited against WinRT OCR. Do NOT use `ETS 2027 - reading only/ĐỀ READING/Reading_Test_01..10.pdf` — those are flawed AI/OCR re-typesets with severe Part 7 omissions and hallucinations (e.g., T08 `Q172-175` replaced with a fabricated article, T06 `Q186-190` truncated PR, T09 `Q186-190` dropped byline/paragraph/sentences).
  - `ETS 2027 - reading only/KEY READING/Key_Test_01.pdf` .. `Key_Test_10.pdf`: official Reading answer keys (`Q101-200`, 1,000 answers). Invisible text layers contain mismatched/duplicated PDF layers, so all 10 were read from high-resolution rendered page images into `extracted/ets-2027/test-XX/parts/reading_answers.json` (0 diffs on T03/T07/T09 cross-checks, 0/1,000 mismatches against the re-extracted genuine Reading scans).
  - `ETS 2027/Audio/ETS_Official_LC_Full_2-1_(2026)/Test_01..05_Full_(2026).mp3` and `ETS_Official_LC_Full_2-2_(2026)/Test_06..10_Full_(2026).mp3`: clean English single-track 128 kbps 44.1 kHz MP3s (~45-46 min each, no Korean intro to trim).
  - No official Listening answer key or transcript PDF is included in `ETS 2027/`; Listening transcripts and answers were generated and cross-audited via 2-pass Vertex AI `gemini-3.1-pro-preview` multimodal verification (`2/1,000` Pass A/B disagreements tie-broken with `HIGH` thinking) and documented in `missing_notes`.

## Architecture and Conventions

- `src/toeic/extract_images.py`: extracts Hacker 3 Listening Part 1 photos and Part 3/4 boxed graphics into `extracted/test-XX/images/` along with `manifest.json`.
  - Part 1 uses row/column ink-density segmentation.
  - Part 3 and Part 4 detect outermost rectangular bordered graphics (with a column-band fallback) and map them to question groups via `"Look at the graphic"` occurrences in the OCR text layer.
- `src/toeic/prepare_tests.py`: deterministically slices `source_listening.pdf`, `source_reading.pdf`, `ocr_listening.txt`, `ocr_reading.txt`, `pages/`, and `images/` for all 10 Hacker 3 tests (`extracted/test-01/` through `extracted/test-10/`).
- `src/toeic/prepare_hackers2.py`: prepares all 10 Hackers TOEIC 2 tests (`--test N` or `--all`, plus `--images-only`): decrypts `HACKER 2 LISTENING TRANSCRIPT.pdf` into `extracted/hackers-2/test-XX/listening_seed.json` (`100` Listening answers + `54` scripts), performs resolution-scaled Part 1 photo and odd/even Part 3/4 graphic cropping (`11` images + `manifest.json`), renders downscaled page JPEGs and 3x-upscaled `pages/key_reading.png`, and dumps `ocr_listening.txt` / `ocr_reading.txt`.
- `src/toeic/prepare_ets2026.py`: stitches the 4-strip scanned pages in `ETS_2026/` (`--test N` or `--all`, plus `--images-only`), crops `key_listening.jpg` / `key_reading.jpg`, renders downscaled page JPEGs into `extracted/ets-2026/test-XX/pages/`, and crops the 11 Listening images per test (`6` Part 1 photos + `5` Part 3/4 graphics) into `extracted/ets-2026/test-XX/images/` with `manifest.json`.
- `src/toeic/win_ocr.py`: local Windows WinRT OCR (`Windows.Media.Ocr.OcrEngine`) fallback parser for Part 7 double-passage slices and Reading key cross-checks when needed.
- `src/toeic/assemble_hackers2.py`: assembles `extracted/hackers-2/test-XX/parts/*.json` into `extracted/hackers-2/test-XX/test.json`, validates against `validate_test`, and rebuilds `extracted/index.json` (`--update-index`) across all 3 books.
- `src/toeic/assemble_ets2026.py`: assembles `extracted/ets-2026/test-XX/parts/*.json` with the 54 deterministic `audio_tracks`, validates against `validate_test`, and hosts `update_index()` for `extracted/index.json` across `hackers-3`, `hackers-2`, `ets-2026`, and `ets-2027` (including `audio_release_base` and `audio_asset` metadata).
- `src/toeic/prepare_ets2027.py`: extracts watermark-free `/DCTDecode` LC page JPEGs (skipping smudged duplicate PDF pp. 10-11 of `LC06`), genuine watermark-free `/DCTDecode` RC page JPEGs from `ETS 2027/Question/Reading/E27 - RC01..10.pdf` (skipping cover PDF p. 1 and blank `RC01` p. 2 for 28 pages/test), and 6 overlapping frame-aligned MP3 chunks (~8 min, 20s overlap, <=7.63 MiB each) per test into `extracted/ets-2027/test-XX/`.
- `src/toeic/extract_ets2027.py`: resumable Vertex AI Gemini Pro (`gemini-3.1-pro-preview` on `locations/global`, credentials via gitignored `.env` `GOOGLE_ACCESS_TOKEN` / `GOOGLE_CLOUD_PROJECT` with multiline-safe token loading) 2-pass pipeline: page mapping, normalized `box_2d` Pillow image cropping on full-res LC pages (11 images/test), LC Q32-100 extraction prior to audio transcription, 6-chunk inline MP3 transcription with auto 2-half split fallback and micro-slice repair (54 scripts/test), Reading Pass 1/2 proofreading anchored to `parts/reading_answers.json`, multimodal dual-pass Listening solving with `HIGH`-thinking tie-breakers, and token-usage logging to `extracted/ets-2027/token_usage.jsonl`.
- `src/toeic/assemble_ets2027.py`: assembles `extracted/ets-2027/test-XX/parts/*.json` into `extracted/ets-2027/test-XX/test.json`, normalizes Part 5 blanks / Part 6 inline `[131..146]` markers / Part 7 title asterisks, validates schema and programmatic invariants, and rebuilds `extracted/index.json` (`--update-index`).
- `src/toeic/publish_audio.py`: idempotently creates per-book GitHub Releases and uploads Listening MP3 assets (`--book hackers-3|ets-2026|hackers-2|ets-2027|all`, or custom `--tag <tag> --dir <path>`), skipping assets whose remote byte size already matches and verifying final counts/sizes.
- `src/toeic/inject_scripts.py`: parses `extracted/test-XX/script.md` (54 Listening scripts per test across Part 1-4) and injects `"script"` fields into `extracted/test-XX/test.json`.
- `src/toeic/simulate_test4.py`: generates Test 04's simulated Part 1 photos, Part 3 graphics, and Q1-Q2 / Q65-Q82 prompts/options from `extracted/test-04/script.md` and updates `manifest.json` and `extracted/index.json`.
- `src/toeic/validate_test.py`: validates the unified 200-question JSON contract (`--test N` or `--all`, with `--root`) across `listening` (`part1`..`part4`), `reading` (`part5`..`part7`), single `audio_file` or 54-item `audio_tracks`, Listening `"script"` coverage (54/54), per-question `"explanation"` coverage (200/200), option completeness, answer validity (`A`-`D` / `A`-`C`), and image/audio file existence.
- `src/toeic/trim_audio.py`: idempotently strips Korean intro/jingle headers immediately following ID3v2 tags via intro prefix hash check (`--book hackers-3|hackers-2|all`):
  - `hackers-3`: strips `689` frames (`18.0s`) from `Hacker 3/AUDIO/TEST 1.mp3` .. `TEST 10.mp3`.
  - `hackers-2`: strips `727` frames (`19.0s`) from `HACKER 2/AUDIO HACKER/TEST 1.mp3` .. `TEST 7.mp3`, `TEST 9.mp3`, and `TEST 10.mp3` (skips `TEST 8.mp3`, which starts directly without an intro).
- `extracted/index.json`: multi-book catalog (`books` with per-book `audio_release_base` + 40 `tests` across `hackers-3`, `hackers-2`, `ets-2026`, and `ets-2027`, with `id`, `book`, `base_dir`, `json_path`, `audio_file` + `audio_asset` or `audio_tracks_count`, `question_count`, `image_count`, `complete`, `missing_notes`).
- `extracted/test-XX/test.json`, `extracted/hackers-2/test-XX/test.json`, `extracted/ets-2026/test-XX/test.json`, and `extracted/ets-2027/test-XX/test.json`: self-contained 200-question dataset per test with unified Listening + Reading structure, spoken `script` blocks, short per-question `explanation` strings, and relative image paths (`images/...`).

## Audio Hosting Convention (GitHub Releases)

- Listening MP3s are kept locally on disk for development and validation, ignored by Git (`.gitignore`), and hosted publicly as per-book GitHub Releases so the repo and GitHub Pages artifact stay small:
  - `audio-hackers-3`: 10 files named `H3-TEST-01.mp3` .. `H3-TEST-10.mp3` (446.4 MiB, mapped from `Hacker 3/AUDIO/TEST 1.mp3` .. `TEST 10.mp3`).
  - `audio-hackers-2`: 10 files named `H2-TEST-01.mp3` .. `H2-TEST-10.mp3` (436.9 MiB, mapped from `HACKER 2/AUDIO HACKER/TEST 1.mp3` .. `TEST 10.mp3`).
  - `audio-ets-2026`: 540 files named `E26-T01-01.mp3` .. `E26-T10-98-100.mp3` (386.0 MiB).
  - `audio-ets-2027`: 10 files named `E27-TEST-01.mp3` .. `E27-TEST-10.mp3` (416.8 MiB, collected recursively from `ETS 2027/Audio/`).
- Adding a future book (for example `ets-2027`):
  1. Upload MP3s to a dedicated release tag (`audio-ets-2027`) with `uv run python -m toeic.publish_audio --tag audio-ets-2027 --dir "<audio-dir>"`.
  2. Add the book's `audio_release_base` (`https://github.com/Conca979/TOEIC/releases/download/<tag>`) in `extracted/index.json` (and `audio_asset` on single-track test entries if the release asset name differs from the local filename).
  3. Ensure the new audio directory's `*.mp3` files are ignored in `.gitignore`.

## Static Web Application and Deployment

- `index.html`, `styles.css`, `app.js`, `sync.js`: pure static responsive multi-book web application (minimal white UI, zero build step) served from the repository root.
  - Loads `extracted/index.json` and per-test `test.json`, images via `base_dir`, and audio via `resolveAudioUrl(rawPath, meta)`: uses local relative paths on `localhost`/`127.0.0.1` (overridable with `?audio=remote` / `?audio=local`), and GitHub Releases download URLs (`audio_release_base`) on deployed GitHub Pages.
  - Dynamically renders Overview book filter tabs (`All Books (40)`, `Hackers TOEIC 3 (10)`, `Hackers TOEIC 2 (10)`, `ETS TOEIC 2026 (10)`, `ETS TOEIC 2027 (10)`) from `extracted/index.json` and groups the test selector by book.
  - Distinguishes simulated-source notices (`Complete (Simulated)`) from AI-audited Listening key notices (`Complete (AI Key)`).
  - Implements TOEIC timing (`50:00` Listening + `75:00` Reading) and scaled scoring (`5-495` per section, `10-990` total).
  - Supports two switchable test interfaces sharing the exact same `localStorage` / Firestore attempt state (`uiMode: 'cbt' | 'study'` stored in `toeic_active_test`):
    - **Official IIG CBT Simulator (`body.is-cbt-mode`, `#cbt-shell`):** Full-viewport replica of the IIG Vietnam TOEIC L&R CBT layout — navy topbar (`Listening/Reading: Questions X of 200`, blue volume popover, white `N/200` counter, blue `HH:MM:SS` countdown clock starting at `02:00:00` for fresh CBT runs, orange `Submit`), uniform 50/50 independently scrollable split panes across all 7 parts (bordered document boxes with `---[131]---` Part 6 markers and `.table-scroll` table wrappers on the left, native circular radio option cards on the right, no cross-out/text-selection during active exam), auto-advancing Listening for 54-track ETS 2026 (manual `Next Question` helper for single-track MP3 books), Reading bottom bar (`Mark item for review` checkbox + flush blue Question Navigator icon + green `<` / `>` buttons), timeline Question Navigator modal, and red `NOTIFICATION` unanswered-question submit confirmation modal (`official_layout/` reference media is gitignored).
    - **Study View:** Continuous per-part workspace with pinned left passages/graphics (`position: sticky` on desktop `>= 768px`), global/per-item Listening Script switch (`<input type="checkbox" switch>`), optional Blind Listening mode, per-question `Show Explanation` toggle, and right-click / `[x]` option cross-out.
  - Persists progress in `localStorage` (`toeic_active_test`, `toeic_attempt_test_XX` for Hackers 3, `toeic_attempt_hackers-2_test_XX` for Hackers 2, `toeic_attempt_ets-2026_test_XX` for ETS 2026, `toeic_attempt_ets-2027_test_XX` for ETS 2027, corresponding `toeic_scripts_*` keys, and `toeic_history`) with JSON export/import.
  - Optional cross-device sync via `sync.js` using Firebase Auth (Google sign-in) and Cloud Firestore (`toeic-d2cba`, region `asia-southeast1`) loaded via modular Google CDN ES imports. Stores per-user documents at `users/{uid}/progress/{key}` (`{ value, updatedAt }`), merges cloud and local state on sign-in (newest timestamp wins; `toeic_history` deduplicated and merged), debounces interactive saves (2 s), flushes immediately on submit/reset/clear/import/pagehide, and keeps 1 s timer and 1.5 s audio ticks local-only until pause or flush.
- `firebase.json`, `.firebaserc`, `firestore.rules`, `firestore.indexes.json`: Firebase CLI configuration and per-user Firestore Security Rules restricting access to `users/{uid}/progress/toeic_*` for the authenticated `uid`.
- `.github/workflows/deploy.yml`: GitHub Actions workflow assembling `_site/` (`index.html`, `styles.css`, `app.js`, `sync.js`, `extracted/index.json`, and `extracted/**/test.json` + `images/`, excluding MP3s) and deploying to GitHub Pages.
