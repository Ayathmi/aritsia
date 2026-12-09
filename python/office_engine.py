"""
Aritsia Cross-Platform Office Engine
Pure-Python + Pillow parsing, light editing, paginated screenshot rendering,
and long-screenshot stitching for doc, docx, xls, xlsx, ppt, and pptx files.
Works identically across Windows, macOS, Linux, and Android (Chaquopy).
"""

from __future__ import annotations

import hashlib
import io
import os
import re
import shutil
import struct
import tempfile
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from PIL import Image, ImageDraw, ImageFont

try:
    import docx  # type: ignore
except ImportError:
    docx = None  # type: ignore

try:
    import openpyxl  # type: ignore
except ImportError:
    openpyxl = None  # type: ignore

try:
    from pptx import Presentation  # type: ignore
    from pptx.util import Inches, Pt  # type: ignore
except ImportError:
    Presentation = None  # type: ignore

try:
    import xlrd  # type: ignore
except ImportError:
    xlrd = None  # type: ignore

try:
    import olefile  # type: ignore
except ImportError:
    olefile = None  # type: ignore


OFFICE_EXTENSIONS = {".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx"}

_FONT_CACHE: Dict[Tuple[int, bool], ImageFont.FreeTypeFont | ImageFont.ImageFont] = {}
_RESOLVED_FONT_PATHS: Optional[Tuple[Optional[str], Optional[str]]] = None


def _safe_stem(path_str: str) -> str:
    stem = Path(path_str).stem or "document"
    cleaned = "".join(c if c.isalnum() or c in ("-", "_") else "_" for c in stem).strip("_")
    return (cleaned[:48] or "document")


def _discover_cjk_fonts() -> Tuple[Optional[str], Optional[str]]:
    """Locate a CJK-capable regular and bold font on Windows, macOS, Linux, or Android."""
    global _RESOLVED_FONT_PATHS
    if _RESOLVED_FONT_PATHS is not None:
        return _RESOLVED_FONT_PATHS

    script_dir = Path(__file__).resolve().parent
    project_fonts = script_dir.parent / "src" / "renderer" / "assets" / "fonts"

    regular_candidates = [
        # Android system CJK & Latin fonts
        "/system/fonts/NotoSansCJK-Regular.ttc",
        "/system/fonts/DroidSansFallback.ttf",
        "/system/fonts/NotoSansSC-Regular.otf",
        "/system/fonts/Roboto-Regular.ttf",
        # Windows CJK fonts
        r"C:\Windows\Fonts\msyh.ttc",
        r"C:\Windows\Fonts\msyh.ttf",
        r"C:\Windows\Fonts\simhei.ttf",
        r"C:\Windows\Fonts\Deng.ttf",
        r"C:\Windows\Fonts\segoeui.ttf",
        # macOS CJK fonts
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/STHeiti Light.ttc",
        "/System/Library/Fonts/Hiragino Sans GB.ttc",
        # Linux CJK & fallback fonts
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/google-noto-cjk/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        # Project bundled desktop fonts
        str(project_fonts / "NotoSansCJK-Regular.otf"),
    ]

    bold_candidates = [
        "/system/fonts/NotoSansCJK-Bold.ttc",
        "/system/fonts/NotoSansCJK-Regular.ttc",
        "/system/fonts/Roboto-Bold.ttf",
        r"C:\Windows\Fonts\msyhbd.ttc",
        r"C:\Windows\Fonts\msyh.ttc",
        r"C:\Windows\Fonts\simhei.ttf",
        "/System/Library/Fonts/PingFang.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
        "/usr/share/fonts/noto-cjk/NotoSansCJK-Bold.ttc",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        str(project_fonts / "NotoSansCJK-Bold.otf"),
    ]

    reg = next((p for p in regular_candidates if p and os.path.isfile(p)), None)
    bold = next((p for p in bold_candidates if p and os.path.isfile(p)), reg)
    _RESOLVED_FONT_PATHS = (reg, bold)
    return _RESOLVED_FONT_PATHS


def _get_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    key = (size, bold)
    if key in _FONT_CACHE:
        return _FONT_CACHE[key]
    reg_path, bold_path = _discover_cjk_fonts()
    path = bold_path if bold else reg_path
    font: ImageFont.FreeTypeFont | ImageFont.ImageFont
    if path:
        try:
            font = ImageFont.truetype(path, size=size)
        except Exception:
            font = ImageFont.load_default()
    else:
        font = ImageFont.load_default()
    _FONT_CACHE[key] = font
    return font


def _text_width(draw: ImageDraw.ImageDraw, text: str, font: Any) -> int:
    if not text:
        return 0
    try:
        bbox = draw.textbbox((0, 0), text, font=font)
        return max(0, int(bbox[2] - bbox[0]))
    except Exception:
        return len(text) * 10


def _wrap_text(draw: ImageDraw.ImageDraw, text: str, font: Any, max_width: int) -> List[str]:
    """CJK- and Latin-aware text wrapper."""
    lines: List[str] = []
    if not text:
        return [""]
    for raw_line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        if not raw_line:
            lines.append("")
            continue
        curr = ""
        for ch in raw_line:
            test = curr + ch
            if _text_width(draw, test, font) <= max_width or not curr:
                curr = test
            else:
                # Prefer breaking at last ASCII space for Latin words
                last_space = curr.rfind(" ")
                if last_space > len(curr) * 0.45 and ch != " ":
                    lines.append(curr[:last_space])
                    curr = curr[last_space + 1 :] + ch
                else:
                    lines.append(curr)
                    curr = ch
        if curr:
            lines.append(curr)
    return lines or [""]


def _extract_embedded_images_from_zip(file_path: str, media_prefix: str, limit: int = 8) -> List[Image.Image]:
    """Extract embedded raster images from OOXML archives (word/media/ or ppt/media/)."""
    imgs: List[Image.Image] = []
    try:
        with zipfile.ZipFile(file_path, "r") as zf:
            names = [
                n
                for n in sorted(zf.namelist())
                if n.startswith(media_prefix)
                and os.path.splitext(n)[1].lower() in (".png", ".jpg", ".jpeg", ".bmp", ".webp", ".gif")
            ]
            for name in names[:limit]:
                try:
                    data = zf.read(name)
                    im = Image.open(io.BytesIO(data)).convert("RGBA")
                    imgs.append(im)
                except Exception:
                    continue
    except Exception:
        pass
    return imgs


# =============================================================================
# Legacy OLE2 (.doc / .ppt) Pure-Python Extractors
# =============================================================================

def _extract_legacy_doc_paragraphs(file_path: str) -> List[Dict[str, Any]]:
    """Best-effort pure-Python text extractor for legacy binary Word (.doc) OLE2 files."""
    raw_chunks: List[str] = []
    if olefile is not None and olefile.isOleFile(file_path):
        with olefile.OleFileIO(file_path) as ole:
            if ole.exists("WordDocument"):
                wd = ole.openstream("WordDocument").read()
                # Extract readable UTF-16LE runs (covers CJK + Unicode .doc files)
                utf16_runs = re.findall(rb"(?:[\x20-\x7e\x0d\x0a\x09]\x00|[\x00-\xff][\x30-\x9f\xff]){6,}", wd)
                for run in utf16_runs:
                    try:
                        decoded = run.decode("utf-16le", errors="ignore").strip()
                        if len(decoded) >= 3:
                            raw_chunks.append(decoded)
                    except Exception:
                        pass
                # Also extract readable ASCII runs when file uses 8-bit encoding
                if not raw_chunks:
                    ascii_runs = re.findall(rb"[\x20-\x7e\r\n\t]{8,}", wd)
                    for run in ascii_runs:
                        decoded = run.decode("latin-1", errors="ignore").strip()
                        if len(decoded) >= 4:
                            raw_chunks.append(decoded)
    else:
        # Fallback if a .doc file is actually RTF or plain text
        raw = Path(file_path).read_bytes()
        text = raw.decode("utf-8", errors="ignore")
        if text.startswith("{\\rtf"):
            text = re.sub(r"\\[a-zA-Z]+\d* ?|[{}]", "", text)
        raw_chunks = [ln.strip() for ln in text.splitlines() if ln.strip()]

    paragraphs: List[Dict[str, Any]] = []
    seen = set()
    idx = 0
    for chunk in raw_chunks:
        for line in re.split(r"[\r\n\x0b\x0c]+", chunk):
            cleaned = re.sub(r"[\x00-\x08\x0e-\x1f]+", "", line).strip()
            if len(cleaned) < 2 or cleaned in seen:
                continue
            if cleaned.startswith(("Microsoft", "Word.Document", "Normal.dot", "Times New Roman", "Cambria", "Calibri")):
                continue
            seen.add(cleaned)
            paragraphs.append({"index": idx, "style": "Normal", "text": cleaned})
            idx += 1
            if idx >= 500:
                break
        if idx >= 500:
            break

    if not paragraphs:
        paragraphs.append({"index": 0, "style": "Normal", "text": "(Legacy .doc contains no extractable plain text)"})
    return paragraphs


def _extract_legacy_ppt_slides(file_path: str) -> List[Dict[str, Any]]:
    """Parse OLE2 PowerPoint (.ppt) TextCharsAtom (0x0FA0) & TextBytesAtom (0x0FA8) records."""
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
                        # Container record: SlideContainer = 0x03EE
                        if rec_type == 0x03EE and texts_per_slide[-1]:
                            texts_per_slide.append([])
                        continue
                    payload = data[pos : pos + rec_len]
                    pos += rec_len
                    if rec_type == 0x0FA0:  # TextCharsAtom (UTF-16LE)
                        txt = payload.decode("utf-16le", errors="ignore").replace("\r", "\n").strip()
                        if txt:
                            texts_per_slide[-1].append(txt)
                    elif rec_type == 0x0FA8:  # TextBytesAtom (Latin-1)
                        txt = payload.decode("latin-1", errors="ignore").replace("\r", "\n").strip()
                        if txt:
                            texts_per_slide[-1].append(txt)

    for s_idx, lines in enumerate([s for s in texts_per_slide if s]):
        title = lines[0].splitlines()[0][:120] if lines else f"Slide {s_idx + 1}"
        body = lines[1:] if len(lines) > 1 else []
        slides.append({"index": s_idx, "title": title, "texts": body, "notes": ""})

    if not slides:
        slides.append({"index": 0, "title": Path(file_path).stem, "texts": ["(No text extracted from legacy .ppt)"], "notes": ""})
    return slides


# =============================================================================
# Structured Document Inspectors
# =============================================================================

def _parse_word(file_path: str, ext: str) -> Dict[str, Any]:
    if ext == ".doc":
        paragraphs = _extract_legacy_doc_paragraphs(file_path)
        return {"paragraphs": paragraphs, "tables": []}

    if docx is None:
        raise RuntimeError("python-docx is not installed in Python runtime")

    doc = docx.Document(file_path)
    paragraphs: List[Dict[str, Any]] = []
    for idx, p in enumerate(doc.paragraphs):
        txt = (p.text or "").strip()
        if not txt:
            continue
        style_name = getattr(getattr(p, "style", None), "name", None) or "Normal"
        paragraphs.append({"index": len(paragraphs), "style": str(style_name), "text": txt})

    tables: List[Dict[str, Any]] = []
    for t_idx, tbl in enumerate(doc.tables):
        rows: List[List[str]] = []
        for row in tbl.rows[:100]:
            rows.append([(cell.text or "").strip().replace("\n", " ") for cell in row.cells[:20]])
        if rows:
            tables.append({"index": t_idx, "rows": rows})

    return {"paragraphs": paragraphs, "tables": tables}


def _parse_excel(file_path: str, ext: str) -> Dict[str, Any]:
    sheets: List[Dict[str, Any]] = []

    if ext == ".xls":
        if xlrd is None:
            raise RuntimeError("xlrd is not installed in Python runtime")
        wb = xlrd.open_workbook(file_path)
        for name in wb.sheet_names():
            sh = wb.sheet_by_name(name)
            max_r = min(sh.nrows, 200)
            max_c = min(sh.ncols, 30)
            rows: List[List[str]] = []
            for r in range(max_r):
                row_vals: List[str] = []
                for c in range(max_c):
                    v = sh.cell_value(r, c)
                    if isinstance(v, float) and v.is_integer():
                        row_vals.append(str(int(v)))
                    else:
                        row_vals.append("" if v is None else str(v))
                rows.append(row_vals)
            sheets.append({"name": name, "rows": rows, "maxRow": sh.nrows, "maxCol": sh.ncols})
        return {"sheets": sheets}

    if openpyxl is None:
        raise RuntimeError("openpyxl is not installed in Python runtime")

    wb = openpyxl.load_workbook(file_path, data_only=True)
    try:
        for name in wb.sheetnames:
            ws = wb[name]
            max_r = min(ws.max_row or 0, 200)
            max_c = min(ws.max_column or 0, 30)
            rows = []
            for r in range(1, max_r + 1):
                row_vals = []
                for c in range(1, max_c + 1):
                    v = ws.cell(row=r, column=c).value
                    row_vals.append("" if v is None else str(v))
                rows.append(row_vals)
            sheets.append({"name": name, "rows": rows, "maxRow": ws.max_row or 0, "maxCol": ws.max_column or 0})
    finally:
        wb.close()

    if not sheets:
        sheets.append({"name": "Sheet1", "rows": [[""]], "maxRow": 1, "maxCol": 1})
    return {"sheets": sheets}


def _parse_powerpoint(file_path: str, ext: str) -> Dict[str, Any]:
    if ext == ".ppt":
        return {"slides": _extract_legacy_ppt_slides(file_path)}

    if Presentation is None:
        raise RuntimeError("python-pptx is not installed in Python runtime")

    prs = Presentation(file_path)
    slides: List[Dict[str, Any]] = []
    for idx, slide in enumerate(prs.slides):
        title = ""
        texts: List[str] = []
        tables: List[List[List[str]]] = []

        title_shape = slide.shapes.title
        title_elem = title_shape._element if title_shape is not None else None
        if title_shape is not None:
            title = (title_shape.text or "").strip()

        for shape in slide.shapes:
            if title_elem is not None and shape._element is title_elem:
                continue
            if getattr(shape, "has_text_frame", False):
                txt = (shape.text_frame.text or "").strip()
                if txt:
                    if not title:
                        title = txt.splitlines()[0][:120]
                    else:
                        texts.append(txt)
            elif getattr(shape, "has_table", False):
                t_rows: List[List[str]] = []
                for row in shape.table.rows[:25]:
                    t_rows.append([(cell.text or "").strip() for cell in row.cells[:12]])
                if t_rows:
                    tables.append(t_rows)

        notes = ""
        try:
            if slide.has_notes_slide and slide.notes_slide.notes_text_frame:
                notes = (slide.notes_slide.notes_text_frame.text or "").strip()
        except Exception:
            pass

        slides.append(
            {
                "index": idx,
                "title": title or f"Slide {idx + 1}",
                "texts": texts,
                "tables": tables,
                "notes": notes,
            }
        )

    if not slides:
        slides.append({"index": 0, "title": Path(file_path).stem, "texts": [], "tables": [], "notes": ""})
    return {"slides": slides}


def _build_summary_text(category: str, parsed: Dict[str, Any], max_chars: int = 16000) -> str:
    parts: List[str] = []
    if category == "word":
        for p in parsed.get("paragraphs", []):
            style = p.get("style", "Normal")
            txt = p.get("text", "")
            if "Heading 1" in style:
                parts.append(f"# {txt}")
            elif "Heading 2" in style:
                parts.append(f"## {txt}")
            elif "Heading" in style:
                parts.append(f"### {txt}")
            else:
                parts.append(txt)
        for ti, tbl in enumerate(parsed.get("tables", [])):
            parts.append(f"\n[Table {ti + 1}]")
            for row in tbl.get("rows", [])[:40]:
                parts.append(" | ".join(row))
    elif category == "excel":
        for sh in parsed.get("sheets", []):
            parts.append(f"## Sheet: {sh.get('name', 'Sheet')}")
            for row in sh.get("rows", [])[:80]:
                if any(cell.strip() for cell in row):
                    parts.append(" | ".join(row))
    elif category == "powerpoint":
        for sl in parsed.get("slides", []):
            parts.append(f"## Slide {sl.get('index', 0) + 1}: {sl.get('title', '')}")
            for t in sl.get("texts", []):
                parts.append(t)
            for tbl in sl.get("tables", []):
                for row in tbl:
                    parts.append(" | ".join(row))
            if sl.get("notes"):
                parts.append(f"[Notes] {sl['notes']}")

    joined = "\n".join(parts).strip()
    return joined[:max_chars]


# =============================================================================
# Visual Screenshot & Long-Screenshot Renderer (Pillow + CJK Fonts)
# =============================================================================

def _col_letter(idx: int) -> str:
    res = ""
    n = idx + 1
    while n > 0:
        n, rem = divmod(n - 1, 26)
        res = chr(65 + rem) + res
    return res


def _render_word_pages(
    file_path: str,
    word_data: Dict[str, Any],
    width: int = 1080,
    max_pages: int = 30,
) -> List[Tuple[str, Image.Image]]:
    page_h = int(width * 1.414)  # A4 aspect ratio
    margin_x = 76
    margin_top = 86
    margin_bottom = 78
    content_w = width - margin_x * 2

    font_header = _get_font(20, False)
    font_h1 = _get_font(36, True)
    font_h2 = _get_font(29, True)
    font_h3 = _get_font(25, True)
    font_body = _get_font(23, False)
    font_cell = _get_font(19, False)
    font_cell_bold = _get_font(19, True)

    doc_name = Path(file_path).name
    pages: List[Image.Image] = []

    def new_page() -> Tuple[Image.Image, ImageDraw.ImageDraw, int]:
        img = Image.new("RGB", (width, page_h), (255, 255, 255))
        d = ImageDraw.Draw(img)
        page_num = len(pages) + 1
        d.text((margin_x, 34), doc_name[:56], fill=(130, 138, 154), font=font_header)
        p_lbl = f"Page {page_num}"
        pw = _text_width(d, p_lbl, font_header)
        d.text((width - margin_x - pw, 34), p_lbl, fill=(130, 138, 154), font=font_header)
        d.line([(margin_x, 66), (width - margin_x, 66)], fill=(232, 236, 242), width=2)
        pages.append(img)
        return img, d, margin_top

    img, draw, y = new_page()

    for p in word_data.get("paragraphs", []):
        if len(pages) >= max_pages and y > page_h - margin_bottom - 40:
            break
        style = str(p.get("style", "Normal"))
        text = str(p.get("text", "")).strip()
        if not text:
            continue

        if "Heading 1" in style or style == "Title":
            f, line_h, color, gap_before, gap_after = font_h1, 48, (15, 23, 42), 16, 14
        elif "Heading 2" in style:
            f, line_h, color, gap_before, gap_after = font_h2, 40, (24, 34, 54), 14, 10
        elif "Heading" in style:
            f, line_h, color, gap_before, gap_after = font_h3, 35, (38, 50, 74), 10, 8
        else:
            f, line_h, color, gap_before, gap_after = font_body, 34, (36, 42, 54), 2, 12

        y += gap_before
        wrapped = _wrap_text(draw, text, f, content_w)
        for line in wrapped:
            if y + line_h > page_h - margin_bottom:
                if len(pages) >= max_pages:
                    break
                img, draw, y = new_page()
            draw.text((margin_x, y), line, fill=color, font=f)
            y += line_h
        y += gap_after

    # Render Word tables
    for tbl in word_data.get("tables", []):
        rows = tbl.get("rows", [])
        if not rows or len(pages) > max_pages:
            continue
        col_count = max(1, max(len(r) for r in rows))
        col_w = max(80, content_w // col_count)
        y += 12
        for r_idx, row in enumerate(rows[:60]):
            cell_font = font_cell_bold if r_idx == 0 else font_cell
            row_lines = [
                _wrap_text(draw, str(row[c] if c < len(row) else ""), cell_font, col_w - 16)[:4]
                for c in range(col_count)
            ]
            row_h = max(36, max(len(ls) for ls in row_lines) * 26 + 14)
            if y + row_h > page_h - margin_bottom:
                if len(pages) >= max_pages:
                    break
                img, draw, y = new_page()
            bg = (241, 245, 250) if r_idx == 0 else ((250, 251, 253) if r_idx % 2 == 1 else (255, 255, 255))
            draw.rectangle([margin_x, y, margin_x + col_w * col_count, y + row_h], fill=bg, outline=(210, 218, 228), width=1)
            for c in range(col_count):
                cx = margin_x + c * col_w
                draw.rectangle([cx, y, cx + col_w, y + row_h], outline=(210, 218, 228), width=1)
                cy = y + 7
                for ln in row_lines[c]:
                    draw.text((cx + 8, cy), ln, fill=(24, 32, 46), font=cell_font)
                    cy += 26
            y += row_h
        y += 16

    # Render embedded Word images if present in .docx
    if Path(file_path).suffix.lower() == ".docx" and len(pages) < max_pages:
        embedded = _extract_embedded_images_from_zip(file_path, "word/media/", limit=4)
        for em in embedded:
            max_w = content_w
            max_h = int(page_h * 0.45)
            scale = min(1.0, max_w / max(1, em.width), max_h / max(1, em.height))
            tw, th = max(1, int(em.width * scale)), max(1, int(em.height * scale))
            if y + th + 20 > page_h - margin_bottom:
                if len(pages) >= max_pages:
                    break
                img, draw, y = new_page()
            resized = em.resize((tw, th), Image.Resampling.LANCZOS)
            paste_x = margin_x + (content_w - tw) // 2
            img.paste(resized, (paste_x, y), resized if resized.mode == "RGBA" else None)
            y += th + 20

    return [(f"Page {i + 1}", pg) for i, pg in enumerate(pages)]


def _render_excel_pages(
    file_path: str,
    excel_data: Dict[str, Any],
    width: int = 1280,
    max_pages: int = 30,
) -> List[Tuple[str, Image.Image]]:
    font_title = _get_font(24, True)
    font_col = _get_font(18, True)
    font_cell = _get_font(19, False)
    font_header_cell = _get_font(19, True)

    doc_name = Path(file_path).name
    pages: List[Tuple[str, Image.Image]] = []
    rows_per_page = 28
    row_h = 38
    gutter_w = 56
    margin = 36

    for sh in excel_data.get("sheets", []):
        if len(pages) >= max_pages:
            break
        sheet_name = str(sh.get("name", "Sheet"))
        rows = sh.get("rows", []) or [[""]]
        num_cols = max(1, min(14, max((len(r) for r in rows), default=1)))

        # Measure column widths from sample rows
        tmp_draw = ImageDraw.Draw(Image.new("RGB", (10, 10)))
        avail_w = width - margin * 2 - gutter_w
        raw_widths: List[int] = []
        for c in range(num_cols):
            max_cw = 90
            for r in rows[:40]:
                val = str(r[c] if c < len(r) else "")[:40]
                max_cw = max(max_cw, min(280, _text_width(tmp_draw, val, font_cell) + 24))
            raw_widths.append(max_cw)
        total_w = sum(raw_widths)
        if total_w > avail_w:
            scale = avail_w / total_w
            col_widths = [max(68, int(w * scale)) for w in raw_widths]
        else:
            col_widths = raw_widths
        grid_w = gutter_w + sum(col_widths)
        canvas_w = max(width, grid_w + margin * 2)

        total_rows = max(1, len(rows))
        for start_r in range(0, total_rows, rows_per_page):
            if len(pages) >= max_pages:
                break
            chunk = rows[start_r : start_r + rows_per_page]
            canvas_h = margin * 2 + 54 + 34 + len(chunk) * row_h + 12
            img = Image.new("RGB", (canvas_w, canvas_h), (255, 255, 255))
            d = ImageDraw.Draw(img)

            # Sheet title header bar
            d.rounded_rectangle([margin, margin, canvas_w - margin, margin + 44], radius=10, fill=(241, 245, 250))
            title_txt = f"{doc_name}  ·  {sheet_name}  (Rows {start_r + 1}–{start_r + len(chunk)})"
            d.text((margin + 16, margin + 10), title_txt[:90], fill=(22, 30, 46), font=font_title)

            y = margin + 54
            # Column header letters (A, B, C...)
            d.rectangle([margin, y, margin + gutter_w, y + 34], fill=(230, 236, 245), outline=(198, 208, 222))
            cx = margin + gutter_w
            for c in range(num_cols):
                cw = col_widths[c]
                d.rectangle([cx, y, cx + cw, y + 34], fill=(230, 236, 245), outline=(198, 208, 222))
                lbl = _col_letter(c)
                lw = _text_width(d, lbl, font_col)
                d.text((cx + (cw - lw) // 2, y + 7), lbl, fill=(55, 65, 81), font=font_col)
                cx += cw
            y += 34

            # Data rows
            for offset, row in enumerate(chunk):
                abs_r = start_r + offset
                is_first = abs_r == 0
                bg = (238, 244, 255) if is_first else ((250, 251, 254) if offset % 2 == 1 else (255, 255, 255))
                d.rectangle([margin, y, margin + gutter_w, y + row_h], fill=(243, 245, 249), outline=(214, 220, 230))
                rnum = str(abs_r + 1)
                rw = _text_width(d, rnum, font_col)
                d.text((margin + (gutter_w - rw) // 2, y + 9), rnum, fill=(107, 114, 128), font=font_col)

                cx = margin + gutter_w
                f_use = font_header_cell if is_first else font_cell
                for c in range(num_cols):
                    cw = col_widths[c]
                    d.rectangle([cx, y, cx + cw, y + row_h], fill=bg, outline=(214, 220, 230))
                    raw_val = str(row[c] if c < len(row) else "").replace("\n", " ")
                    # Truncate text to fit cell cleanly
                    display_val = raw_val
                    while display_val and _text_width(d, display_val, f_use) > cw - 14:
                        display_val = display_val[:-1]
                    if display_val != raw_val and len(display_val) > 1:
                        display_val = display_val[:-1] + "…"
                    d.text((cx + 7, y + 8), display_val, fill=(20, 26, 38), font=f_use)
                    cx += cw
                y += row_h

            part_lbl = sheet_name if total_rows <= rows_per_page else f"{sheet_name} ({start_r // rows_per_page + 1})"
            pages.append((part_lbl, img))

    return pages


def _render_ppt_pages(
    file_path: str,
    ppt_data: Dict[str, Any],
    width: int = 1280,
    max_pages: int = 30,
) -> List[Tuple[str, Image.Image]]:
    slide_h = int(width * 9 / 16)  # 16:9 widescreen
    font_badge = _get_font(19, True)
    font_title = _get_font(38, True)
    font_body = _get_font(25, False)
    font_note = _get_font(18, False)

    embedded_imgs = (
        _extract_embedded_images_from_zip(file_path, "ppt/media/", limit=max_pages)
        if Path(file_path).suffix.lower() == ".pptx"
        else []
    )

    pages: List[Tuple[str, Image.Image]] = []
    for idx, sl in enumerate(ppt_data.get("slides", [])[:max_pages]):
        img = Image.new("RGB", (width, slide_h), (249, 250, 252))
        d = ImageDraw.Draw(img)

        # Slide header accent band
        d.rectangle([0, 0, width, 118], fill=(22, 27, 42))
        d.rectangle([0, 118, width, 123], fill=(59, 130, 246))

        badge = f"SLIDE {idx + 1}"
        d.rounded_rectangle([48, 22, 160, 52], radius=8, fill=(59, 130, 246))
        d.text((64, 26), badge, fill=(255, 255, 255), font=font_badge)

        title = str(sl.get("title") or f"Slide {idx + 1}")
        title_lines = _wrap_text(d, title, font_title, width - 96)[:1]
        d.text((48, 60), title_lines[0], fill=(255, 255, 255), font=font_title)

        # Body content (text blocks + optional slide image thumbnail)
        has_side_img = idx < len(embedded_imgs)
        body_max_w = (width - 140) // 2 if has_side_img else (width - 112)
        y = 154
        notes_reserve = 78 if sl.get("notes") else 32
        max_y = slide_h - notes_reserve

        for block in sl.get("texts", []):
            for line in _wrap_text(d, f"• {block}", font_body, body_max_w):
                if y + 36 > max_y:
                    break
                d.text((56, y), line, fill=(30, 38, 52), font=font_body)
                y += 36
            y += 10

        # Slide tables (compact)
        for tbl in sl.get("tables", [])[:1]:
            if y + 40 > max_y:
                break
            col_c = max(1, max(len(r) for r in tbl))
            cw = max(70, body_max_w // col_c)
            for r_i, row in enumerate(tbl[:6]):
                if y + 32 > max_y:
                    break
                bg = (232, 238, 248) if r_i == 0 else (255, 255, 255)
                for c_i in range(col_c):
                    cx = 56 + c_i * cw
                    d.rectangle([cx, y, cx + cw, y + 32], fill=bg, outline=(206, 214, 226))
                    txt = str(row[c_i] if c_i < len(row) else "")[:20]
                    d.text((cx + 6, y + 6), txt, fill=(26, 32, 46), font=font_note)
                y += 32

        if has_side_img:
            em = embedded_imgs[idx]
            box_x = 56 + body_max_w + 28
            box_w = width - box_x - 48
            box_h = max_y - 154
            scale = min(1.0, box_w / max(1, em.width), box_h / max(1, em.height))
            tw, th = max(1, int(em.width * scale)), max(1, int(em.height * scale))
            resized = em.resize((tw, th), Image.Resampling.LANCZOS)
            px = box_x + (box_w - tw) // 2
            py = 154 + (box_h - th) // 2
            img.paste(resized, (px, py), resized if resized.mode == "RGBA" else None)

        # Speaker notes bar
        if sl.get("notes"):
            d.line([(48, slide_h - 68), (width - 48, slide_h - 68)], fill=(220, 226, 236), width=1)
            note_txt = _wrap_text(d, f"Notes: {sl['notes']}", font_note, width - 96)[:2]
            ny = slide_h - 58
            for nl in note_txt:
                d.text((48, ny), nl, fill=(100, 110, 128), font=font_note)
                ny += 24

        pages.append((f"Slide {idx + 1}", img))

    return pages


def _stitch_long_screenshot(page_images: List[Image.Image], max_total_height: int = 24000) -> Image.Image:
    """Stitch all rendered pages/sheets/slides vertically into a single crisp long screenshot."""
    if not page_images:
        return Image.new("RGB", (800, 400), (255, 255, 255))

    pad = 24
    gap = 20
    max_w = max(im.width for im in page_images)
    out_w = max_w + pad * 2

    included: List[Image.Image] = []
    acc_h = pad
    for im in page_images:
        if included and acc_h + im.height + pad > max_total_height:
            break
        included.append(im)
        acc_h += im.height + gap
    total_h = max(pad * 2 + 100, acc_h - gap + pad)

    canvas = Image.new("RGB", (out_w, total_h), (236, 239, 245))
    draw = ImageDraw.Draw(canvas)
    y = pad
    for im in included:
        x = pad + (max_w - im.width) // 2
        # Subtle card frame around each page/slide
        draw.rectangle([x - 1, y - 1, x + im.width, y + im.height], outline=(206, 212, 224), width=1)
        canvas.paste(im, (x, y))
        y += im.height + gap
    return canvas


# =============================================================================
# Public Worker Entrypoints
# =============================================================================

def inspect_office_doc(
    file_path: str,
    thumb_dir: Optional[str] = None,
    render_preview: bool = True,
) -> Dict[str, Any]:
    abs_path = os.path.abspath(file_path)
    if not os.path.isfile(abs_path):
        raise FileNotFoundError(f"Office document not found: {abs_path}")

    ext = Path(abs_path).suffix.lower()
    if ext not in OFFICE_EXTENSIONS:
        raise ValueError(f"Unsupported Office document extension: {ext}")

    category = (
        "word"
        if ext in (".doc", ".docx")
        else "excel"
        if ext in (".xls", ".xlsx")
        else "powerpoint"
    )
    legacy = ext in (".doc", ".xls", ".ppt")

    parsed: Dict[str, Any]
    if category == "word":
        parsed = _parse_word(abs_path, ext)
        count = max(1, len(parsed.get("paragraphs", [])) // 18 + 1)
    elif category == "excel":
        parsed = _parse_excel(abs_path, ext)
        count = len(parsed.get("sheets", []))
    else:
        parsed = _parse_powerpoint(abs_path, ext)
        count = len(parsed.get("slides", []))

    summary_text = _build_summary_text(category, parsed)

    preview_path: Optional[str] = None
    if render_preview and thumb_dir:
        os.makedirs(thumb_dir, exist_ok=True)
        h = hashlib.md5(f"{abs_path}:{os.path.getmtime(abs_path)}".encode("utf-8")).hexdigest()[:12]
        preview_path = os.path.join(thumb_dir, f"office_preview_{h}.png")
        if not os.path.exists(preview_path):
            try:
                if category == "word":
                    rendered = _render_word_pages(abs_path, parsed, width=960, max_pages=1)
                elif category == "excel":
                    rendered = _render_excel_pages(abs_path, parsed, width=1080, max_pages=1)
                else:
                    rendered = _render_ppt_pages(abs_path, parsed, width=1080, max_pages=1)
                if rendered:
                    rendered[0][1].save(preview_path, "PNG")
            except Exception:
                preview_path = None

    return {
        "path": abs_path,
        "name": Path(abs_path).name,
        "format": ext.lstrip("."),
        "category": category,
        "legacy": legacy,
        "pageCount": int(count),
        "summaryText": summary_text,
        "previewPath": preview_path,
        "word": parsed if category == "word" else None,
        "excel": parsed if category == "excel" else None,
        "powerpoint": parsed if category == "powerpoint" else None,
    }


def render_office_screenshots(
    file_path: str,
    output_dir: str,
    max_pages: int = 30,
    include_long_screenshot: bool = True,
) -> Dict[str, Any]:
    abs_path = os.path.abspath(file_path)
    info = inspect_office_doc(abs_path, thumb_dir=None, render_preview=False)
    category = info["category"]

    os.makedirs(output_dir, exist_ok=True)
    stem = _safe_stem(abs_path)
    tag = hashlib.md5(f"{abs_path}:{os.path.getmtime(abs_path)}".encode("utf-8")).hexdigest()[:8]

    if category == "word":
        rendered = _render_word_pages(abs_path, info["word"] or {}, width=1080, max_pages=max_pages)
    elif category == "excel":
        rendered = _render_excel_pages(abs_path, info["excel"] or {}, width=1280, max_pages=max_pages)
    else:
        rendered = _render_ppt_pages(abs_path, info["powerpoint"] or {}, width=1280, max_pages=max_pages)

    pages_out: List[Dict[str, Any]] = []
    pil_list: List[Image.Image] = []
    for idx, (label, pil_img) in enumerate(rendered):
        out_p = os.path.join(output_dir, f"{stem}_{tag}_p{idx + 1}.png")
        pil_img.save(out_p, "PNG")
        pil_list.append(pil_img)
        pages_out.append(
            {
                "index": idx,
                "label": label,
                "path": out_p,
                "width": int(pil_img.width),
                "height": int(pil_img.height),
            }
        )

    long_path: Optional[str] = None
    long_w = 0
    long_h = 0
    if include_long_screenshot and pil_list:
        long_img = _stitch_long_screenshot(pil_list)
        long_path = os.path.join(output_dir, f"{stem}_{tag}_long.png")
        long_img.save(long_path, "PNG")
        long_w = int(long_img.width)
        long_h = int(long_img.height)

    return {
        "path": abs_path,
        "category": category,
        "pages": pages_out,
        "longScreenshotPath": long_path,
        "longWidth": long_w,
        "longHeight": long_h,
    }


def _atomic_save_file(target_path: str, write_fn: Any) -> str:
    dst_abs = os.path.abspath(target_path)
    os.makedirs(os.path.dirname(dst_abs), exist_ok=True)
    suffix = Path(dst_abs).suffix or ".tmp"
    fd, tmp_path = tempfile.mkstemp(prefix=".aritsia_doc_", suffix=suffix, dir=os.path.dirname(dst_abs))
    os.close(fd)
    try:
        write_fn(tmp_path)
        shutil.move(tmp_path, dst_abs)
    finally:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except Exception:
                pass
    return dst_abs


def edit_office_doc(
    file_path: str,
    edits: Dict[str, Any],
    output_path: Optional[str] = None,
    thumb_dir: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Light editing for doc/docx/xls/xlsx/ppt/pptx.
    Legacy binary formats (.doc/.xls/.ppt) are automatically upgraded to modern OOXML
    (.docx/.xlsx/.pptx) when saved so full structure is safely preserved.
    """
    src_abs = os.path.abspath(file_path)
    ext = Path(src_abs).suffix.lower()
    if ext not in OFFICE_EXTENSIONS:
        raise ValueError(f"Unsupported Office document extension: {ext}")

    upgraded_from_legacy = False
    if output_path:
        dst_abs = os.path.abspath(output_path)
    else:
        if ext == ".doc":
            dst_abs = str(Path(src_abs).with_suffix(".docx"))
            upgraded_from_legacy = True
        elif ext == ".xls":
            dst_abs = str(Path(src_abs).with_suffix(".xlsx"))
            upgraded_from_legacy = True
        elif ext == ".ppt":
            dst_abs = str(Path(src_abs).with_suffix(".pptx"))
            upgraded_from_legacy = True
        else:
            dst_abs = src_abs

    if ext in (".doc", ".docx"):
        if docx is None:
            raise RuntimeError("python-docx is not installed in Python runtime")
        if not dst_abs.lower().endswith(".docx"):
            dst_abs = str(Path(dst_abs).with_suffix(".docx"))
            upgraded_from_legacy = True

        new_doc = docx.Document()
        paragraphs = edits.get("paragraphs") or []
        for p in paragraphs:
            text = str(p.get("text", ""))
            style = str(p.get("style", "Normal"))
            if "Heading 1" in style:
                new_doc.add_heading(text, level=1)
            elif "Heading 2" in style:
                new_doc.add_heading(text, level=2)
            elif "Heading 3" in style or "Heading" in style:
                new_doc.add_heading(text, level=3)
            else:
                new_doc.add_paragraph(text)

        for tbl in edits.get("tables") or []:
            rows = tbl.get("rows") or []
            if not rows:
                continue
            cols = max(1, max(len(r) for r in rows))
            table = new_doc.add_table(rows=len(rows), cols=cols)
            for r_idx, r in enumerate(rows):
                for c_idx in range(cols):
                    table.cell(r_idx, c_idx).text = str(r[c_idx] if c_idx < len(r) else "")

        saved_path = _atomic_save_file(dst_abs, lambda p: new_doc.save(p))

    elif ext in (".xls", ".xlsx"):
        if openpyxl is None:
            raise RuntimeError("openpyxl is not installed in Python runtime")
        if not dst_abs.lower().endswith(".xlsx"):
            dst_abs = str(Path(dst_abs).with_suffix(".xlsx"))
            upgraded_from_legacy = True

        wb = openpyxl.Workbook()
        default_ws = wb.active
        sheets = edits.get("sheets") or []
        if not sheets:
            sheets = [{"name": "Sheet1", "rows": [[""]]}]

        for idx, sh in enumerate(sheets):
            sh_name = str(sh.get("name") or f"Sheet{idx + 1}")[:31]
            ws = default_ws if idx == 0 else wb.create_sheet(title=sh_name)
            ws.title = sh_name
            for r_idx, row in enumerate(sh.get("rows") or [], start=1):
                for c_idx, val in enumerate(row, start=1):
                    ws.cell(row=r_idx, column=c_idx, value=val)

        saved_path = _atomic_save_file(dst_abs, lambda p: wb.save(p))
        wb.close()

    else:  # .ppt / .pptx
        if Presentation is None:
            raise RuntimeError("python-pptx is not installed in Python runtime")
        if not dst_abs.lower().endswith(".pptx"):
            dst_abs = str(Path(dst_abs).with_suffix(".pptx"))
            upgraded_from_legacy = True

        prs = Presentation()
        prs.slide_width = Inches(13.333)
        prs.slide_height = Inches(7.5)
        title_and_body_layout = prs.slide_layouts[1] if len(prs.slide_layouts) > 1 else prs.slide_layouts[0]

        slides = edits.get("slides") or []
        if not slides:
            slides = [{"title": Path(dst_abs).stem, "texts": [], "notes": ""}]

        for sl in slides:
            slide = prs.slides.add_slide(title_and_body_layout)
            title_shape = slide.shapes.title
            title_elem = title_shape._element if title_shape is not None else None
            if title_shape is not None:
                title_shape.text = str(sl.get("title") or "")
            texts = [str(x) for x in (sl.get("texts") or []) if str(x).strip()]
            body_placeholder = None
            for ph in slide.placeholders:
                if (title_elem is None or ph._element is not title_elem) and getattr(ph, "has_text_frame", False):
                    body_placeholder = ph
                    break
            if body_placeholder is not None and texts:
                tf = body_placeholder.text_frame
                tf.clear()
                for t_idx, line in enumerate(texts):
                    p = tf.paragraphs[0] if t_idx == 0 else tf.add_paragraph()
                    p.text = line
            elif texts:
                tb = slide.shapes.add_textbox(Inches(0.8), Inches(1.8), Inches(11.6), Inches(4.8))
                tf = tb.text_frame
                for t_idx, line in enumerate(texts):
                    p = tf.paragraphs[0] if t_idx == 0 else tf.add_paragraph()
                    p.text = line
            notes_text = str(sl.get("notes") or "").strip()
            if notes_text:
                slide.notes_slide.notes_text_frame.text = notes_text

        saved_path = _atomic_save_file(dst_abs, lambda p: prs.save(p))

    updated_info = inspect_office_doc(saved_path, thumb_dir=thumb_dir, render_preview=True)
    return {
        "outputPath": saved_path,
        "upgradedFromLegacy": upgraded_from_legacy,
        "info": updated_info,
    }


def create_sample_office_docs(output_dir: str) -> Dict[str, str]:
    """Utility for automated testing: create sample .docx, .xlsx, and .pptx documents."""
    os.makedirs(output_dir, exist_ok=True)
    out: Dict[str, str] = {}

    if docx is not None:
        d_path = os.path.join(output_dir, "sample_design.docx")
        d = docx.Document()
        d.add_heading("Aritsia 角色美术设定需求", level=1)
        d.add_paragraph("主色调采用冰蓝与深炭黑，确保移动端和桌面端均可清晰预览。")
        tbl = d.add_table(rows=2, cols=2)
        tbl.cell(0, 0).text = "模块"
        tbl.cell(0, 1).text = "规格"
        tbl.cell(1, 0).text = "立绘"
        tbl.cell(1, 1).text = "2048x2048 PNG"
        d.save(d_path)
        out["docx"] = d_path

    if openpyxl is not None:
        x_path = os.path.join(output_dir, "sample_assets.xlsx")
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "Assets"
        ws.append(["ID", "Asset Name", "Resolution", "Status"])
        ws.append(["A01", "Hero_Idle", "1024x1024", "Done"])
        ws.append(["A02", "Boss_Aura", "1536x1024", "WIP"])
        wb.save(x_path)
        wb.close()
        out["xlsx"] = x_path

    if Presentation is not None:
        p_path = os.path.join(output_dir, "sample_pitch.pptx")
        prs = Presentation()
        s1 = prs.slides.add_slide(prs.slide_layouts[1])
        s1.shapes.title.text = "Aritsia 美术管线方案"
        s1.placeholders[1].text = "支持全平台 PSD 与 Office 文档轻度审阅\n一键导出长截图给 AI 分析"
        s1.notes_slide.notes_text_frame.text = "内部评审演示页"
        prs.save(p_path)
        out["pptx"] = p_path

    return out
