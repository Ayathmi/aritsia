"""Extract slide text, tables, notes and EMU dimensions from presentations."""

from __future__ import annotations

import struct
from itertools import islice
from pathlib import Path
from typing import Any, Dict, List

try:
    from pptx import Presentation
    from pptx.enum.shapes import MSO_SHAPE_TYPE
except ImportError:
    Presentation = None

try:
    import olefile  # type: ignore
except ImportError:
    olefile = None  # type: ignore


def _extract_legacy_ppt_slides(file_path: str) -> List[Dict[str, Any]]:
    slides: List[Dict[str, Any]] = []
    texts_per_slide: List[List[str]] = [[]]

    if olefile is not None and olefile.isOleFile(file_path):
        with olefile.OleFileIO(file_path) as ole:
            if ole.exists("PowerPoint Document"):
                data = ole.openstream("PowerPoint Document").read()
                pos = 0
                n = len(data)
                while pos + 8 <= n:
                    rec_ver_inst, rec_type, rec_len = struct.unpack_from("<HHI", data, pos)
                    rec_ver = rec_ver_inst & 0x0F
                    pos += 8
                    if rec_len > n - pos:
                        break
                    if rec_ver == 0x0F:
                        if rec_type == 0x03EE and texts_per_slide[-1]:
                            texts_per_slide.append([])
                        continue
                    payload = data[pos : pos + rec_len]
                    pos += rec_len
                    if rec_type == 0x0FA0:
                        txt = payload.decode("utf-16le", errors="ignore").replace("\r", "\n").strip()
                        if txt:
                            texts_per_slide[-1].append(txt)
                    elif rec_type == 0x0FA8:
                        txt = payload.decode("latin-1", errors="ignore").replace("\r", "\n").strip()
                        if txt:
                            texts_per_slide[-1].append(txt)

    for s_idx, lines in enumerate([s for s in texts_per_slide if s]):
        title = lines[0].splitlines()[0][:120] if lines else f"Slide {s_idx + 1}"
        body = lines[1:] if len(lines) > 1 else []
        slides.append({"index": s_idx, "title": title, "texts": body, "tables": [], "notes": ""})

    if not slides:
        slides.append({"index": 0, "title": Path(file_path).stem, "texts": ["(No text extracted from legacy .ppt)"], "tables": [], "notes": ""})
    return slides


def _read_slide(slide: Any, idx: int) -> Dict[str, Any]:
    title = ""
    texts: List[str] = []
    tables: List[List[List[str]]] = []

    title_shape = slide.shapes.title
    title_elem = title_shape._element if title_shape is not None else None
    if title_shape is not None:
        title = (title_shape.text or "").strip()

    def collect_shapes(shapes_iter: Any) -> None:
        nonlocal title
        for shape in shapes_iter:
            if title_elem is not None and shape._element is title_elem:
                continue
            if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
                collect_shapes(shape.shapes)
            elif getattr(shape, "has_text_frame", False):
                txt = (shape.text_frame.text or "").strip()
                if txt:
                    if not title:
                        title = txt.splitlines()[0][:120]
                    else:
                        texts.append(txt)
            elif getattr(shape, "has_table", False):
                t_rows: List[List[str]] = []
                for row in islice(shape.table.rows, 30):
                    t_rows.append([(cell.text or "").strip() for cell in islice(row.cells, 14)])
                if t_rows:
                    tables.append(t_rows)

    collect_shapes(slide.shapes)

    notes = ""
    try:
        if slide.has_notes_slide and slide.notes_slide.notes_text_frame:
            notes = (slide.notes_slide.notes_text_frame.text or "").strip()
    except Exception:
        pass

    return {
        "index": idx,
        "title": title or f"Slide {idx + 1}",
        "texts": texts,
        "tables": tables,
        "notes": notes,
    }


def parse_powerpoint(file_path: str, ext: str) -> Dict[str, Any]:
    if ext == ".ppt":
        return {"slides": _extract_legacy_ppt_slides(file_path)}

    if Presentation is None:
        raise RuntimeError("python-pptx is not installed in Python runtime")

    prs = Presentation(file_path)
    slides = [_read_slide(slide, idx) for idx, slide in enumerate(prs.slides)]

    if not slides:
        slides.append({"index": 0, "title": Path(file_path).stem, "texts": [], "tables": [], "notes": ""})
    return {
        "slides": slides,
        "slideWidthEmu": int(prs.slide_width or 12192000),
        "slideHeightEmu": int(prs.slide_height or 6858000),
    }


def summarize_powerpoint(parsed: Dict[str, Any]) -> tuple[int, str]:
    parts: List[str] = []
    for sl in parsed.get("slides", []):
        parts.append(f"## Slide {sl.get('index', 0) + 1}: {sl.get('title', '')}")
        for t in sl.get("texts", []):
            parts.append(t)
        for tbl in sl.get("tables", []):
            for row in tbl:
                parts.append(" | ".join(row))
        if sl.get("notes"):
            parts.append(f"[Notes] {sl['notes']}")
    return len(parsed["slides"]), "\n".join(parts).strip()
