from __future__ import annotations

import argparse
import json
import re
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from PIL import Image

QUESTION_START_RE = re.compile(r"^(\d{3})\s*[.,](?:\s*(.*))?$")
OPTION_START_RE = re.compile(r"^\(?([A-D])\)\s*(.+)$")
DIRECTIONS_RE = re.compile(r"^Questions\s+\d+[-–]\d+\s+refer\s+to\s+.+$", re.IGNORECASE)
NOISE_LINE_RE = re.compile(
    r"^(?:GO ON TO THE NEXT PAGE|TEST\s+\d+(?:\s+\d+)?|[▲▼◄►◀▶]+)$",
    re.IGNORECASE,
)
PAGE_NUM_RE = re.compile(r"^\d{1,3}$")


def ocr_images_batch(image_paths: list[Path]) -> dict[str, list[dict[str, Any]]]:
    """Run Windows built-in WinRT OCR (en-US) on a list of images and return lines with bounding boxes."""
    abs_paths = [str(p.resolve()) for p in image_paths]
    with tempfile.TemporaryDirectory() as tmpdir:
        tmp = Path(tmpdir)
        in_json = tmp / "inputs.json"
        out_json = tmp / "ocr_out.json"
        ps_script = tmp / "run_ocr.ps1"
        in_json.write_text(json.dumps(abs_paths), encoding="utf-8")

        ps_code = r"""
param([string]$InputJson, [string]$OutputJson)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
Function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  $netTask.Result
}
[void][Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
[void][Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType=WindowsRuntime]
[void][Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime]
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US'))
if ($null -eq $engine) {
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
}
$paths = Get-Content -Raw -Encoding UTF8 $InputJson | ConvertFrom-Json
$results = @{}
foreach ($p in $paths) {
  $fs = [System.IO.File]::OpenRead($p)
  try {
    $ras = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($fs)
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($ras)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $res = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $lines = @()
    foreach ($ln in @($res.Lines)) {
      $words = @($ln.Words)
      if ($words.Count -eq 0) { continue }
      $x1 = ($words | ForEach-Object { $_.BoundingRect.X } | Measure-Object -Minimum).Minimum
      $y1 = ($words | ForEach-Object { $_.BoundingRect.Y } | Measure-Object -Minimum).Minimum
      $x2 = ($words | ForEach-Object { $_.BoundingRect.X + $_.BoundingRect.Width } | Measure-Object -Maximum).Maximum
      $y2 = ($words | ForEach-Object { $_.BoundingRect.Y + $_.BoundingRect.Height } | Measure-Object -Maximum).Maximum
      $lines += @{
        text = $ln.Text
        x = [double]$x1
        y = [double]$y1
        w = [double]($x2 - $x1)
        h = [double]($y2 - $y1)
      }
    }
    $results[$p] = $lines
  } finally {
    $fs.Dispose()
  }
}
$results | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 $OutputJson
"""
        ps_script.write_text(ps_code, encoding="utf-8")
        proc = subprocess.run(
            ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ps_script), str(in_json), str(out_json)],
            capture_output=True,
            text=True,
            check=False,
        )
        if proc.returncode != 0 or not out_json.is_file():
            raise RuntimeError(f"WinRT OCR failed (rc={proc.returncode}): {proc.stderr.strip()}")
        raw = json.loads(out_json.read_text(encoding="utf-8-sig"))
        return {p: raw.get(str(Path(p).resolve()), []) for p in [str(x) for x in image_paths]}


def _clean_line(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def _is_footer_or_tab(ln: dict[str, Any], page_w: int, page_h: int) -> bool:
    txt = _clean_line(ln["text"])
    if not txt:
        return True
    if ln["x"] > page_w * 0.90:
        return True
    if ln["y"] > page_h * 0.90 and (PAGE_NUM_RE.match(txt) or NOISE_LINE_RE.match(txt) or "TEST" in txt.upper() or "NEXT PAGE" in txt.upper()):
        return True
    if NOISE_LINE_RE.match(txt):
        return True
    return False


def _merge_same_row_lines(col_lines: list[dict[str, Any]], y_tol: float = 12.0) -> list[dict[str, Any]]:
    """Merge OCR segments on the same visual line within a column (e.g. '176.' + 'According to...')."""
    if not col_lines:
        return []
    ordered = sorted(col_lines, key=lambda l: (l["y"], l["x"]))
    rows: list[list[dict[str, Any]]] = [[ordered[0]]]
    for ln in ordered[1:]:
        anchor_y = rows[-1][0]["y"]
        if abs(ln["y"] - anchor_y) <= y_tol:
            rows[-1].append(ln)
        else:
            rows.append([ln])
    merged: list[dict[str, Any]] = []
    for row in rows:
        row.sort(key=lambda l: l["x"])
        merged.append({
            "text": " ".join(_clean_line(r["text"]) for r in row),
            "x": row[0]["x"],
            "y": row[0]["y"],
            "w": max(r["x"] + r["w"] for r in row) - row[0]["x"],
            "h": max(r["h"] for r in row),
        })
    return merged


def parse_two_column_questions(
    lines: list[dict[str, Any]],
    page_w: int,
    page_h: int,
    q_min: int,
    q_max: int,
    answers: dict[int, str],
    explanations: dict[int, str],
) -> list[dict[str, Any]]:
    """Parse two-column TOEIC multiple-choice questions from OCR lines."""
    clean = [ln for ln in lines if not _is_footer_or_tab(ln, page_w, page_h)]
    left = _merge_same_row_lines([ln for ln in clean if ln["x"] < page_w * 0.48])
    right = _merge_same_row_lines([ln for ln in clean if ln["x"] >= page_w * 0.48])
    ordered = left + right

    questions: list[dict[str, Any]] = []
    cur_q: dict[str, Any] | None = None
    cur_opt: str | None = None

    for ln in ordered:
        txt = _clean_line(ln["text"])
        qm = QUESTION_START_RE.match(txt)
        if qm:
            q_num = int(qm.group(1))
            if q_min <= q_num <= q_max:
                if cur_q is not None:
                    questions.append(cur_q)
                cur_q = {
                    "number": q_num,
                    "question": (qm.group(2) or "").strip(),
                    "options": {},
                    "answer": answers[q_num],
                    "explanation": explanations[q_num],
                }
                cur_opt = None
                continue

        if cur_q is None:
            continue

        om = OPTION_START_RE.match(txt)
        if om:
            opt_key = om.group(1)
            cur_opt = opt_key
            cur_q["options"][opt_key] = om.group(2).strip()
            continue

        if cur_opt is not None:
            cur_q["options"][cur_opt] = f"{cur_q['options'][cur_opt]} {txt}".strip()
        else:
            cur_q["question"] = f"{cur_q['question']} {txt}".strip()

    if cur_q is not None:
        questions.append(cur_q)

    return questions


def _lines_to_paragraphs(lines: list[dict[str, Any]]) -> str:
    if not lines:
        return ""
    sorted_lines = sorted(lines, key=lambda l: (l["y"], l["x"]))
    heights = [max(8.0, float(l["h"])) for l in sorted_lines]
    med_h = sorted(heights)[len(heights) // 2]

    paras: list[str] = []
    cur_para: list[str] = []
    prev_bottom: float | None = None
    for ln in sorted_lines:
        txt = _clean_line(ln["text"])
        if not txt:
            continue
        if prev_bottom is not None and (ln["y"] - prev_bottom) > med_h * 0.75:
            if cur_para:
                paras.append(" ".join(cur_para))
                cur_para = []
        cur_para.append(txt)
        prev_bottom = max(prev_bottom or 0.0, float(ln["y"]) + float(ln["h"]))
    if cur_para:
        paras.append(" ".join(cur_para))
    return "\n\n".join(paras)


def parse_double_passage_page(
    lines: list[dict[str, Any]],
    page_w: int,
    page_h: int,
    passage_types: list[tuple[str, str]],
) -> tuple[str, list[dict[str, str]]]:
    """Extract directions and two stacked passages from a double-passage page."""
    clean = [ln for ln in lines if not _is_footer_or_tab(ln, page_w, page_h)]
    clean.sort(key=lambda l: l["y"])

    directions = ""
    body: list[dict[str, Any]] = []
    for ln in clean:
        txt = _clean_line(ln["text"])
        if not directions and DIRECTIONS_RE.match(txt):
            directions = txt
            continue
        body.append(ln)

    # Find largest vertical gap in the middle band [0.35*h .. 0.65*h]
    body_sorted = sorted(body, key=lambda l: l["y"])
    best_split = page_h * 0.50
    best_gap = -1.0
    for a, b in zip(body_sorted[:-1], body_sorted[1:]):
        mid_y = (a["y"] + a["h"] + b["y"]) / 2
        if page_h * 0.35 <= mid_y <= page_h * 0.65:
            gap = b["y"] - (a["y"] + a["h"])
            if gap > best_gap:
                best_gap = gap
                best_split = mid_y

    top_lines = [ln for ln in body_sorted if ln["y"] < best_split]
    bot_lines = [ln for ln in body_sorted if ln["y"] >= best_split]

    passages: list[dict[str, str]] = []
    for (ptype, title), grp_lines in zip(passage_types, [top_lines, bot_lines]):
        passages.append({
            "type": ptype,
            "title": title,
            "content": _lines_to_paragraphs(grp_lines),
        })
    return directions, passages


def build_test03_b1(test_dir: Path = Path("extracted/ets-2026/test-03")) -> Path:
    pages_dir = test_dir / "pages"
    img_paths = [pages_dir / f"R_p{p:02d}.jpg" for p in (20, 21, 22, 23)]
    ocr_map = ocr_images_batch(img_paths)

    answers = {
        176: "C", 177: "B", 178: "A", 179: "D", 180: "B",
        181: "B", 182: "C", 183: "B", 184: "A", 185: "D",
    }
    explanations = {
        176: "The Web page states that the company's bicycles are manufactured using components crafted by local craftspeople.",
        177: "The About section invites customers to photograph their bicycles in use and post those photos on social media.",
        178: "In the online review, Mr. Stewart notes that he found out about the business after speaking with a coworker.",
        179: "The company posted a 10-to-12-week delivery notice for August 15 onward, yet Mr. Stewart's August 20 order arrived in only two weeks.",
        180: "In context, 'meet the demand' means to satisfy or fulfill customer demand for the cargo bicycles.",
        181: "The article profiles Milne Associates, detailing its history, leadership, and theatre seating projects across multiple cities.",
        182: "The article describes the business as century-old and states that it was founded by Jackson Milne's great-grandfather, Angus Milne.",
        183: "In her review, Ms. Nandi writes that one day was not enough and she is already planning another visit later in the summer.",
        184: "In context, someone who 'appreciates' delicious food at a reasonable price values or enjoys it.",
        185: "The article credits Milne Associates with designing the Wolff Theatre's seats, and Ms. Nandi praises the theatre's new, comfortable seating.",
    }

    def _dims(p: Path) -> tuple[int, int]:
        with Image.open(p) as im:
            return im.size

    w20, h20 = _dims(img_paths[0])
    dir1, pass1 = parse_double_passage_page(
        ocr_map[str(img_paths[0])],
        w20,
        h20,
        [("Web page", "Branxley Cycles - About Our Products"), ("online review", "Review of Branxley Cycles")],
    )
    w21, h21 = _dims(img_paths[1])
    qs1 = parse_two_column_questions(ocr_map[str(img_paths[1])], w21, h21, 176, 180, answers, explanations)

    w22, h22 = _dims(img_paths[2])
    dir2, pass2 = parse_double_passage_page(
        ocr_map[str(img_paths[2])],
        w22,
        h22,
        [("article", "Milne Associates"), ("review", "City Travel Review: Plenty to See and Do in Edinburgh")],
    )
    w23, h23 = _dims(img_paths[3])
    qs2 = parse_two_column_questions(ocr_map[str(img_paths[3])], w23, h23, 181, 185, answers, explanations)

    out_path = test_dir / "parts" / "reading_p7_b1.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        "part7": [
            {
                "group_id": "q176-180",
                "directions": dir1 or "Questions 176-180 refer to the following Web page and online review.",
                "passages": pass1,
                "questions": qs1,
            },
            {
                "group_id": "q181-185",
                "directions": dir2 or "Questions 181-185 refer to the following article and review.",
                "passages": pass2,
                "questions": qs2,
            },
        ]
    }
    out_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return out_path


def main() -> None:
    parser = argparse.ArgumentParser(description="Local WinRT OCR fallback for filtered TOEIC Part 7 pages.")
    parser.add_argument("--test", type=int, required=True)
    parser.add_argument("--slice", required=True, choices=["reading_p7_b1"])
    args = parser.parse_args()

    if args.test == 3 and args.slice == "reading_p7_b1":
        out = build_test03_b1()
        data = json.loads(out.read_text(encoding="utf-8"))
        stats = [
            {
                "group_id": g["group_id"],
                "passages": [len(p["content"]) for p in g["passages"]],
                "questions": [q["number"] for q in g["questions"]],
                "options_counts": [len(q["options"]) for q in g["questions"]],
            }
            for g in data["part7"]
        ]
        print("Wrote", out, "stats:", json.dumps(stats))


if __name__ == "__main__":
    main()
