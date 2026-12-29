from __future__ import annotations

import argparse
import base64
import concurrent.futures
import http.client
import io
import json
import os
import re
import sys
import threading
import time
from pathlib import Path
from typing import Any

from PIL import Image

from toeic.prepare_ets2027 import ets2027_audio_relpath, scan_mp3_frames
from toeic.trim_audio import parse_id3v2_end

DEFAULT_PROJECT = "gen-lang-client-0210805207"
DEFAULT_LOCATION = "global"
DEFAULT_OUT_ROOT = Path("extracted/ets-2027")
PROBE_MODELS = ["gemini-3.1-pro-preview", "gemini-3-pro-preview", "gemini-2.5-pro"]
VALID_4 = ("A", "B", "C", "D")
VALID_3 = ("A", "B", "C")

_usage_lock = threading.Lock()
_print_lock = threading.Lock()
_run_usage = {"prompt": 0, "candidates": 0, "thoughts": 0, "calls": 0}


class AuthError(RuntimeError):
    """Raised immediately on HTTP 401/403 so we stop cleanly and preserve disk caches."""


def log(msg: str) -> None:
    with _print_lock:
        print(msg, flush=True)


def load_dotenv(env_path: Path = Path(".env")) -> None:
    if not env_path.is_file():
        return
    raw_lines = env_path.read_text(encoding="utf-8").splitlines()
    i = 0
    while i < len(raw_lines):
        line = raw_lines[i].strip()
        i += 1
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip()
        # Handle tokens accidentally wrapped across multiple lines without '='.
        if k == "GOOGLE_ACCESS_TOKEN":
            parts = [v.strip('"').strip("'")]
            while i < len(raw_lines):
                nxt = raw_lines[i].strip()
                if not nxt or nxt.startswith("#") or "=" in nxt:
                    break
                parts.append(nxt.strip('"').strip("'"))
                i += 1
            v = "".join(parts)
        elif len(v) >= 2 and v[0] == v[-1] and v[0] in ("'", '"'):
            v = v[1:-1]
        if k and k not in os.environ:
            os.environ[k] = v


def get_vertex_config() -> tuple[str, str, str]:
    load_dotenv()
    token = (os.environ.get("GOOGLE_ACCESS_TOKEN") or "").strip()
    if not token:
        raise AuthError(
            "Missing GOOGLE_ACCESS_TOKEN in .env or environment. "
            "Run `gcloud auth print-access-token` in Cloud Shell and add it to .env."
        )
    project = (os.environ.get("GOOGLE_CLOUD_PROJECT") or DEFAULT_PROJECT).strip()
    location = (os.environ.get("GOOGLE_CLOUD_LOCATION") or DEFAULT_LOCATION).strip()
    return token, project, location


def thinking_config_for(model: str, level: str) -> dict[str, Any]:
    lvl = level.upper()
    if model.startswith("gemini-3"):
        return {"thinkingLevel": lvl}
    budget_map = {"LOW": 1024, "MEDIUM": 4096, "HIGH": 8192}
    return {"thinkingBudget": budget_map.get(lvl, 4096)}


def _record_usage(out_root: Path, model: str, tag: str, usage: dict[str, Any]) -> None:
    prompt_t = int(usage.get("promptTokenCount", 0) or 0)
    cand_t = int(usage.get("candidatesTokenCount", 0) or 0)
    thought_t = int(usage.get("thoughtsTokenCount", 0) or 0)
    entry = {
        "ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "model": model,
        "tag": tag,
        "prompt": prompt_t,
        "candidates": cand_t,
        "thoughts": thought_t,
        "total": int(usage.get("totalTokenCount", prompt_t + cand_t + thought_t) or 0),
    }
    log_path = out_root / "token_usage.jsonl"
    with _usage_lock:
        _run_usage["prompt"] += prompt_t
        _run_usage["candidates"] += cand_t
        _run_usage["thoughts"] += thought_t
        _run_usage["calls"] += 1
        log_path.parent.mkdir(parents=True, exist_ok=True)
        with log_path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry) + "\n")


def _clean_json_text(text: str) -> str:
    s = text.strip()
    if s.startswith("```"):
        s = re.sub(r"^```(?:json)?\s*", "", s, flags=re.IGNORECASE)
        s = re.sub(r"\s*```$", "", s)
    return s.strip()


def encode_jpeg_b64(path: Path, max_height: int = 1600, quality: int = 86) -> str:
    """Downscale high-res outlier page scans in-memory for Vision API."""
    with Image.open(path) as im:
        rgb = im.convert("RGB")
        if rgb.height > max_height:
            new_w = max(1, int(round(rgb.width * (max_height / rgb.height))))
            rgb = rgb.resize((new_w, max_height), Image.Resampling.LANCZOS)
        buf = io.BytesIO()
        rgb.save(buf, format="JPEG", quality=quality, optimize=True)
        return base64.b64encode(buf.getvalue()).decode("ascii")


def img_part(path: Path, max_height: int = 1600, quality: int = 86) -> dict[str, Any]:
    return {
        "inline_data": {
            "mime_type": "image/jpeg",
            "data": encode_jpeg_b64(path, max_height=max_height, quality=quality),
        }
    }


def audio_part(path: Path) -> dict[str, Any]:
    return {
        "inline_data": {
            "mime_type": "audio/mpeg",
            "data": base64.b64encode(path.read_bytes()).decode("ascii"),
        }
    }


def call_vertex_json(
    *,
    model: str,
    parts: list[dict[str, Any]],
    thinking_level: str = "LOW",
    max_output_tokens: int = 16384,
    temperature: float = 0.0,
    tag: str = "call",
    out_root: Path = DEFAULT_OUT_ROOT,
    timeout: int = 240,
    max_attempts: int = 6,
) -> Any:
    token, project, location = get_vertex_config()
    host = "aiplatform.googleapis.com" if location == "global" else f"{location}-aiplatform.googleapis.com"
    api_path = (
        f"/v1/projects/{project}/locations/{location}"
        f"/publishers/google/models/{model}:generateContent"
    )
    payload_bytes = json.dumps(
        {
            "contents": [{"role": "user", "parts": parts}],
            "generationConfig": {
                "temperature": temperature,
                "responseMimeType": "application/json",
                "maxOutputTokens": max_output_tokens,
                "thinkingConfig": thinking_config_for(model, thinking_level),
            },
        }
    ).encode("utf-8")
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {token}",
    }

    last_err: Exception | None = None
    for attempt in range(1, max_attempts + 1):
        conn = http.client.HTTPSConnection(host, timeout=timeout)
        try:
            conn.request("POST", api_path, body=payload_bytes, headers=headers)
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8", errors="replace")
            status = resp.status
        except Exception as exc:
            last_err = exc
            if attempt == max_attempts:
                break
            wait_s = min(45.0, 2.5 * attempt * attempt)
            log(f"  [retry {attempt}/{max_attempts}] {tag}: network error {exc} (wait {wait_s:.0f}s)")
            time.sleep(wait_s)
            continue
        finally:
            conn.close()

        if status in (401, 403):
            raise AuthError(
                f"Vertex AI auth error (HTTP {status}) on {tag}: {raw[:300]}\n"
                "Refresh GOOGLE_ACCESS_TOKEN in .env via `gcloud auth print-access-token`."
            )

        if status == 429 or status >= 500:
            last_err = RuntimeError(f"HTTP {status}: {raw[:300]}")
            if attempt == max_attempts:
                break
            wait_s = min(60.0, 3.0 * attempt * attempt)
            log(f"  [retry {attempt}/{max_attempts}] {tag}: HTTP {status} (wait {wait_s:.0f}s)")
            time.sleep(wait_s)
            continue

        if status != 200:
            raise RuntimeError(f"Vertex AI error (HTTP {status}) on {tag}: {raw[:500]}")

        try:
            data = json.loads(raw)
        except json.JSONDecodeError as exc:
            last_err = exc
            if attempt == max_attempts:
                break
            time.sleep(2.0 * attempt)
            continue

        if data.get("usageMetadata"):
            _record_usage(out_root, model, tag, data["usageMetadata"])

        cands = data.get("candidates") or []
        if not cands:
            last_err = RuntimeError(f"No candidates returned for {tag}: {raw[:300]}")
            if attempt == max_attempts:
                break
            time.sleep(2.0 * attempt)
            continue

        cand = cands[0]
        finish = cand.get("finishReason", "")
        content_parts = (cand.get("content") or {}).get("parts") or []
        text = "".join(p.get("text", "") for p in content_parts if not p.get("thought"))
        if not text.strip():
            last_err = RuntimeError(f"Empty response text for {tag} (finishReason={finish})")
            if attempt == max_attempts:
                break
            time.sleep(2.0 * attempt)
            continue

        cleaned = _clean_json_text(text)
        try:
            return json.loads(cleaned)
        except json.JSONDecodeError as exc:
            last_err = RuntimeError(f"Invalid JSON for {tag} (finishReason={finish}): {exc}")
            log(f"  [retry {attempt}/{max_attempts}] {tag}: bad JSON ({exc}; finish={finish})")
            if attempt == max_attempts:
                break
            time.sleep(2.5 * attempt)

    raise RuntimeError(f"Exhausted {max_attempts} attempts for {tag}: {last_err}")


def probe_best_model(out_root: Path = DEFAULT_OUT_ROOT) -> str:
    token, project, location = get_vertex_config()
    host = "aiplatform.googleapis.com" if location == "global" else f"{location}-aiplatform.googleapis.com"
    for candidate in PROBE_MODELS:
        api_path = (
            f"/v1/projects/{project}/locations/{location}"
            f"/publishers/google/models/{candidate}:generateContent"
        )
        body = json.dumps(
            {
                "contents": [{"role": "user", "parts": [{"text": 'Return JSON {"ok": true}'}]}],
                "generationConfig": {
                    "temperature": 0.0,
                    "responseMimeType": "application/json",
                    "maxOutputTokens": 64,
                    "thinkingConfig": thinking_config_for(candidate, "LOW"),
                },
            }
        ).encode("utf-8")
        conn = http.client.HTTPSConnection(host, timeout=30)
        try:
            conn.request(
                "POST",
                api_path,
                body=body,
                headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}"},
            )
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8", errors="replace")
            status = resp.status
        finally:
            conn.close()

        if status in (401, 403):
            raise AuthError(f"Vertex AI auth failed (HTTP {status}): {raw[:300]}")
        if status == 200:
            data = json.loads(raw)
            if data.get("usageMetadata"):
                _record_usage(out_root, candidate, "probe", data["usageMetadata"])
            log(f"Probe OK: {candidate} (project={project}, location={location})")
            return candidate
        log(f"Probe skip: {candidate} (HTTP {status}: {raw[:160]})")

    raise RuntimeError(
        f"No Pro model accessible among {PROBE_MODELS} on project={project}, location={location}."
    )


def _as_list(obj: Any, key: str) -> list[Any]:
    if isinstance(obj, list):
        return obj
    if isinstance(obj, dict):
        val = obj.get(key)
        if isinstance(val, list):
            return val
    return []


def _read_json(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def _write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def _run_pool(items: list[Any], concurrency: int, fn) -> list[Any]:
    if not items:
        return []
    results = [None] * len(items)
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, min(concurrency, len(items)))) as pool:
        futs = {pool.submit(fn, item): idx for idx, item in enumerate(items)}
        for fut in concurrent.futures.as_completed(futs):
            idx = futs[fut]
            results[idx] = fut.result()
    return results


def _normalize_group_id_2(q_start: int, q_end: int) -> str:
    return f"q{q_start:02d}-{q_end:02d}"


def _clean_script_text(text: str) -> str:
    return re.sub(r"\r\n?", "\n", str(text or "")).strip()


# ---------------------------------------------------------------------------
# Stage 1: Page Mapping (LC + RC)
# ---------------------------------------------------------------------------
def stage_page_map(test_id: int, model: str, out_root: Path, force: bool) -> None:
    test_dir = out_root / f"test-{test_id:02d}"
    pages_dir = test_dir / "pages"
    parts_dir = test_dir / "parts"
    lc_map_path = parts_dir / "lc_page_map.json"
    rc_map_path = parts_dir / "rc_page_map.json"

    lc_files = sorted(pages_dir.glob("lc_*.jpg"))
    rc_files = sorted(pages_dir.glob("rc_*.jpg"))
    if not lc_files or not rc_files:
        raise FileNotFoundError(f"Missing extracted pages in {pages_dir}. Run prepare_ets2027 first.")

    if force or not lc_map_path.is_file():
        log(f"[T{test_id:02d}] Mapping {len(lc_files)} LC pages...")
        parts: list[dict[str, Any]] = [
            {
                "text": (
                    f"These are the {len(lc_files)} Listening booklet pages of ETS TOEIC Test {test_id:02d} "
                    "in order. Each image below is preceded by its filename label.\n"
                    "Identify for EVERY page:\n"
                    "- page: exact filename (e.g. 'lc_01.jpg')\n"
                    "- part: 0 (cover/directions only), 1, 2, 3, or 4\n"
                    "- photo_questions: list of Part 1 question numbers (1..6) whose photograph is on this page\n"
                    "- graphic_groups: list of objects {\"group_id\": \"q62-64\", \"q_start\": 62, \"q_end\": 64} "
                    "for any Part 3/4 boxed table/chart/schedule/map/coupon/sign graphic printed on this page\n"
                    "- q_numbers: list of printed Part 3/4 question numbers visible on this page (empty for Part 1/2/cover)\n"
                    "Return strict JSON: {\"pages\": [ ... ]}"
                )
            }
        ]
        for f in lc_files:
            parts.append({"text": f"--- {f.name} ---"})
            parts.append(img_part(f, max_height=700, quality=80))
        res = call_vertex_json(
            model=model,
            parts=parts,
            thinking_level="LOW",
            tag=f"t{test_id:02d}_lc_page_map",
            out_root=out_root,
        )
        _write_json(lc_map_path, {"pages": res} if isinstance(res, list) else res)

    if force or not rc_map_path.is_file():
        log(f"[T{test_id:02d}] Mapping {len(rc_files)} RC pages...")
        half1 = rc_files[:15]
        half2 = rc_files[15:]

        def _map_rc_slice(files: list[Path], label: str) -> dict[str, Any]:
            parts_rc: list[dict[str, Any]] = [
                {
                    "text": (
                        f"These are Reading booklet pages ({files[0].name}..{files[-1].name}) of ETS TOEIC Test {test_id:02d}.\n"
                        "Each image is preceded by its filename label.\n"
                        "Identify EVERY page's part and EVERY Part 7 passage-set group visible on these pages.\n"
                        "Return strict JSON:\n"
                        "{\n"
                        "  \"pages\": [\n"
                        "    {\"page\": \"rc_01.jpg\", \"part\": 5, \"notes\": \"cover/directions or Q range\"}\n"
                        "  ],\n"
                        "  \"part7_groups\": [\n"
                        "    {\"q_start\": 147, \"q_end\": 148, \"passage_count\": 1, \"pages\": [\"rc_10.jpg\"]}\n"
                        "  ]\n"
                        "}\n"
                        "Rules: part is 0 (cover/blank), 5 (Q101-130), 6 (Q131-146), or 7 (Q147-200). "
                        "If a Part 7 group spans 2 pages, list both pages. Include exact q_start..q_end printed in 'Questions XXX-YYY'."
                    )
                }
            ]
            for f in files:
                parts_rc.append({"text": f"--- {f.name} ---"})
                parts_rc.append(img_part(f, max_height=650, quality=78))
            return call_vertex_json(
                model=model,
                parts=parts_rc,
                thinking_level="LOW",
                tag=f"t{test_id:02d}_rc_map_{label}",
                out_root=out_root,
            )

        r1, r2 = _run_pool([(half1, "a"), (half2, "b")], 2, lambda x: _map_rc_slice(x[0], x[1]))
        pages_merged = _as_list(r1, "pages") + _as_list(r2, "pages")
        groups_by_range: dict[tuple[int, int], dict[str, Any]] = {}
        for g in _as_list(r1, "part7_groups") + _as_list(r2, "part7_groups"):
            key = (int(g["q_start"]), int(g["q_end"]))
            if key not in groups_by_range:
                groups_by_range[key] = {
                    "group_id": f"q{key[0]}-{key[1]}",
                    "q_start": key[0],
                    "q_end": key[1],
                    "passage_count": int(g.get("passage_count", 1)),
                    "pages": sorted(set(g.get("pages", []))),
                }
            else:
                groups_by_range[key]["pages"] = sorted(
                    set(groups_by_range[key]["pages"]) | set(g.get("pages", []))
                )
                groups_by_range[key]["passage_count"] = max(
                    groups_by_range[key]["passage_count"], int(g.get("passage_count", 1))
                )
        part7_groups = [groups_by_range[k] for k in sorted(groups_by_range)]
        part5_pages = sorted({p["page"] for p in pages_merged if int(p.get("part", 0)) == 5})
        part6_pages = sorted({p["page"] for p in pages_merged if int(p.get("part", 0)) == 6})
        _write_json(
            rc_map_path,
            {
                "pages": pages_merged,
                "part5_pages": part5_pages,
                "part6_pages": part6_pages,
                "part7_groups": part7_groups,
            },
        )

    # Summary check
    rc_m = _read_json(rc_map_path)
    p7_cov = set()
    for g in rc_m["part7_groups"]:
        p7_cov.update(range(g["q_start"], g["q_end"] + 1))
    missing_p7 = sorted(set(range(147, 201)) - p7_cov)
    if missing_p7:
        log(f"  [WARN T{test_id:02d}] rc_page_map Part 7 gaps: {missing_p7}")
    else:
        log(
            f"[T{test_id:02d}] page_map OK: P5={len(rc_m['part5_pages'])}pp, "
            f"P6={len(rc_m['part6_pages'])}pp, P7={len(rc_m['part7_groups'])} groups"
        )


# ---------------------------------------------------------------------------
# Stage 2: Image Cropping (box_2d + Pillow on full-res original)
# ---------------------------------------------------------------------------
def _validate_box(box: Any, kind: str) -> str | None:
    if not isinstance(box, list) or len(box) != 4:
        return "box_2d must have 4 numbers"
    try:
        ymin, xmin, ymax, xmax = [float(x) for x in box]
    except (TypeError, ValueError):
        return "box_2d contains non-number"
    if ymin < 0 or xmin < 0 or ymax > 1000 or xmax > 1000:
        return f"out of 0..1000 bounds: {box}"
    if ymax <= ymin or xmax <= xmin:
        return f"inverted box: {box}"
    w, h = xmax - xmin, ymax - ymin
    if kind == "photo" and (w < 200 or h < 120):
        return f"photo box too small ({w:.0f}x{h:.0f})"
    if kind == "graphic" and (w < 120 or h < 70):
        return f"graphic box too small ({w:.0f}x{h:.0f})"
    return None


def _crop_and_save(src: Path, dst: Path, box: list[float], is_graphic: bool) -> tuple[int, int]:
    with Image.open(src) as im:
        rgb = im.convert("RGB")
        W, H = rgb.size
        ymin, xmin, ymax, xmax = box
        pad_x = int(round(W * 0.005))
        pad_y = int(round(H * 0.005))
        x1 = max(0, int(round(xmin / 1000.0 * W)) - pad_x)
        y1 = max(0, int(round(ymin / 1000.0 * H)) - pad_y)
        x2 = min(W, int(round(xmax / 1000.0 * W)) + pad_x)
        y2 = min(H, int(round(ymax / 1000.0 * H)) + pad_y)
        crop = rgb.crop((x1, y1, x2, y2))

        if is_graphic:
            gray = crop.convert("L")
            mask = gray.point(lambda p: 255 if p < 244 else 0)
            bbox = mask.getbbox()
            if bbox:
                bx1, by1, bx2, by2 = bbox
                if (bx2 - bx1) >= 80 and (by2 - by1) >= 50:
                    crop = crop.crop(bbox)
            margin = 8
            framed = Image.new("RGB", (crop.width + margin * 2, crop.height + margin * 2), (255, 255, 255))
            framed.paste(crop, (margin, margin))
            crop = framed

        dst.parent.mkdir(parents=True, exist_ok=True)
        crop.save(dst, format="JPEG", quality=90, optimize=True)
        return crop.size


def stage_crop_images(test_id: int, model: str, out_root: Path, concurrency: int, force: bool) -> None:
    test_dir = out_root / f"test-{test_id:02d}"
    pages_dir = test_dir / "pages"
    parts_dir = test_dir / "parts"
    images_dir = test_dir / "images"
    manifest_path = images_dir / "manifest.json"
    boxes_path = parts_dir / "crop_boxes.json"

    if not force and manifest_path.is_file() and boxes_path.is_file():
        m = _read_json(manifest_path)
        if len(m) >= 11 and all((images_dir / k).is_file() for k in m):
            log(f"[T{test_id:02d}] crop_images cached ({len(m)} images)")
            return

    lc_map = _read_json(parts_dir / "lc_page_map.json")
    page_jobs = []
    for pinfo in lc_map.get("pages", []):
        photos = [int(x) for x in pinfo.get("photo_questions", []) if 1 <= int(x) <= 6]
        graphics = pinfo.get("graphic_groups", []) or []
        if photos or graphics:
            page_jobs.append((pinfo["page"], photos, graphics))

    if not page_jobs:
        raise RuntimeError(f"[T{test_id:02d}] No photo or graphic pages found in lc_page_map.json")

    def _locate_on_page(job: tuple[str, list[int], list[dict[str, Any]]]) -> dict[str, Any]:
        page_name, photos, graphics = job
        src = pages_dir / page_name
        targets_desc = []
        if photos:
            targets_desc.append(f"Part 1 photographs for question number(s): {photos}")
        if graphics:
            glist = [f"{g['q_start']}-{g['q_end']}" for g in graphics]
            targets_desc.append(f"Part 3/4 boxed graphic/table/chart/schedule/map for group(s): {glist}")

        feedback = ""
        for attempt in range(1, 3):
            prompt = (
                f"Locate the exact bounding boxes on this TOEIC Listening page ({page_name}).\n"
                f"Expected items: {'; '.join(targets_desc)}.\n"
                "Return tight normalized box_2d: [ymin, xmin, ymax, xmax] (integers 0..1000).\n"
                "CRITICAL RULES:\n"
                "- For Part 1 photos: enclose ONLY the photograph itself. Do NOT include the question number ('1.', '2.', etc.) or white margins outside the photo.\n"
                "- For Part 3/4 graphics: enclose the ENTIRE graphic (including its title above or inside, border, legend, footnotes, and all table rows/labels). Do NOT include the 'Questions XX-YY refer to...' text, question prompts, or (A)-(D) options.\n"
                f"{feedback}"
                "Return strict JSON:\n"
                "{\n"
                "  \"items\": [\n"
                "    {\"kind\": \"photo\", \"q\": 1, \"box_2d\": [ymin, xmin, ymax, xmax]},\n"
                "    {\"kind\": \"graphic\", \"q_start\": 62, \"q_end\": 64, \"part\": 3, \"box_2d\": [ymin, xmin, ymax, xmax]}\n"
                "  ]\n"
                "}"
            )
            res = call_vertex_json(
                model=model,
                parts=[img_part(src, max_height=1600, quality=88), {"text": prompt}],
                thinking_level="LOW",
                tag=f"t{test_id:02d}_box_{page_name}_a{attempt}",
                out_root=out_root,
            )
            items = _as_list(res, "items")
            bad = []
            for it in items:
                err = _validate_box(it.get("box_2d"), it.get("kind", "graphic"))
                if err:
                    bad.append(f"{it}: {err}")
            if not bad and items:
                return {"page": page_name, "items": items}
            feedback = f"\nPREVIOUS ATTEMPT HAD ERRORS: {'; '.join(bad)}. Re-measure tightly.\n"
        return {"page": page_name, "items": items}

    results = _run_pool(page_jobs, concurrency, _locate_on_page)
    boxes_all: dict[str, Any] = {}
    manifest: dict[str, Any] = {}
    images_dir.mkdir(parents=True, exist_ok=True)
    for old in images_dir.glob("*.jpg"):
        old.unlink()

    for r in results:
        page_name = r["page"]
        src = pages_dir / page_name
        boxes_all[page_name] = r["items"]
        for it in r["items"]:
            kind = it.get("kind")
            box = [float(x) for x in it["box_2d"]]
            if kind == "photo":
                qnum = int(it["q"])
                fname = f"part1_q{qnum:02d}.jpg"
                w, h = _crop_and_save(src, images_dir / fname, box, is_graphic=False)
                manifest[fname] = {
                    "type": "part1",
                    "question": qnum,
                    "source_page": page_name,
                    "box_2d": box,
                    "width": w,
                    "height": h,
                }
            else:
                qs = int(it["q_start"])
                qe = int(it["q_end"])
                part_num = int(it.get("part") or (3 if qe <= 70 else 4))
                fname = f"part{part_num}_q{qs:02d}-{qe:02d}.jpg"
                w, h = _crop_and_save(src, images_dir / fname, box, is_graphic=True)
                manifest[fname] = {
                    "type": f"part{part_num}",
                    "group_id": _normalize_group_id_2(qs, qe),
                    "source_page": page_name,
                    "box_2d": box,
                    "width": w,
                    "height": h,
                }

    _write_json(boxes_path, boxes_all)
    _write_json(manifest_path, manifest)

    p1_ok = all((images_dir / f"part1_q{i:02d}.jpg").is_file() for i in range(1, 7))
    g_count = sum(1 for k in manifest if k.startswith(("part3_", "part4_")))
    log(f"[T{test_id:02d}] crop_images: {len(manifest)} total (p1_ok={p1_ok}, graphics={g_count})")
    if not p1_ok or len(manifest) < 11:
        log(f"  [WARN T{test_id:02d}] Expected 11 images (6 Part 1 + 5 graphics), got {len(manifest)}")


# ---------------------------------------------------------------------------
# Stage 3: Listening Printed Questions (Q32-100) — BEFORE Transcription
# ---------------------------------------------------------------------------
def _chunk_list(seq: list[Any], size: int) -> list[list[Any]]:
    return [seq[i : i + size] for i in range(0, len(seq), size)]


def stage_lc_questions(test_id: int, model: str, out_root: Path, concurrency: int, force: bool) -> None:
    test_dir = out_root / f"test-{test_id:02d}"
    pages_dir = test_dir / "pages"
    parts_dir = test_dir / "parts"
    out_path = parts_dir / "lc_questions_p1.json"

    if not force and out_path.is_file():
        d = _read_json(out_path)
        if len(d.get("part3", [])) == 13 and len(d.get("part4", [])) == 10:
            log(f"[T{test_id:02d}] lc_questions cached (13 P3 + 10 P4)")
            return

    lc_map = _read_json(parts_dir / "lc_page_map.json")
    manifest = _read_json(test_dir / "images/manifest.json")
    p3_pages = sorted({p["page"] for p in lc_map["pages"] if int(p.get("part", 0)) == 3})
    p4_pages = sorted({p["page"] for p in lc_map["pages"] if int(p.get("part", 0)) == 4})

    def _extract_lc_chunk(part_num: int, page_names: list[str], idx: int) -> dict[str, Any]:
        q_min, q_max = (32, 70) if part_num == 3 else (71, 100)
        parts: list[dict[str, Any]] = [
            {
                "text": (
                    f"Extract EVERY complete printed Part {part_num} question group (range Q{q_min}-Q{q_max}) "
                    "visible on these scanned TOEIC Listening pages. Copy text verbatim with exact spelling of "
                    "all names, places, and companies.\n"
                    "If a group has only 1 or 2 questions visible on these pages (split across chunk boundary), "
                    "still include whatever questions are visible with their exact question number.\n"
                    "Do NOT include '(A) ' prefixes inside option text values.\n"
                    "Return strict JSON:\n"
                    "{\n"
                    "  \"groups\": [\n"
                    "    {\n"
                    "      \"group_id\": \"q32-34\",\n"
                    "      \"questions\": [\n"
                    "        {\n"
                    "          \"number\": 32,\n"
                    "          \"question\": \"...\",\n"
                    "          \"options\": {\"A\": \"...\", \"B\": \"...\", \"C\": \"...\", \"D\": \"...\"}\n"
                    "        }\n"
                    "      ]\n"
                    "    }\n"
                    "  ]\n"
                    "}"
                )
            }
        ]
        for pn in page_names:
            parts.append({"text": f"--- {pn} ---"})
            parts.append(img_part(pages_dir / pn, max_height=1600, quality=88))
        return call_vertex_json(
            model=model,
            parts=parts,
            thinking_level="LOW",
            tag=f"t{test_id:02d}_lc_p{part_num}_q_c{idx}",
            out_root=out_root,
        )

    jobs = [(3, ch, i) for i, ch in enumerate(_chunk_list(p3_pages, 3), 1)] + [
        (4, ch, i) for i, ch in enumerate(_chunk_list(p4_pages, 3), 1)
    ]
    res_list = _run_pool(jobs, concurrency, lambda j: _extract_lc_chunk(j[0], j[1], j[2]))

    qs_by_num: dict[int, dict[str, Any]] = {}
    for res in res_list:
        for g in _as_list(res, "groups"):
            for q in g.get("questions", []):
                try:
                    n = int(q["number"])
                except (KeyError, TypeError, ValueError):
                    continue
                if 32 <= n <= 100 and n not in qs_by_num:
                    opts = q.get("options") or {}
                    qs_by_num[n] = {
                        "number": n,
                        "question": str(q.get("question", "")).strip(),
                        "options": {k: str(opts.get(k, "")).strip() for k in VALID_4},
                    }

    missing_q = sorted(set(range(32, 101)) - set(qs_by_num))
    if missing_q:
        raise RuntimeError(f"[T{test_id:02d}] Missing LC printed questions: {missing_q}")

    def _build_groups(start_q: int, end_q: int, part_num: int) -> list[dict[str, Any]]:
        groups = []
        for s in range(start_q, end_q + 1, 3):
            gid = _normalize_group_id_2(s, s + 2)
            expected_img = f"part{part_num}_{gid}.jpg"
            img_ref = f"images/{expected_img}" if expected_img in manifest else None
            groups.append(
                {
                    "group_id": gid,
                    "image": img_ref,
                    "questions": [qs_by_num[s], qs_by_num[s + 1], qs_by_num[s + 2]],
                }
            )
        return groups

    result = {
        "part3": _build_groups(32, 70, 3),
        "part4": _build_groups(71, 100, 4),
    }
    _write_json(out_path, result)
    log(f"[T{test_id:02d}] lc_questions OK: 13 P3 groups + 10 P4 groups (Q32-100 complete)")


# ---------------------------------------------------------------------------
# Stage 4: Audio Transcription (6 overlapping chunks -> 54 verbatim scripts)
# ---------------------------------------------------------------------------
def _build_spelling_ref(lc_q_data: dict[str, Any]) -> str:
    lines = []
    for part_name in ("part3", "part4"):
        for g in lc_q_data[part_name]:
            q_str = " | ".join(f"{q['number']}. {q['question']}" for q in g["questions"])
            lines.append(f"{g['group_id']}: {q_str}")
    return "\n".join(lines)


def _split_mp3_half(chunk_path: Path, overlap_sec: float = 20.0) -> tuple[Path, Path]:
    """Split an MP3 chunk into two overlapping frame-aligned halves."""
    data = chunk_path.read_bytes()
    frames, sr = scan_mp3_frames(data, 0)
    if len(frames) < 200:
        raise RuntimeError(f"Chunk too short to split: {chunk_path}")
    fps = sr / 1152.0
    mid = len(frames) // 2
    ov = int(round(overlap_sec * fps))
    end_a = min(len(frames), mid + ov)
    start_b = max(0, mid - ov)
    p_a = chunk_path.with_name(f"{chunk_path.stem}_a.mp3")
    p_b = chunk_path.with_name(f"{chunk_path.stem}_b.mp3")
    p_a.write_bytes(data[frames[0][0] : frames[end_a - 1][0] + frames[end_a - 1][1]])
    p_b.write_bytes(data[frames[start_b][0] : frames[-1][0] + frames[-1][1]])
    return p_a, p_b


def _merge_item_lists(list_a: list[dict[str, Any]], list_b: list[dict[str, Any]]) -> list[dict[str, Any]]:
    merged: dict[str, dict[str, Any]] = {}
    for it in list_a + list_b:
        k = _normalize_script_key(str(it.get("key", "")))
        if not k:
            continue
        prev = merged.get(k)
        is_c = bool(it.get("is_complete", True))
        sc = _clean_script_text(it.get("script", ""))
        if prev is None:
            merged[k] = {**it, "key": k, "is_complete": is_c, "script": sc}
        else:
            prev_c = bool(prev.get("is_complete", True))
            prev_sc = _clean_script_text(prev.get("script", ""))
            if (is_c and not prev_c) or (is_c == prev_c and len(sc) > len(prev_sc)):
                merged[k] = {**it, "key": k, "is_complete": is_c, "script": sc}
    return list(merged.values())


def _transcribe_single_chunk(
    test_id: int,
    chunk_path: Path,
    chunk_info: dict[str, Any],
    spelling_ref: str,
    model: str,
    out_root: Path,
    cache_path: Path,
    force: bool,
) -> dict[str, Any]:
    if not force and cache_path.is_file():
        cached = _read_json(cache_path)
        return {"items": cached} if isinstance(cached, list) else cached

    def _build_prompt(label: str) -> str:
        return (
            f"Transcribe every TOEIC Listening item heard in this audio clip from ETS TOEIC Test {test_id:02d} "
            f"({label}).\n\n"
            "Use exact TOEIC formatting:\n"
            "- Part 1 items (keys 'q1'..'q6'):\n"
            "  \"(A) ...\\n(B) ...\\n(C) ...\\n(D) ...\"\n"
            "- Part 2 items (keys 'q7'..'q31'):\n"
            "  \"<Question or Statement>\\n(A) ...\\n(B) ...\\n(C) ...\"\n"
            "- Part 3 conversations (keys 'q32-34', 'q35-37', ..., 'q68-70'):\n"
            "  Spoken dialogue ONLY (omit narrator 'Questions X through Y refer to...' and spoken questions). "
            "Label every turn with 'Woman:', 'Man:', or for 3-speaker conversations 'Woman 1:', 'Man 1:', 'Man 2:' / 'Woman 2:'.\n"
            "- Part 4 talks (keys 'q71-73', 'q74-76', ..., 'q98-100'):\n"
            "  Spoken monologue ONLY (omit narrator intro and spoken questions). Prefix with 'Woman:' or 'Man:'.\n\n"
            "If an item is cut off at the very start or end of this audio clip, set \"is_complete\": false "
            "(otherwise \"is_complete\": true). Skip general Part directions boilerplate.\n\n"
            "SPELLING REFERENCE (printed Part 3 & 4 questions — match proper nouns/names/places accurately):\n"
            f"{spelling_ref}\n\n"
            "Return strict JSON:\n"
            "{\n"
            "  \"items\": [\n"
            "    {\"key\": \"q1\", \"part\": 1, \"is_complete\": true, \"script\": \"(A) ...\\n(B) ...\\n(C) ...\\n(D) ...\"}\n"
            "  ]\n"
            "}"
        )

    full_label = f"absolute time range {chunk_info['start_sec']:.0f}s to {chunk_info['end_sec']:.0f}s"
    try:
        res = call_vertex_json(
            model=model,
            parts=[audio_part(chunk_path), {"text": _build_prompt(full_label)}],
            thinking_level="LOW",
            max_output_tokens=16384,
            tag=f"t{test_id:02d}_audio_{chunk_path.stem}",
            out_root=out_root,
            timeout=150,
            max_attempts=2,
        )
        if isinstance(res, list):
            res = {"items": res}
        elif not isinstance(res, dict):
            res = {"items": []}
    except AuthError:
        raise
    except Exception as exc:
        log(f"  [T{test_id:02d}] {chunk_path.name} failed ({exc}); splitting into two ~4m halves...")
        p_a, p_b = _split_mp3_half(chunk_path)
        mid_sec = (chunk_info["start_sec"] + chunk_info["end_sec"]) / 2.0
        half_jobs = [
            (p_a, f"{chunk_info['start_sec']:.0f}s to {mid_sec + 20:.0f}s", "a"),
            (p_b, f"{mid_sec - 20:.0f}s to {chunk_info['end_sec']:.0f}s", "b"),
        ]
        half_items = []
        for hp, hlbl, htag in half_jobs:
            hr = call_vertex_json(
                model=model,
                parts=[audio_part(hp), {"text": _build_prompt(hlbl)}],
                thinking_level="LOW",
                max_output_tokens=16384,
                tag=f"t{test_id:02d}_audio_{chunk_path.stem}_{htag}",
                out_root=out_root,
                timeout=150,
                max_attempts=4,
            )
            half_items.append(_as_list(hr, "items"))
        res = {"items": _merge_item_lists(half_items[0], half_items[1])}

    _write_json(cache_path, res)
    log(
        f"  [T{test_id:02d}] transcribed {chunk_path.name}: "
        f"{len(res.get('items', []))} item(s)"
    )
    return res


def _expected_script_keys() -> list[str]:
    return (
        [f"q{i}" for i in range(1, 32)]
        + [f"q{s:02d}-{s + 2:02d}" for s in range(32, 70, 3)]
        + [f"q{s:02d}-{s + 2:02d}" for s in range(71, 100, 3)]
    )


def _normalize_script_key(raw_key: str) -> str:
    k = raw_key.strip().lower()
    m = re.fullmatch(r"q?(\d+)", k)
    if m:
        return f"q{int(m.group(1))}"
    m2 = re.fullmatch(r"q?(\d+)\s*[-–]\s*(\d+)", k)
    if m2:
        return f"q{int(m2.group(1)):02d}-{int(m2.group(2)):02d}"
    return k


def _repair_missing_script(
    test_id: int,
    missing_key: str,
    model: str,
    out_root: Path,
) -> dict[str, Any] | None:
    """Slice a targeted 120s window around the estimated position of missing_key and transcribe it."""
    test_dir = out_root / f"test-{test_id:02d}"
    parts_dir = test_dir / "parts"
    chunks_meta = _read_json(test_dir / "audio_chunks/chunks_meta.json")
    total_dur = float(chunks_meta["total_duration_sec"])
    all_keys = _expected_script_keys()
    idx = all_keys.index(missing_key)
    # Approximate TOEIC timing: P1 ~0.10, P2 ~0.35, P3 ~0.68, P4 ~1.00
    frac = (idx + 0.5) / len(all_keys)
    # Map fraction roughly onto 45-46 min TOEIC pacing
    est_sec = max(60.0, min(total_dur - 60.0, total_dur * frac))
    win_start = max(0.0, est_sec - 90.0)
    win_end = min(total_dur, est_sec + 90.0)

    mp3_path = Path(ets2027_audio_relpath(test_id))
    data = mp3_path.read_bytes()
    id3_end = parse_id3v2_end(data)
    frames, sr = scan_mp3_frames(data, id3_end)
    fps = sr / 1152.0
    sf = max(0, int(win_start * fps))
    ef = min(len(frames), int(win_end * fps))
    b_start = frames[sf][0]
    b_end = frames[ef - 1][0] + frames[ef - 1][1]

    slice_path = test_dir / "audio_chunks" / f"repair_{missing_key}.mp3"
    slice_path.write_bytes(data[b_start:b_end])

    lc_q = _read_json(parts_dir / "lc_questions_p1.json")
    ref = _build_spelling_ref(lc_q)
    prompt = (
        f"Find and transcribe ONLY TOEIC Listening item '{missing_key}' from this audio clip "
        f"(Test {test_id:02d}, {win_start:.0f}s..{win_end:.0f}s).\n"
        "Use exact format: Part 1 '(A)..(D)', Part 2 '<Q>\\n(A)..(C)', Part 3 'Woman:/Man:', Part 4 'Woman:/Man:'.\n"
        f"Reference:\n{ref}\n"
        "Return JSON: {\"found\": true, \"key\": \"" + missing_key + "\", \"is_complete\": true, \"script\": \"...\"}"
    )
    res = call_vertex_json(
        model=model,
        parts=[audio_part(slice_path), {"text": prompt}],
        thinking_level="LOW",
        tag=f"t{test_id:02d}_repair_{missing_key}",
        out_root=out_root,
    )
    if res.get("found") and _clean_script_text(res.get("script", "")):
        return {
            "key": missing_key,
            "is_complete": bool(res.get("is_complete", True)),
            "script": _clean_script_text(res["script"]),
        }
    return None


def stage_transcribe(test_id: int, model: str, out_root: Path, concurrency: int, force: bool) -> None:
    test_dir = out_root / f"test-{test_id:02d}"
    parts_dir = test_dir / "parts"
    scripts_path = parts_dir / "scripts.json"
    expected = _expected_script_keys()

    if not force and scripts_path.is_file():
        existing = _read_json(scripts_path)
        if all(existing.get(k) for k in expected):
            log(f"[T{test_id:02d}] transcribe cached (54/54 scripts)")
            return

    chunks_meta = _read_json(test_dir / "audio_chunks/chunks_meta.json")
    lc_q = _read_json(parts_dir / "lc_questions_p1.json")
    spelling_ref = _build_spelling_ref(lc_q)

    chunk_jobs = [
        (
            test_dir / "audio_chunks" / c["filename"],
            c,
            parts_dir / f"audio_chunk_{c['chunk']:02d}.json",
        )
        for c in chunks_meta["chunks"]
    ]
    chunk_results = _run_pool(
        chunk_jobs,
        min(concurrency, 4),
        lambda j: _transcribe_single_chunk(test_id, j[0], j[1], spelling_ref, model, out_root, j[2], force),
    )

    merged: dict[str, tuple[bool, str]] = {}
    for res in chunk_results:
        for it in _as_list(res, "items"):
            k = _normalize_script_key(str(it.get("key", "")))
            if k not in expected:
                continue
            sc = _clean_script_text(it.get("script", ""))
            if not sc:
                continue
            is_comp = bool(it.get("is_complete", True))
            prev = merged.get(k)
            if prev is None:
                merged[k] = (is_comp, sc)
            else:
                prev_comp, prev_sc = prev
                if (is_comp and not prev_comp) or (is_comp == prev_comp and len(sc) > len(prev_sc)):
                    merged[k] = (is_comp, sc)

    # Auto-repair missing or incomplete scripts
    incomplete = [k for k in expected if k not in merged or not merged[k][0]]
    for k in incomplete:
        log(f"  [T{test_id:02d}] repairing missing/incomplete script '{k}'...")
        rep = _repair_missing_script(test_id, k, model, out_root)
        if rep:
            merged[k] = (rep["is_complete"], rep["script"])

    final_scripts = {k: merged[k][1] for k in expected if k in merged}
    still_missing = [k for k in expected if k not in final_scripts]
    _write_json(scripts_path, final_scripts)
    log(f"[T{test_id:02d}] transcribe: {len(final_scripts)}/54 scripts (missing={still_missing})")
    if still_missing:
        raise RuntimeError(f"[T{test_id:02d}] Still missing scripts after repair: {still_missing}")


# ---------------------------------------------------------------------------
# Stage 5: Reading Pass 1 (Part 5, Part 6, Part 7 chunks)
# ---------------------------------------------------------------------------
def _group_p7_chunks(part7_groups: list[dict[str, Any]], max_pages: int = 5) -> list[dict[str, Any]]:
    chunks: list[dict[str, Any]] = []
    cur_groups: list[dict[str, Any]] = []
    cur_pages: set[str] = set()
    for g in part7_groups:
        gp = set(g["pages"])
        if cur_groups and len(cur_pages | gp) > max_pages:
            chunks.append({"groups": cur_groups, "pages": sorted(cur_pages)})
            cur_groups = []
            cur_pages = set()
        cur_groups.append(g)
        cur_pages |= gp
    if cur_groups:
        chunks.append({"groups": cur_groups, "pages": sorted(cur_pages)})
    return chunks


def stage_rc_pass1(test_id: int, model: str, out_root: Path, concurrency: int, force: bool) -> None:
    test_dir = out_root / f"test-{test_id:02d}"
    pages_dir = test_dir / "pages"
    parts_dir = test_dir / "parts"
    rc_map = _read_json(parts_dir / "rc_page_map.json")

    jobs = []

    p5_out = parts_dir / "rc_p5_p1.json"
    if force or not p5_out.is_file():
        jobs.append(("p5", rc_map["part5_pages"], None, p5_out))

    p6_out = parts_dir / "rc_p6_p1.json"
    if force or not p6_out.is_file():
        jobs.append(("p6", rc_map["part6_pages"], None, p6_out))

    p7_chunks = _group_p7_chunks(rc_map["part7_groups"], max_pages=5)
    for idx, ch in enumerate(p7_chunks, 1):
        p7_out = parts_dir / f"rc_p7_chunk_{idx:02d}_p1.json"
        if force or not p7_out.is_file():
            jobs.append((f"p7_{idx:02d}", ch["pages"], ch["groups"], p7_out))

    if not jobs:
        log(f"[T{test_id:02d}] rc_pass1 cached")
        return

    def _run_rc_p1(job):
        kind, page_names, groups, out_path = job
        parts: list[dict[str, Any]] = []
        if kind == "p5":
            prompt = (
                f"Extract ALL 30 Part 5 questions (Q101-Q130) from these ETS TOEIC Test {test_id:02d} Reading pages.\n"
                "Represent each sentence blank as exactly '_______' (7 underscores).\n"
                "Do NOT include '(A) ' prefixes in option values. Also solve each question accurately.\n"
                "Return strict JSON:\n"
                "{\n"
                "  \"part5\": [\n"
                "    {\"number\": 101, \"question\": \"... _______ ...\", \"options\": {\"A\": \"...\", \"B\": \"...\", \"C\": \"...\", \"D\": \"...\"}, \"answer\": \"A\"}\n"
                "  ]\n"
                "}"
            )
        elif kind == "p6":
            prompt = (
                f"Extract ALL 4 Part 6 passages and 16 questions (Q131-Q146) from these ETS TOEIC Test {test_id:02d} Reading pages.\n"
                "CRITICAL: Keep inline blank markers EXACTLY as [131], [132], ..., [146] inside each passage.\n"
                "Format tables/emails/memos cleanly in Markdown.\n"
                "Return strict JSON:\n"
                "{\n"
                "  \"part6\": [\n"
                "    {\n"
                "      \"group_id\": \"q131-134\",\n"
                "      \"directions\": \"Questions 131-134 refer to the following ...\",\n"
                "      \"passage\": \"... [131] ... [132] ... [133] ... [134] ...\",\n"
                "      \"questions\": [\n"
                "        {\"number\": 131, \"question\": \"[131]\", \"options\": {\"A\": \"...\", \"B\": \"...\", \"C\": \"...\", \"D\": \"...\"}, \"answer\": \"A\"}\n"
                "      ]\n"
                "    }\n"
                "  ]\n"
                "}"
            )
        else:
            glist = ", ".join(f"{g['group_id']} ({g['passage_count']}p)" for g in groups)
            prompt = (
                f"Extract ONLY these Part 7 passage groups from ETS TOEIC Test {test_id:02d} Reading pages: {glist}.\n"
                "CRITICAL RULES:\n"
                "- Copy EVERY word, date, number, price, name, email header, chat timestamp, and table row VERBATIM.\n"
                "- Format tables as standard GitHub Markdown tables (| Col | Col | / | --- | --- |).\n"
                "- Preserve sentence-insertion markers [1], [2], [3], [4] EXACTLY inside the passage text.\n"
                "- For double/triple passages, include EVERY passage as a separate object in 'passages'.\n"
                "- Omit '(A) ' prefixes in option values. Also solve each question accurately.\n"
                "Return strict JSON:\n"
                "{\n"
                "  \"part7\": [\n"
                "    {\n"
                "      \"group_id\": \"q147-148\",\n"
                "      \"directions\": \"Questions 147-148 refer to the following notice.\",\n"
                "      \"passages\": [\n"
                "        {\"type\": \"notice\", \"title\": \"\", \"content\": \"...\"}\n"
                "      ],\n"
                "      \"questions\": [\n"
                "        {\"number\": 147, \"question\": \"...\", \"options\": {\"A\": \"...\", \"B\": \"...\", \"C\": \"...\", \"D\": \"...\"}, \"answer\": \"A\"}\n"
                "      ]\n"
                "    }\n"
                "  ]\n"
                "}"
            )

        parts.append({"text": prompt})
        for pn in page_names:
            parts.append({"text": f"--- {pn} ---"})
            parts.append(img_part(pages_dir / pn, max_height=1600, quality=88))

        res = call_vertex_json(
            model=model,
            parts=parts,
            thinking_level="MEDIUM",
            max_output_tokens=16384,
            tag=f"t{test_id:02d}_rc_{kind}_p1",
            out_root=out_root,
            timeout=300,
        )
        wrap_key = "part5" if kind == "p5" else "part6" if kind == "p6" else "part7"
        if isinstance(res, list):
            if len(res) == 1 and isinstance(res[0], dict) and wrap_key in res[0]:
                res = res[0]
            else:
                res = {wrap_key: res}
        _write_json(out_path, res)
        log(f"  [T{test_id:02d}] rc_pass1 {kind} done -> {out_path.name}")

    _run_pool(jobs, concurrency, _run_rc_p1)
    log(f"[T{test_id:02d}] rc_pass1 complete ({len(jobs)} new chunk(s))")


# ---------------------------------------------------------------------------
# Stage 6a: Listening Pass 2 (Multimodal Dual Solve + Proofread + Explanations)
# ---------------------------------------------------------------------------
def _tiebreak_question(
    *,
    model: str,
    context_parts: list[dict[str, Any]],
    question_desc: str,
    ans_a: str,
    ans_b: str,
    valid: tuple[str, ...],
    tag: str,
    out_root: Path,
) -> dict[str, str]:
    prompt = (
        f"Two independent reviewers disagreed on this TOEIC question:\n"
        f"{question_desc}\n"
        f"Reviewer A picked: ({ans_a}). Reviewer B picked: ({ans_b}).\n"
        f"Carefully re-examine the provided image/script/passage and determine the SINGLE BEST official TOEIC answer "
        f"from {list(valid)}. Provide a concise 1-2 sentence explanation.\n"
        "Return strict JSON: {\"answer\": \"A\", \"explanation\": \"...\"}"
    )
    res = call_vertex_json(
        model=model,
        parts=list(context_parts) + [{"text": prompt}],
        thinking_level="HIGH",
        max_output_tokens=4096,
        tag=tag,
        out_root=out_root,
    )
    ans = str(res.get("answer", ans_a)).strip().upper()
    if ans not in valid:
        ans = ans_a if ans_a in valid else valid[0]
    return {"answer": ans, "explanation": str(res.get("explanation", "")).strip()}


def stage_lc_pass2(test_id: int, model: str, out_root: Path, concurrency: int, force: bool) -> None:
    test_dir = out_root / f"test-{test_id:02d}"
    pages_dir = test_dir / "pages"
    parts_dir = test_dir / "parts"
    images_dir = test_dir / "images"

    scripts = _read_json(parts_dir / "scripts.json")
    lc_q = _read_json(parts_dir / "lc_questions_p1.json")
    lc_map = _read_json(parts_dir / "lc_page_map.json")

    # 1. Part 1 (Multimodal: cropped photos + verbatim scripts)
    p1_out = parts_dir / "lc_p1_solved.json"
    if force or not p1_out.is_file():
        log(f"[T{test_id:02d}] Solving Part 1 (multimodal dual-pass)...")
        base_parts: list[dict[str, Any]] = []
        for i in range(1, 7):
            base_parts.append({"text": f"=== Question {i} ===\nScript:\n{scripts[f'q{i}']}"})
            base_parts.append(img_part(images_dir / f"part1_q{i:02d}.jpg", max_height=1000, quality=90))

        def _solve_p1(pass_label: str) -> dict[int, dict[str, str]]:
            prompt = (
                "For each of TOEIC Part 1 Questions 1-6 above, carefully examine the PHOTOGRAPH together with "
                "the four spoken statements (A)-(D). Choose the single statement that accurately describes the photo "
                "and write a concise 1-2 sentence explanation referencing visible details in the photo.\n"
                "Return strict JSON:\n"
                "{\"items\": [{\"number\": 1, \"answer\": \"A\", \"explanation\": \"...\"}]}"
            )
            res = call_vertex_json(
                model=model,
                parts=base_parts + [{"text": prompt}],
                thinking_level="MEDIUM",
                tag=f"t{test_id:02d}_p1_solve_{pass_label}",
                out_root=out_root,
            )
            return {int(x["number"]): x for x in _as_list(res, "items")}

        ra, rb = _run_pool(["a", "b"], 2, _solve_p1)
        part1_items = []
        disagreements = 0
        for i in range(1, 7):
            item_a = ra.get(i) or rb.get(i)
            item_b = rb.get(i) or ra.get(i)
            if not item_a or not item_b:
                raise RuntimeError(f"[T{test_id:02d}] Part 1 missing Q{i} in both passes")
            aa = str(item_a.get("answer", "")).strip().upper()
            ab = str(item_b.get("answer", "")).strip().upper()
            expl = str(item_a.get("explanation", "")).strip()
            ans = aa
            if aa != ab:
                disagreements += 1
                tb = _tiebreak_question(
                    model=model,
                    context_parts=[
                        {"text": f"Question {i} Script:\n{scripts[f'q{i}']}"},
                        img_part(images_dir / f"part1_q{i:02d}.jpg", max_height=1000, quality=90),
                    ],
                    question_desc=f"Part 1 Q{i}",
                    ans_a=aa,
                    ans_b=ab,
                    valid=VALID_4,
                    tag=f"t{test_id:02d}_p1_tb_{i}",
                    out_root=out_root,
                )
                ans, expl = tb["answer"], tb["explanation"]
            part1_items.append(
                {
                    "number": i,
                    "image": f"images/part1_q{i:02d}.jpg",
                    "options": {"A": "(A)", "B": "(B)", "C": "(C)", "D": "(D)"},
                    "answer": ans,
                    "script": scripts[f"q{i}"],
                    "explanation": expl,
                }
            )
        _write_json(p1_out, {"part1": part1_items, "disagreements": disagreements})
        log(f"  [T{test_id:02d}] Part 1 solved (disagreements resolved: {disagreements})")

    # 2. Part 2 (Dual independent solve)
    p2_out = parts_dir / "lc_p2_solved.json"
    if force or not p2_out.is_file():
        log(f"[T{test_id:02d}] Solving Part 2 (dual-pass)...")
        p2_text = "\n\n".join(f"Q{i}:\n{scripts[f'q{i}']}" for i in range(7, 32))

        def _solve_p2(pass_label: str) -> dict[int, dict[str, str]]:
            prompt = (
                f"Solve TOEIC Part 2 Questions 7-31 for Test {test_id:02d}. For each question/statement, pick the "
                "best response from (A), (B), or (C) and write a concise 1-2 sentence explanation.\n\n"
                f"{p2_text}\n\n"
                "Return strict JSON:\n"
                "{\"items\": [{\"number\": 7, \"answer\": \"B\", \"explanation\": \"...\"}]}"
            )
            res = call_vertex_json(
                model=model,
                parts=[{"text": prompt}],
                thinking_level="MEDIUM",
                tag=f"t{test_id:02d}_p2_solve_{pass_label}",
                out_root=out_root,
            )
            return {int(x["number"]): x for x in _as_list(res, "items")}

        ra, rb = _run_pool(["a", "b"], 2, _solve_p2)
        part2_items = []
        disagreements = 0
        for i in range(7, 32):
            item_a = ra.get(i) or rb.get(i)
            item_b = rb.get(i) or ra.get(i)
            if not item_a or not item_b:
                raise RuntimeError(f"[T{test_id:02d}] Part 2 missing Q{i} in both passes")
            aa = str(item_a.get("answer", "")).strip().upper()
            ab = str(item_b.get("answer", "")).strip().upper()
            expl = str(item_a.get("explanation", "")).strip()
            ans = aa
            if aa != ab:
                disagreements += 1
                tb = _tiebreak_question(
                    model=model,
                    context_parts=[{"text": f"Q{i}:\n{scripts[f'q{i}']}"}],
                    question_desc=f"Part 2 Q{i}",
                    ans_a=aa,
                    ans_b=ab,
                    valid=VALID_3,
                    tag=f"t{test_id:02d}_p2_tb_{i}",
                    out_root=out_root,
                )
                ans, expl = tb["answer"], tb["explanation"]
            part2_items.append(
                {
                    "number": i,
                    "options": {"A": "(A)", "B": "(B)", "C": "(C)"},
                    "answer": ans,
                    "script": scripts[f"q{i}"],
                    "explanation": expl,
                }
            )
        _write_json(p2_out, {"part2": part2_items, "disagreements": disagreements})
        log(f"  [T{test_id:02d}] Part 2 solved (disagreements resolved: {disagreements})")

    # 3. Part 3 & Part 4 (Proofread printed questions + multimodal dual solve w/ graphics)
    for part_num in (3, 4):
        out_path = parts_dir / f"lc_p{part_num}_p2.json"
        if not force and out_path.is_file():
            continue

        groups = lc_q[f"part{part_num}"]
        # Proofread Pass: send LC pages + extracted questions JSON to patch any OCR typos
        pr_pages = sorted({p["page"] for p in lc_map["pages"] if int(p.get("part", 0)) == part_num})
        pr_cache = parts_dir / f"lc_p{part_num}_proofread.json"
        if force or not pr_cache.is_file():
            log(f"[T{test_id:02d}] Proofreading Part {part_num} printed questions...")
            pr_parts: list[dict[str, Any]] = [
                {
                    "text": (
                        f"Proofread these extracted Part {part_num} printed questions against the original scanned pages. "
                        "Fix ANY OCR typo, missing word, wrong punctuation, or misread name/number. "
                        "Preserve exact group_id, image, and question numbers.\n"
                        f"EXTRACTED JSON:\n{json.dumps(groups, ensure_ascii=False)}\n\n"
                        "Return strict JSON: {\"groups\": [ ... same schema ... ]}"
                    )
                }
            ]
            for pn in pr_pages:
                pr_parts.append({"text": f"--- {pn} ---"})
                pr_parts.append(img_part(pages_dir / pn, max_height=1500, quality=84))
            pr_res = call_vertex_json(
                model=model,
                parts=pr_parts,
                thinking_level="LOW",
                max_output_tokens=16384,
                tag=f"t{test_id:02d}_p{part_num}_proofread",
                out_root=out_root,
                timeout=300,
            )
            _write_json(pr_cache, pr_res)
        else:
            pr_res = _read_json(pr_cache)

        proof_groups = _as_list(pr_res, "groups") or groups
        # Sort each group's questions and sort groups by first question number
        # so out-of-order columns never misalign scripts or cropped graphics.
        orig_by_first_q: dict[int, dict[str, Any]] = {}
        for og in groups:
            oq_nums = [int(q["number"]) for q in og.get("questions", []) if "number" in q]
            if oq_nums:
                orig_by_first_q[min(oq_nums)] = og

        normalized_proof_groups: list[dict[str, Any]] = []
        for g in proof_groups:
            qs = g.get("questions") or []
            if qs:
                qs.sort(key=lambda q: int(q.get("number", 999)))
                g["questions"] = qs
            q_nums = [int(q["number"]) for q in qs if "number" in q]
            first_q = min(q_nums) if q_nums else 999
            normalized_proof_groups.append((first_q, g))

        normalized_proof_groups.sort(key=lambda pair: pair[0])
        proof_groups = []
        for first_q, g in normalized_proof_groups:
            orig = orig_by_first_q.get(first_q)
            if orig is None:
                continue
            g["group_id"] = orig["group_id"]
            g["image"] = orig["image"]
            g["script"] = scripts[orig["group_id"]]
            proof_groups.append(g)
        if len(proof_groups) != len(groups):
            log(
                f"  [WARN T{test_id:02d}] Part {part_num} proofread returned {len(proof_groups)}/{len(groups)} "
                "aligned groups; filling missing from Pass 1."
            )
            have_gids = {g["group_id"] for g in proof_groups}
            for og in groups:
                if og["group_id"] not in have_gids:
                    og_copy = json.loads(json.dumps(og))
                    og_copy["script"] = scripts[og["group_id"]]
                    proof_groups.append(og_copy)
            proof_groups.sort(key=lambda g: int(g["questions"][0]["number"]))

        # Batch solve: 3-4 groups per call; graphic groups solved individually with inline image!
        text_groups = [g for g in proof_groups if not g.get("image")]
        graphic_groups = [g for g in proof_groups if g.get("image")]
        batches = _chunk_list(text_groups, 4) + [[g] for g in graphic_groups]

        def _solve_batch(batch: list[dict[str, Any]], b_idx: int) -> tuple[dict[int, dict[str, str]], int]:
            ctx_parts: list[dict[str, Any]] = []
            for g in batch:
                ctx_parts.append(
                    {
                        "text": (
                            f"=== {g['group_id']} ===\n"
                            f"Script:\n{g['script']}\n\n"
                            f"Questions:\n{json.dumps(g['questions'], ensure_ascii=False)}"
                        )
                    }
                )
                if g.get("image"):
                    img_file = test_dir / g["image"]
                    ctx_parts.append({"text": f"Graphic for {g['group_id']}:"})
                    ctx_parts.append(img_part(img_file, max_height=1200, quality=90))

            def _run_pass(label: str) -> dict[int, dict[str, str]]:
                prompt = (
                    f"Solve all TOEIC Part {part_num} questions above using the verbatim script(s) "
                    "and any attached graphic image(s). Write a concise 1-2 sentence explanation for each question "
                    "quoting key evidence.\n"
                    "Return strict JSON:\n"
                    "{\"items\": [{\"number\": 32, \"answer\": \"A\", \"explanation\": \"...\"}]}"
                )
                r = call_vertex_json(
                    model=model,
                    parts=ctx_parts + [{"text": prompt}],
                    thinking_level="MEDIUM",
                    tag=f"t{test_id:02d}_p{part_num}_b{b_idx}_{label}",
                    out_root=out_root,
                )
                return {int(x["number"]): x for x in _as_list(r, "items")}

            ra, rb = _run_pool(["a", "b"], 2, _run_pass)
            solved: dict[int, dict[str, str]] = {}
            dis = 0
            for g in batch:
                for q in g["questions"]:
                    qn = int(q["number"])
                    item_a = ra.get(qn) or rb.get(qn)
                    item_b = rb.get(qn) or ra.get(qn)
                    if not item_a or not item_b:
                        raise RuntimeError(f"[T{test_id:02d}] Part {part_num} missing Q{qn} in both passes")
                    aa = str(item_a.get("answer", "")).strip().upper()
                    ab = str(item_b.get("answer", "")).strip().upper()
                    expl = str(item_a.get("explanation", "")).strip()
                    ans = aa
                    if aa != ab:
                        dis += 1
                        tb = _tiebreak_question(
                            model=model,
                            context_parts=ctx_parts,
                            question_desc=f"Part {part_num} {g['group_id']} Q{qn}: {q['question']} {q['options']}",
                            ans_a=aa,
                            ans_b=ab,
                            valid=VALID_4,
                            tag=f"t{test_id:02d}_p{part_num}_tb_{qn}",
                            out_root=out_root,
                        )
                        ans, expl = tb["answer"], tb["explanation"]
                    solved[qn] = {"answer": ans, "explanation": expl}
            return solved, dis

        batch_results = _run_pool(
            list(enumerate(batches, 1)),
            min(concurrency, 4),
            lambda item: _solve_batch(item[1], item[0]),
        )
        all_solved: dict[int, dict[str, str]] = {}
        total_dis = 0
        for s_map, dis in batch_results:
            all_solved.update(s_map)
            total_dis += dis

        for g in proof_groups:
            for q in g["questions"]:
                qn = int(q["number"])
                q["answer"] = all_solved[qn]["answer"]
                q["explanation"] = all_solved[qn]["explanation"]

        _write_json(out_path, {f"part{part_num}": proof_groups, "disagreements": total_dis})
        log(f"  [T{test_id:02d}] Part {part_num} complete (disagreements resolved: {total_dis})")


# ---------------------------------------------------------------------------
# Stage 6b: Reading Pass 2 (Vision QA + Independent Re-solve + Explanations)
# ---------------------------------------------------------------------------
def stage_rc_pass2(test_id: int, model: str, out_root: Path, concurrency: int, force: bool) -> None:
    test_dir = out_root / f"test-{test_id:02d}"
    pages_dir = test_dir / "pages"
    parts_dir = test_dir / "parts"
    rc_map = _read_json(parts_dir / "rc_page_map.json")

    jobs = []
    p5_p1, p5_p2 = parts_dir / "rc_p5_p1.json", parts_dir / "rc_p5_p2.json"
    if force or not p5_p2.is_file():
        jobs.append(("p5", rc_map["part5_pages"], p5_p1, p5_p2))

    p6_p1, p6_p2 = parts_dir / "rc_p6_p1.json", parts_dir / "rc_p6_p2.json"
    if force or not p6_p2.is_file():
        jobs.append(("p6", rc_map["part6_pages"], p6_p1, p6_p2))

    p7_chunks = _group_p7_chunks(rc_map["part7_groups"], max_pages=5)
    for idx, ch in enumerate(p7_chunks, 1):
        c_p1 = parts_dir / f"rc_p7_chunk_{idx:02d}_p1.json"
        c_p2 = parts_dir / f"rc_p7_chunk_{idx:02d}_p2.json"
        if force or not c_p2.is_file():
            jobs.append((f"p7_{idx:02d}", ch["pages"], c_p1, c_p2))

    if not jobs:
        log(f"[T{test_id:02d}] rc_pass2 cached")
        return

    def _strip_answers(obj: Any) -> tuple[Any, dict[int, str]]:
        """Remove Pass 1 answers before sending to Pass 2 so Pass 2 solves independently."""
        p1_ans: dict[int, str] = {}
        cloned = json.loads(json.dumps(obj))

        def _walk(node: Any) -> None:
            if isinstance(node, dict):
                if "number" in node and "options" in node:
                    qn = int(node["number"])
                    ans_val = str(node.pop("answer", "")).strip().upper()
                    p1_ans[qn] = ans_val
                for v in node.values():
                    _walk(v)
            elif isinstance(node, list):
                for x in node:
                    _walk(x)

        _walk(cloned)
        return cloned, p1_ans

    def _run_rc_p2(job):
        kind, page_names, p1_path, p2_path = job
        p1_raw = _read_json(p1_path)
        stripped, p1_answers = _strip_answers(p1_raw)

        official_key_path = parts_dir / "reading_answers.json"
        official_keys: dict[int, str] = (
            {int(k): str(v).strip().upper() for k, v in _read_json(official_key_path).items()}
            if official_key_path.is_file()
            else {}
        )

        img_parts: list[dict[str, Any]] = []
        for pn in page_names:
            img_parts.append({"text": f"--- {pn} ---"})
            img_parts.append(img_part(pages_dir / pn, max_height=1600, quality=88))

        official_note = (
            "\nOFFICIAL READING ANSWER KEY (for reference — verify explanations match these exact answers):\n"
            + json.dumps({str(k): official_keys[k] for k in sorted(p1_answers) if k in official_keys})
            if official_keys
            else ""
        )

        prompt = (
            f"You are the independent Pass 2 QA reviewer for ETS TOEIC Test {test_id:02d} Reading ({kind}).\n"
            "1. Proofread the Pass 1 JSON word-for-word against the original scanned pages.\n"
            "   - Fix ANY OCR typo, missing word, dropped table row, or formatting glitch.\n"
            "   - Part 5: ensure every blank is exactly '_______'.\n"
            "   - Part 6: ensure inline markers [131]..[146] are ALL present in their passages.\n"
            "   - Part 7: ensure ALL tables are clean Markdown tables and sentence-insertion markers [1], [2], [3], [4] are ALL present.\n"
            "2. "
            + (
                "Set every question's 'answer' to the OFFICIAL READING ANSWER KEY below and write a concise 1-2 sentence 'explanation' quoting passage evidence."
                if official_keys
                else "Independently solve EVERY question from scratch (answers were stripped) and add a concise 1-2 sentence 'explanation' quoting passage evidence."
            )
            + "\nPreserve exact JSON top-level structure.\n"
            + official_note
            + f"\n\nPASS 1 JSON (answers stripped):\n{json.dumps(stripped, ensure_ascii=False)}"
        )
        res = call_vertex_json(
            model=model,
            parts=img_parts + [{"text": prompt}],
            thinking_level="MEDIUM",
            max_output_tokens=16384,
            tag=f"t{test_id:02d}_rc_{kind}_p2",
            out_root=out_root,
            timeout=300,
        )

        # Anchor to official Reading key when present; otherwise tie-break Pass 1 vs Pass 2.
        disagreements = 0

        def _reconcile_questions(node: Any) -> None:
            nonlocal disagreements
            if isinstance(node, dict):
                if "number" in node and "options" in node:
                    qn = int(node["number"])
                    if qn in official_keys:
                        node["answer"] = official_keys[qn]
                        return
                    a2 = str(node.get("answer", "")).strip().upper()
                    a1 = p1_answers.get(qn, "")
                    if a1 in VALID_4 and a2 in VALID_4 and a1 != a2:
                        disagreements += 1
                        tb = _tiebreak_question(
                            model=model,
                            context_parts=img_parts,
                            question_desc=(
                                f"Reading Q{qn}: {node.get('question', '')}\n"
                                f"Options: {json.dumps(node.get('options', {}), ensure_ascii=False)}"
                            ),
                            ans_a=a1,
                            ans_b=a2,
                            valid=VALID_4,
                            tag=f"t{test_id:02d}_rc_{kind}_tb_{qn}",
                            out_root=out_root,
                        )
                        node["answer"] = tb["answer"]
                        node["explanation"] = tb["explanation"]
                else:
                    for v in node.values():
                        _reconcile_questions(v)
            elif isinstance(node, list):
                for x in node:
                    _reconcile_questions(x)

        _reconcile_questions(res)
        wrap_key = "part5" if kind == "p5" else "part6" if kind == "p6" else "part7"
        if isinstance(res, list):
            if len(res) == 1 and isinstance(res[0], dict) and wrap_key in res[0]:
                res = res[0]
            else:
                res = {wrap_key: res}
        if kind == "p6" and isinstance(res, dict):
            p1_p6 = _as_list(p1_raw, "part6")
            p1_by_gid = {str(g.get("group_id", "")): g for g in p1_p6}
            for idx, g in enumerate(_as_list(res, "part6")):
                qs = g.get("questions") or []
                qnums = [int(q["number"]) for q in qs if "number" in q]
                if not qnums:
                    continue
                psg = str(g.get("passage", ""))
                missing_m = [qn for qn in qnums if f"[{qn}]" not in psg]
                if missing_m:
                    blank_runs = list(re.finditer(r"(?:\[\s*\d{3}\s*\]|-{3,}|_{3,})", psg))
                    if len(blank_runs) == len(qnums):
                        out_parts = []
                        cur = 0
                        for m, qn in zip(blank_runs, qnums):
                            out_parts.append(psg[cur : m.start()])
                            out_parts.append(f"[{qn}]")
                            cur = m.end()
                        out_parts.append(psg[cur:])
                        g["passage"] = "".join(out_parts)
                    else:
                        fallback_g = p1_by_gid.get(str(g.get("group_id", ""))) or (p1_p6[idx] if idx < len(p1_p6) else None)
                        if fallback_g:
                            fb_psg = str(fallback_g.get("passage", ""))
                            if all(f"[{qn}]" in fb_psg for qn in qnums):
                                g["passage"] = fb_psg
        if isinstance(res, dict):
            res["_disagreements_resolved"] = disagreements
            res["_used_official_reading_key"] = bool(official_keys)
        _write_json(p2_path, res)
        log(
            f"  [T{test_id:02d}] rc_pass2 {kind} done "
            f"(official_key={bool(official_keys)}, disagreements resolved: {disagreements})"
        )

    _run_pool(jobs, concurrency, _run_rc_p2)
    log(f"[T{test_id:02d}] rc_pass2 complete ({len(jobs)} chunk(s))")


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------
def run_test(
    test_id: int,
    stage: str,
    model: str,
    out_root: Path,
    concurrency: int,
    force: bool,
) -> None:
    log(f"\n=== ETS 2027 Test {test_id:02d} (model={model}, stage={stage}) ===")
    if stage in ("all", "page_map"):
        stage_page_map(test_id, model, out_root, force)
    if stage in ("all", "crop_images"):
        stage_crop_images(test_id, model, out_root, concurrency, force)
    if stage in ("all", "lc_questions"):
        stage_lc_questions(test_id, model, out_root, concurrency, force)
    if stage in ("all", "transcribe"):
        stage_transcribe(test_id, model, out_root, concurrency, force)
    if stage in ("all", "rc_pass1"):
        stage_rc_pass1(test_id, model, out_root, concurrency, force)
    if stage in ("all", "lc_pass2"):
        stage_lc_pass2(test_id, model, out_root, concurrency, force)
    if stage in ("all", "rc_pass2"):
        stage_rc_pass2(test_id, model, out_root, concurrency, force)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Vertex AI Gemini Pro 2-pass extraction pipeline for ETS TOEIC 2027."
    )
    parser.add_argument("--probe", action="store_true", help="Probe available Pro models and exit")
    parser.add_argument("--test", type=int, help="Single test number (1..10)")
    parser.add_argument("--tests", help="Comma-separated test numbers (e.g. 2,3,4)")
    parser.add_argument("--all", action="store_true", help="Run all 10 tests")
    parser.add_argument(
        "--stage",
        choices=["all", "page_map", "crop_images", "lc_questions", "transcribe", "rc_pass1", "lc_pass2", "rc_pass2"],
        default="all",
    )
    parser.add_argument("--model", help="Explicit Vertex model ID (auto-probed if omitted)")
    parser.add_argument("--concurrency", type=int, default=6)
    parser.add_argument("--force", action="store_true", help="Ignore disk caches")
    parser.add_argument("--root", type=Path, default=DEFAULT_OUT_ROOT)
    args = parser.parse_args()

    try:
        if args.probe:
            model = probe_best_model(args.root)
            print(f"SELECTED_MODEL={model}")
            return

        targets: list[int] = []
        if args.all:
            targets = list(range(1, 11))
        elif args.tests:
            targets = [int(x.strip()) for x in args.tests.split(",") if x.strip()]
        elif args.test:
            targets = [args.test]
        else:
            parser.error("Provide --probe, --test N, --tests A,B, or --all")

        model = args.model or probe_best_model(args.root)
        for t in targets:
            run_test(t, args.stage, model, args.root, args.concurrency, args.force)
    except AuthError as exc:
        print(f"\nAUTH ERROR: {exc}", file=sys.stderr)
        sys.exit(2)
    finally:
        if _run_usage["calls"] > 0:
            log(
                f"\n[TOKEN SUMMARY] calls={_run_usage['calls']} "
                f"prompt={_run_usage['prompt']:,} "
                f"output={_run_usage['candidates']:,} "
                f"thoughts={_run_usage['thoughts']:,}"
            )


if __name__ == "__main__":
    main()
