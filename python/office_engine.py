"""
Aritsia Cross-Platform Read-Only Office Engine (Univer-Inspired Scene-Graph Architecture)
Pure-Python + Pillow parsing, styled scene extraction, faithful layout screenshot rendering,
and stitched vertical long-screenshot export for doc, docx, xls, xlsx, ppt, and pptx files.
Strictly READ-ONLY — never modifies or rewrites user Office documents.
Works identically across Windows, macOS, Linux, and Android (Chaquopy).
"""

from __future__ import annotations

import colorsys
import datetime
import hashlib
import io
import math
import os
import re
import struct
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from xml.etree import ElementTree as ET

from PIL import Image, ImageDraw, ImageFont
import security_limits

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
    from pptx.enum.shapes import MSO_SHAPE_TYPE, MSO_SHAPE  # type: ignore
    from pptx.enum.text import PP_ALIGN, MSO_ANCHOR  # type: ignore
    from pptx.util import Inches, Pt  # type: ignore
except ImportError:
    Presentation = None  # type: ignore
    MSO_SHAPE_TYPE = None  # type: ignore
    MSO_SHAPE = None  # type: ignore
    PP_ALIGN = None  # type: ignore
    MSO_ANCHOR = None  # type: ignore

try:
    import xlrd  # type: ignore
except ImportError:
    xlrd = None  # type: ignore

try:
    import olefile  # type: ignore
except ImportError:
    olefile = None  # type: ignore


OFFICE_EXTENSIONS = {".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx"}

_NS = {
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    "wp": "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing",
}

# Standard Office default theme colors (fallback when theme XML is absent)
_DEFAULT_THEME_COLORS: Dict[str, str] = {
    "dk1": "000000",
    "lt1": "FFFFFF",
    "dk2": "44546A",
    "lt2": "E7E6E6",
    "accent1": "4472C4",
    "accent2": "ED7D31",
    "accent3": "A5A5A5",
    "accent4": "FFC000",
    "accent5": "5B9BD5",
    "accent6": "70AD47",
    "hlink": "0563C1",
    "folHlink": "954F72",
    "bg1": "FFFFFF",
    "tx1": "000000",
    "bg2": "E7E6E6",
    "tx2": "44546A",
}

_EXCEL_THEME_PALETTE = [
    "FFFFFF",  # 0: lt1
    "000000",  # 1: dk1
    "E7E6E6",  # 2: lt2
    "44546A",  # 3: dk2
    "4472C4",  # 4: accent1
    "ED7D31",  # 5: accent2
    "A5A5A5",  # 6: accent3
    "FFC000",  # 7: accent4
    "5B9BD5",  # 8: accent5
    "70AD47",  # 9: accent6
]

_FONT_CACHE: Dict[Tuple[int, bool], ImageFont.FreeTypeFont | ImageFont.ImageFont] = {}
_RESOLVED_FONT_PATHS: Optional[Tuple[Optional[str], Optional[str]]] = None


def _safe_stem(path_str: str) -> str:
    stem = Path(path_str).stem or "document"
    cleaned = "".join(c if c.isalnum() or c in ("-", "_") else "_" for c in stem).strip("_")
    return cleaned[:48] or "document"


def _discover_cjk_fonts() -> Tuple[Optional[str], Optional[str]]:
    """Locate a CJK-capable regular and bold font on Windows, macOS, Linux, or Android."""
    global _RESOLVED_FONT_PATHS
    if _RESOLVED_FONT_PATHS is not None:
        return _RESOLVED_FONT_PATHS

    script_dir = Path(__file__).resolve().parent
    project_fonts = script_dir.parent / "src" / "renderer" / "assets" / "fonts"

    regular_candidates = [
        "/system/fonts/NotoSansCJK-Regular.ttc",
        "/system/fonts/DroidSansFallback.ttf",
        "/system/fonts/NotoSansSC-Regular.otf",
        "/system/fonts/Roboto-Regular.ttf",
        r"C:\Windows\Fonts\msyh.ttc",
        r"C:\Windows\Fonts\msyh.ttf",
        r"C:\Windows\Fonts\simhei.ttf",
        r"C:\Windows\Fonts\Deng.ttf",
        r"C:\Windows\Fonts\segoeui.ttf",
        "/System/Library/Fonts/PingFang.ttc",
        "/System/Library/Fonts/STHeiti Light.ttc",
        "/System/Library/Fonts/Hiragino Sans GB.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/google-noto-cjk/NotoSansCJK-Regular.ttc",
        "/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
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
    clamped = max(10, min(140, int(round(size))))
    key = (clamped, bold)
    if key in _FONT_CACHE:
        return _FONT_CACHE[key]
    reg_path, bold_path = _discover_cjk_fonts()
    path = bold_path if bold else reg_path
    font: ImageFont.FreeTypeFont | ImageFont.ImageFont
    if path:
        try:
            font = ImageFont.truetype(path, size=clamped)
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
    safe_w = max(24, max_width)
    for raw_line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        if not raw_line:
            lines.append("")
            continue
        curr = ""
        for ch in raw_line:
            test = curr + ch
            if _text_width(draw, test, font) <= safe_w or not curr:
                curr = test
            else:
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


def _hex_to_rgb(hex_str: str) -> Tuple[int, int, int]:
    h = (hex_str or "").strip().lstrip("#")
    if len(h) == 8:
        h = h[2:]
    if len(h) != 6:
        return (30, 41, 59)
    try:
        return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))
    except Exception:
        return (30, 41, 59)


def _rgb_to_hex(rgb: Tuple[int, int, int]) -> str:
    return f"#{rgb[0]:02x}{rgb[1]:02x}{rgb[2]:02x}"


def _apply_ooxml_tint_lum(
    rgb: Tuple[int, int, int],
    lum_mod: Optional[float] = None,
    lum_off: Optional[float] = None,
    tint: Optional[float] = None,
    shade: Optional[float] = None,
) -> Tuple[int, int, int]:
    r, g, b = rgb[0] / 255.0, rgb[1] / 255.0, rgb[2] / 255.0
    if tint is not None and 0.0 <= tint <= 1.0:
        r = r * tint + (1.0 - tint)
        g = g * tint + (1.0 - tint)
        b = b * tint + (1.0 - tint)
    if shade is not None and 0.0 <= shade <= 1.0:
        r *= shade
        g *= shade
        b *= shade
    if lum_mod is not None or lum_off is not None:
        h, l, s = colorsys.rgb_to_hls(r, g, b)
        if lum_mod is not None:
            l = l * lum_mod
        if lum_off is not None:
            l = l + lum_off
        l = max(0.0, min(1.0, l))
        r, g, b = colorsys.hls_to_rgb(h, l, s)
    return (
        max(0, min(255, int(round(r * 255)))),
        max(0, min(255, int(round(g * 255)))),
        max(0, min(255, int(round(b * 255)))),
    )


def _apply_excel_tint(hex_rgb: str, tint: float) -> str:
    rgb = _hex_to_rgb(hex_rgb)
    h, l, s = colorsys.rgb_to_hls(rgb[0] / 255.0, rgb[1] / 255.0, rgb[2] / 255.0)
    if tint < 0:
        l = l * (1.0 + tint)
    elif tint > 0:
        l = l * (1.0 - tint) + tint
    l = max(0.0, min(1.0, l))
    r, g, b = colorsys.hls_to_rgb(h, l, s)
    return _rgb_to_hex((int(round(r * 255)), int(round(g * 255)), int(round(b * 255))))


# =============================================================================
# Legacy OLE2 (.doc / .ppt) Pure-Python Extractors
# =============================================================================

def _extract_legacy_doc_paragraphs(file_path: str) -> List[Dict[str, Any]]:
    raw_chunks: List[str] = []
    if olefile is not None and olefile.isOleFile(file_path):
        with olefile.OleFileIO(file_path) as ole:
            if ole.exists("WordDocument"):
                wd = ole.openstream("WordDocument").read()
                utf16_runs = re.findall(rb"(?:[\x20-\x7e\x0d\x0a\x09]\x00|[\x00-\xff][\x30-\x9f\xff]){6,}", wd)
                for run in utf16_runs:
                    try:
                        decoded = run.decode("utf-16le", errors="ignore").strip()
                        if len(decoded) >= 3:
                            raw_chunks.append(decoded)
                    except Exception:
                        pass
                if not raw_chunks:
                    ascii_runs = re.findall(rb"[\x20-\x7e\r\n\t]{8,}", wd)
                    for run in ascii_runs:
                        decoded = run.decode("latin-1", errors="ignore").strip()
                        if len(decoded) >= 4:
                            raw_chunks.append(decoded)
    else:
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


# =============================================================================
# Structured Document Inspectors (Word / Univer-Style Excel / PowerPoint)
# =============================================================================

def _parse_word(file_path: str, ext: str) -> Dict[str, Any]:
    if ext == ".doc":
        paragraphs = _extract_legacy_doc_paragraphs(file_path)
        return {"paragraphs": paragraphs, "tables": []}

    if docx is None:
        raise RuntimeError("python-docx is not installed in Python runtime")

    doc = docx.Document(file_path)
    paragraphs: List[Dict[str, Any]] = []
    for p in doc.paragraphs:
        txt = (p.text or "").strip()
        if not txt:
            continue
        style_name = getattr(getattr(p, "style", None), "name", None) or "Normal"
        paragraphs.append({"index": len(paragraphs), "style": str(style_name), "text": txt})

    tables: List[Dict[str, Any]] = []
    for t_idx, tbl in enumerate(doc.tables):
        rows: List[List[str]] = []
        for row in tbl.rows[:120]:
            rows.append([(cell.text or "").strip().replace("\n", " ") for cell in row.cells[:24]])
        if rows:
            tables.append({"index": t_idx, "rows": rows})

    return {"paragraphs": paragraphs, "tables": tables}


def _resolve_openpyxl_color(color_obj: Any) -> Optional[str]:
    if color_obj is None:
        return None
    ctype = getattr(color_obj, "type", None)
    if ctype == "rgb":
        rgb = str(getattr(color_obj, "rgb", "") or "")
        if len(rgb) == 8:
            if rgb[:2] == "00" and rgb == "00000000":
                return None
            return f"#{rgb[2:].lower()}"
        if len(rgb) == 6:
            return f"#{rgb.lower()}"
    elif ctype == "theme":
        t_idx = getattr(color_obj, "theme", None)
        tint = float(getattr(color_obj, "tint", 0.0) or 0.0)
        if isinstance(t_idx, int) and 0 <= t_idx < len(_EXCEL_THEME_PALETTE):
            base = _EXCEL_THEME_PALETTE[t_idx]
            return _apply_excel_tint(base, tint)
    return None


def _format_excel_value(val: Any, num_fmt: str = "") -> str:
    if val is None:
        return ""
    if isinstance(val, bool):
        return "TRUE" if val else "FALSE"
    if isinstance(val, (datetime.datetime, datetime.date)):
        if isinstance(val, datetime.datetime) and (val.hour or val.minute):
            return val.strftime("%Y-%m-%d %H:%M")
        return val.strftime("%Y-%m-%d")
    if isinstance(val, (int, float)):
        nf = str(num_fmt or "")
        if "%" in nf:
            decimals = 2 if ".00" in nf else (1 if ".0" in nf else 0)
            return f"{val * 100:.{decimals}f}%"
        if isinstance(val, float) and val.is_integer():
            return f"{int(val):,}" if "," in nf else str(int(val))
        if isinstance(val, float):
            if "," in nf:
                return f"{val:,.2f}"
            return f"{val:.4g}" if abs(val) < 1e6 else str(val)
        return f"{val:,}" if "," in nf else str(val)
    return str(val)


def _parse_excel(file_path: str, ext: str) -> Dict[str, Any]:
    """Extract Univer-inspired ISheetScene (merges, real colWidths/rowHeights, fills, fonts, borders, alignment)."""
    sheets: List[Dict[str, Any]] = []

    if ext == ".xls":
        if xlrd is None:
            raise RuntimeError("xlrd is not installed in Python runtime")
        try:
            wb = xlrd.open_workbook(file_path, formatting_info=True)
        except Exception:
            wb = xlrd.open_workbook(file_path)
        for name in wb.sheet_names():
            sh = wb.sheet_by_name(name)
            max_r = min(sh.nrows, 250)
            max_c = min(sh.ncols, 36)
            rows: List[List[str]] = []
            styled_rows: List[List[Dict[str, Any]]] = []
            for r in range(max_r):
                row_vals: List[str] = []
                s_row: List[Dict[str, Any]] = []
                for c in range(max_c):
                    v = sh.cell_value(r, c)
                    s_val = str(int(v)) if isinstance(v, float) and v.is_integer() else ("" if v is None else str(v))
                    row_vals.append(s_val)
                    s_row.append({"v": s_val})
                rows.append(row_vals)
                styled_rows.append(s_row)
            merges = [
                {"r1": rlo, "c1": clo, "r2": rhi - 1, "c2": chi - 1}
                for (rlo, rhi, clo, chi) in getattr(sh, "merged_cells", [])
                if rlo < max_r and clo < max_c
            ]
            col_widths = [110] * max(1, max_c)
            row_heights = [28] * max(1, max_r)
            sheets.append(
                {
                    "name": name,
                    "rows": rows,
                    "styledRows": styled_rows,
                    "merges": merges,
                    "colWidths": col_widths,
                    "rowHeights": row_heights,
                    "maxRow": sh.nrows,
                    "maxCol": sh.ncols,
                }
            )
        return {"sheets": sheets}

    if openpyxl is None:
        raise RuntimeError("openpyxl is not installed in Python runtime")

    wb = openpyxl.load_workbook(file_path, data_only=True)
    try:
        for name in wb.sheetnames:
            ws = wb[name]
            max_r = min(max(ws.max_row or 1, 1), 250)
            max_c = min(max(ws.max_column or 1, 1), 36)

            col_widths: List[int] = []
            for c in range(1, max_c + 1):
                col_ltr = openpyxl.utils.get_column_letter(c)
                dim = ws.column_dimensions.get(col_ltr)
                w_chars = float(dim.width) if (dim and dim.width) else 12.0
                col_widths.append(max(52, min(380, int(round(w_chars * 7.8 + 16)))))

            row_heights: List[int] = []
            for r in range(1, max_r + 1):
                dim = ws.row_dimensions.get(r)
                h_pt = float(dim.height) if (dim and dim.height) else 21.0
                row_heights.append(max(24, min(180, int(round(h_pt * 1.35)))))

            merges: List[Dict[str, int]] = []
            for rng in ws.merged_cells.ranges:
                r1, c1, r2, c2 = rng.min_row - 1, rng.min_col - 1, rng.max_row - 1, rng.max_col - 1
                if r1 < max_r and c1 < max_c:
                    merges.append({"r1": r1, "c1": c1, "r2": min(r2, max_r - 1), "c2": min(c2, max_c - 1)})

            rows = []
            styled_rows = []
            for r in range(1, max_r + 1):
                row_vals = []
                s_row = []
                for c in range(1, max_c + 1):
                    cell = ws.cell(row=r, column=c)
                    txt = _format_excel_value(cell.value, getattr(cell, "number_format", ""))
                    row_vals.append(txt)

                    entry: Dict[str, Any] = {"v": txt}
                    fill = getattr(cell, "fill", None)
                    if fill and getattr(fill, "fill_type", None) == "solid":
                        bg = _resolve_openpyxl_color(getattr(fill, "fgColor", None))
                        if bg and bg.lower() != "#000000":
                            entry["bg"] = bg

                    font = getattr(cell, "font", None)
                    if font:
                        if font.bold:
                            entry["bold"] = True
                        if font.italic:
                            entry["italic"] = True
                        if font.size:
                            entry["fontSize"] = int(round(float(font.size)))
                        fg = _resolve_openpyxl_color(getattr(font, "color", None))
                        if fg:
                            entry["fg"] = fg

                    al = getattr(cell, "alignment", None)
                    if al:
                        if al.horizontal in ("left", "center", "right"):
                            entry["align"] = al.horizontal
                        if al.vertical in ("top", "center", "bottom"):
                            entry["valign"] = "middle" if al.vertical == "center" else al.vertical
                        if al.wrap_text:
                            entry["wrap"] = True

                    bd = getattr(cell, "border", None)
                    if bd:
                        b_info: Dict[str, str] = {}
                        for side_k, key in (("top", "t"), ("right", "r"), ("bottom", "b"), ("left", "l")):
                            side = getattr(bd, side_k, None)
                            if side and getattr(side, "style", None):
                                b_col = _resolve_openpyxl_color(getattr(side, "color", None)) or "#94a3b8"
                                b_info[key] = b_col
                        if b_info:
                            entry["border"] = b_info

                    s_row.append(entry)
                rows.append(row_vals)
                styled_rows.append(s_row)

            sheets.append(
                {
                    "name": name,
                    "rows": rows,
                    "styledRows": styled_rows,
                    "merges": merges,
                    "colWidths": col_widths,
                    "rowHeights": row_heights,
                    "maxRow": ws.max_row or 0,
                    "maxCol": ws.max_column or 0,
                }
            )
    finally:
        wb.close()

    if not sheets:
        sheets.append(
            {
                "name": "Sheet1",
                "rows": [[""]],
                "styledRows": [[{"v": ""}]],
                "merges": [],
                "colWidths": [110],
                "rowHeights": [28],
                "maxRow": 1,
                "maxCol": 1,
            }
        )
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
                    for row in shape.table.rows[:30]:
                        t_rows.append([(cell.text or "").strip() for cell in row.cells[:14]])
                    if t_rows:
                        tables.append(t_rows)

        collect_shapes(slide.shapes)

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
    return {
        "slides": slides,
        "slideWidthEmu": int(prs.slide_width or 12192000),
        "slideHeightEmu": int(prs.slide_height or 6858000),
    }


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

    return "\n".join(parts).strip()[:max_chars]


# =============================================================================
# Faithful PPTX Scene-Graph Renderer (EMU Coordinates, Theme, Master, Shapes, Images)
# =============================================================================

def _extract_pptx_theme_colors(prs: Any) -> Dict[str, str]:
    scheme = dict(_DEFAULT_THEME_COLORS)
    try:
        for master in prs.slide_masters:
            for rel in master.part.rels.values():
                if "theme" in str(rel.reltype).lower():
                    root = ET.fromstring(rel.target_part.blob)
                    clr_scheme = root.find(".//a:clrScheme", _NS)
                    if clr_scheme is not None:
                        for child in clr_scheme:
                            tag = child.tag.split("}")[-1]
                            srgb = child.find("a:srgbClr", _NS)
                            sysc = child.find("a:sysClr", _NS)
                            if srgb is not None and srgb.attrib.get("val"):
                                scheme[tag] = srgb.attrib["val"]
                            elif sysc is not None and sysc.attrib.get("lastClr"):
                                scheme[tag] = sysc.attrib["lastClr"]
                    break
            break
    except Exception:
        pass
    scheme["bg1"] = scheme.get("lt1", "FFFFFF")
    scheme["tx1"] = scheme.get("dk1", "000000")
    scheme["bg2"] = scheme.get("lt2", "E7E6E6")
    scheme["tx2"] = scheme.get("dk2", "44546A")
    return scheme


def _resolve_xml_color(elem: Any, theme: Dict[str, str]) -> Optional[Tuple[int, int, int]]:
    if elem is None:
        return None
    srgb = elem.find("a:srgbClr", _NS)
    sch = elem.find("a:schemeClr", _NS)
    node = srgb if srgb is not None else sch
    if node is None:
        return None

    if srgb is not None:
        base_hex = srgb.attrib.get("val", "")
    else:
        key = sch.attrib.get("val", "")
        base_hex = theme.get(key, _DEFAULT_THEME_COLORS.get(key, ""))
    if not base_hex:
        return None

    rgb = _hex_to_rgb(base_hex)
    lum_mod_el = node.find("a:lumMod", _NS)
    lum_off_el = node.find("a:lumOff", _NS)
    tint_el = node.find("a:tint", _NS)
    shade_el = node.find("a:shade", _NS)

    lum_mod = int(lum_mod_el.attrib["val"]) / 100000.0 if lum_mod_el is not None and "val" in lum_mod_el.attrib else None
    lum_off = int(lum_off_el.attrib["val"]) / 100000.0 if lum_off_el is not None and "val" in lum_off_el.attrib else None
    tint = int(tint_el.attrib["val"]) / 100000.0 if tint_el is not None and "val" in tint_el.attrib else None
    shade = int(shade_el.attrib["val"]) / 100000.0 if shade_el is not None and "val" in shade_el.attrib else None

    return _apply_ooxml_tint_lum(rgb, lum_mod=lum_mod, lum_off=lum_off, tint=tint, shade=shade)


def _draw_linear_gradient(
    img: Image.Image,
    box: Tuple[int, int, int, int],
    c1: Tuple[int, int, int],
    c2: Tuple[int, int, int],
    vertical: bool = True,
) -> None:
    x0, y0, x1, y1 = box
    w, h = max(1, x1 - x0), max(1, y1 - y0)
    grad = Image.new("RGB", (w, h))
    gd = ImageDraw.Draw(grad)
    steps = h if vertical else w
    for i in range(steps):
        t = i / max(1, steps - 1)
        r = int(round(c1[0] + (c2[0] - c1[0]) * t))
        g = int(round(c1[1] + (c2[1] - c1[1]) * t))
        b = int(round(c1[2] + (c2[2] - c1[2]) * t))
        if vertical:
            gd.line([(0, i), (w, i)], fill=(r, g, b))
        else:
            gd.line([(i, 0), (i, h)], fill=(r, g, b))
    img.paste(grad, (x0, y0))


def _resolve_fill_from_xml(
    container_xml: Any,
    part: Any,
    theme: Dict[str, str],
) -> Tuple[Optional[str], Any]:
    """Returns ('solid', rgb) | ('gradient', (c1, c2)) | ('image', PIL.Image) | ('none', None)."""
    if container_xml is None:
        return (None, None)
    if container_xml.find("a:noFill", _NS) is not None:
        return ("none", None)

    solid = container_xml.find("a:solidFill", _NS)
    if solid is not None:
        rgb = _resolve_xml_color(solid, theme)
        if rgb is not None:
            return ("solid", rgb)

    grad = container_xml.find("a:gradFill", _NS)
    if grad is not None:
        stops = grad.findall(".//a:gs", _NS)
        colors = [c for c in (_resolve_xml_color(st, theme) for st in stops) if c is not None]
        if len(colors) >= 2:
            return ("gradient", (colors[0], colors[-1]))
        if len(colors) == 1:
            return ("solid", colors[0])

    blip = container_xml.find(".//a:blipFill/a:blip", _NS)
    if blip is not None and part is not None:
        r_id = blip.attrib.get(f"{{{_NS['r']}}}embed")
        if r_id and r_id in part.rels:
            try:
                blob = part.rels[r_id].target_part.blob
                im = Image.open(io.BytesIO(blob)).convert("RGBA")
                return ("image", im)
            except Exception:
                pass
    return (None, None)


def _paint_slide_background(canvas: Image.Image, slide: Any, theme: Dict[str, str]) -> Tuple[int, int, int]:
    """Walks slide -> slide_layout -> slide_master background inheritance and paints canvas."""
    w, h = canvas.size
    for holder in (slide, getattr(slide, "slide_layout", None), getattr(getattr(slide, "slide_layout", None), "slide_master", None)):
        if holder is None:
            continue
        c_sld = holder._element.find("p:cSld", _NS)
        bg = c_sld.find("p:bg", _NS) if c_sld is not None else None
        if bg is None:
            continue
        bg_pr = bg.find("p:bgPr", _NS)
        if bg_pr is not None:
            kind, payload = _resolve_fill_from_xml(bg_pr, holder.part, theme)
            if kind == "solid":
                canvas.paste(payload, [0, 0, w, h])
                return payload
            if kind == "gradient":
                _draw_linear_gradient(canvas, (0, 0, w, h), payload[0], payload[1], vertical=True)
                return payload[0]
            if kind == "image":
                bg_img = payload.resize((w, h), Image.Resampling.LANCZOS).convert("RGB")
                canvas.paste(bg_img, (0, 0))
                return (245, 245, 248)
        bg_ref = bg.find("p:bgRef", _NS)
        if bg_ref is not None:
            rgb = _resolve_xml_color(bg_ref, theme)
            if rgb is not None:
                canvas.paste(rgb, [0, 0, w, h])
                return rgb
    return (255, 255, 255)


def _draw_pptx_text_frame(
    draw: ImageDraw.ImageDraw,
    tf: Any,
    box: Tuple[int, int, int, int],
    px_per_emu_x: float,
    px_per_emu_y: float,
    theme: Dict[str, str],
    default_fg: Tuple[int, int, int],
    default_pt: float = 18.0,
) -> None:
    x0, y0, x1, y1 = box
    pad_l = max(6, int((getattr(tf, "margin_left", 91440) or 91440) * px_per_emu_x))
    pad_r = max(6, int((getattr(tf, "margin_right", 91440) or 91440) * px_per_emu_x))
    pad_t = max(4, int((getattr(tf, "margin_top", 45720) or 45720) * px_per_emu_y))
    pad_b = max(4, int((getattr(tf, "margin_bottom", 45720) or 45720) * px_per_emu_y))

    inner_x = x0 + pad_l
    inner_w = max(20, (x1 - x0) - pad_l - pad_r)
    inner_h = max(16, (y1 - y0) - pad_t - pad_b)
    px_per_pt = (12700.0 * px_per_emu_y)  # 1 pt = 12700 EMU

    laid_out: List[Tuple[str, Any, Tuple[int, int, int], str, int]] = []
    total_h = 0

    for para in tf.paragraphs:
        raw_text = (para.text or "").replace("\x0b", "\n")
        if not raw_text.strip():
            total_h += int(max(10, default_pt * px_per_pt * 0.55))
            laid_out.append(("", _get_font(12, False), default_fg, "left", int(max(10, default_pt * px_per_pt * 0.55))))
            continue

        # Determine dominant style from first non-empty run or paragraph defRPr
        pt_size = default_pt
        is_bold = False
        fg = default_fg

        first_run = next((r for r in para.runs if (r.text or "").strip()), None)
        if first_run is not None:
            if first_run.font.size is not None:
                pt_size = float(first_run.font.size.pt)
            if first_run.font.bold is not None:
                is_bold = bool(first_run.font.bold)
            r_pr = first_run._r.find("a:rPr", _NS)
            if r_pr is not None:
                s_fill = r_pr.find("a:solidFill", _NS)
                c = _resolve_xml_color(s_fill, theme) if s_fill is not None else None
                if c is not None:
                    fg = c
        else:
            if para.font.size is not None:
                pt_size = float(para.font.size.pt)
            if para.font.bold is not None:
                is_bold = bool(para.font.bold)

        p_align = "left"
        if PP_ALIGN is not None:
            if para.alignment == PP_ALIGN.CENTER:
                p_align = "center"
            elif para.alignment == PP_ALIGN.RIGHT:
                p_align = "right"

        # Detect explicit bullets
        p_pr = para._p.find("a:pPr", _NS)
        has_bullet = p_pr is not None and (
            p_pr.find("a:buChar", _NS) is not None or p_pr.find("a:buAutoNum", _NS) is not None
        )
        prefix = "• " if has_bullet else ""
        font_px = max(11, min(96, int(round(pt_size * px_per_pt))))
        font = _get_font(font_px, is_bold)
        line_h = int(round(font_px * 1.28))

        wrapped = _wrap_text(draw, prefix + raw_text.strip(), font, inner_w)
        for ln in wrapped:
            laid_out.append((ln, font, fg, p_align, line_h))
            total_h += line_h
        total_h += max(3, int(font_px * 0.22))

    # Vertical anchor alignment
    start_y = y0 + pad_t
    if MSO_ANCHOR is not None:
        anchor = getattr(tf, "vertical_anchor", None)
        if anchor == MSO_ANCHOR.MIDDLE and total_h < inner_h:
            start_y = y0 + pad_t + (inner_h - total_h) // 2
        elif anchor == MSO_ANCHOR.BOTTOM and total_h < inner_h:
            start_y = y1 - pad_b - total_h

    cy = start_y
    for ln, font, fg, p_align, line_h in laid_out:
        if cy + line_h * 0.4 > y1:
            break
        if ln:
            lw = _text_width(draw, ln, font)
            if p_align == "center":
                tx = inner_x + max(0, (inner_w - lw) // 2)
            elif p_align == "right":
                tx = inner_x + max(0, inner_w - lw)
            else:
                tx = inner_x
            draw.text((tx, cy), ln, fill=fg, font=font)
        cy += line_h


def _render_pptx_shape(
    canvas: Image.Image,
    draw: ImageDraw.ImageDraw,
    shape: Any,
    part: Any,
    tx_fn: Any,
    px_per_emu_x: float,
    px_per_emu_y: float,
    theme: Dict[str, str],
    slide_bg_rgb: Tuple[int, int, int],
) -> None:
    # Recursive GroupShape coordinate mapping (chOff / chExt -> off / ext)
    if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
        grp_sp_pr = shape._element.find("p:grpSpPr", _NS)
        xfrm = grp_sp_pr.find("a:xfrm", _NS) if grp_sp_pr is not None else None
        if xfrm is not None:
            off = xfrm.find("a:off", _NS)
            ext = xfrm.find("a:ext", _NS)
            ch_off = xfrm.find("a:chOff", _NS)
            ch_ext = xfrm.find("a:chExt", _NS)
            if all(el is not None for el in (off, ext, ch_off, ch_ext)):
                gx, gy = int(off.attrib.get("x", 0)), int(off.attrib.get("y", 0))
                gw, gh = max(1, int(ext.attrib.get("cx", 1))), max(1, int(ext.attrib.get("cy", 1)))
                cx0, cy0 = int(ch_off.attrib.get("x", 0)), int(ch_off.attrib.get("y", 0))
                cw, ch = max(1, int(ch_ext.attrib.get("cx", 1))), max(1, int(ch_ext.attrib.get("cy", 1)))

                def child_tx(l: int, t: int, w: int, h: int) -> Tuple[int, int, int, int]:
                    ml = gx + (l - cx0) * gw / cw
                    mt = gy + (t - cy0) * gh / ch
                    mw = w * gw / cw
                    mh = h * gh / ch
                    return tx_fn(ml, mt, mw, mh)

                for child in shape.shapes:
                    _render_pptx_shape(
                        canvas, draw, child, part, child_tx,
                        px_per_emu_x * (gw / cw), px_per_emu_y * (gh / ch), theme, slide_bg_rgb
                    )
                return
        for child in shape.shapes:
            _render_pptx_shape(canvas, draw, child, part, tx_fn, px_per_emu_x, px_per_emu_y, theme, slide_bg_rgb)
        return

    left = int(getattr(shape, "left", 0) or 0)
    top = int(getattr(shape, "top", 0) or 0)
    width = int(getattr(shape, "width", 0) or 0)
    height = int(getattr(shape, "height", 0) or 0)
    if width <= 0 or height <= 0:
        return

    x0, y0, x1, y1 = tx_fn(left, top, width, height)
    bw, bh = max(1, x1 - x0), max(1, y1 - y0)

    # 1. Picture shape (exact EMU placement + alpha + rotation)
    if shape.shape_type == MSO_SHAPE_TYPE.PICTURE:
        try:
            pic = Image.open(io.BytesIO(shape.image.blob)).convert("RGBA")
            pic = pic.resize((bw, bh), Image.Resampling.LANCZOS)
            rot = float(getattr(shape, "rotation", 0) or 0)
            if abs(rot) > 0.5:
                pic = pic.rotate(-rot, expand=True, resample=Image.Resampling.BICUBIC)
                px = x0 + (bw - pic.width) // 2
                py = y0 + (bh - pic.height) // 2
                canvas.paste(pic, (px, py), pic)
            else:
                canvas.paste(pic, (x0, y0), pic)
        except Exception:
            pass
        return

    # 2. Table shape at exact bounding box with merged cells & cell fills
    if getattr(shape, "has_table", False):
        tbl = shape.table
        col_ws = [int(c.width or 1) for c in tbl.columns]
        row_hs = [int(r.height or 1) for r in tbl.rows]
        tot_cw = max(1, sum(col_ws))
        tot_rh = max(1, sum(row_hs))
        col_xs = [x0]
        for cw in col_ws:
            col_xs.append(col_xs[-1] + int(round(bw * cw / tot_cw)))
        col_xs[-1] = x1
        row_ys = [y0]
        for rh in row_hs:
            row_ys.append(row_ys[-1] + int(round(bh * rh / tot_rh)))
        row_ys[-1] = y1

        for r_idx, row in enumerate(tbl.rows):
            for c_idx, cell in enumerate(row.cells):
                if getattr(cell, "is_spanned", False):
                    continue
                span_w = max(1, int(getattr(cell, "span_width", 1) or 1))
                span_h = max(1, int(getattr(cell, "span_height", 1) or 1))
                cx0 = col_xs[c_idx]
                cy0 = row_ys[r_idx]
                cx1 = col_xs[min(len(col_xs) - 1, c_idx + span_w)]
                cy1 = row_ys[min(len(row_ys) - 1, r_idx + span_h)]

                tc_pr = cell._tc.find("a:tcPr", _NS)
                f_kind, f_val = _resolve_fill_from_xml(tc_pr, part, theme)
                if f_kind == "solid":
                    c_bg = f_val
                else:
                    c_bg = _hex_to_rgb(theme.get("accent1", "4472C4")) if r_idx == 0 else ((246, 248, 252) if r_idx % 2 == 1 else (255, 255, 255))
                draw.rectangle([cx0, cy0, cx1, cy1], fill=c_bg, outline=(200, 208, 222), width=1)

                lum = 0.299 * c_bg[0] + 0.587 * c_bg[1] + 0.114 * c_bg[2]
                cell_fg = (255, 255, 255) if lum < 135 else (20, 28, 42)
                _draw_pptx_text_frame(
                    draw, cell.text_frame, (cx0, cy0, cx1, cy1),
                    px_per_emu_x, px_per_emu_y, theme, cell_fg, default_pt=13.0
                )
        return

    # 3. Shape geometry fill & outline (AutoShape / TextBox / Placeholder / Line)
    sp_pr = shape._element.find("p:spPr", _NS)
    fill_kind, fill_val = _resolve_fill_from_xml(sp_pr, part, theme)
    ln_el = sp_pr.find("a:ln", _NS) if sp_pr is not None else None
    stroke_rgb = None
    stroke_w = 1
    if ln_el is not None and ln_el.find("a:noFill", _NS) is None:
        s_fill = ln_el.find("a:solidFill", _NS)
        if s_fill is not None:
            stroke_rgb = _resolve_xml_color(s_fill, theme)
        w_emu = int(ln_el.attrib.get("w", 12700))
        stroke_w = max(1, min(8, int(round(w_emu * px_per_emu_x))))

    # Check style fallback (p:style/a:fillRef & a:lnRef) for themed AutoShapes
    style_el = shape._element.find("p:style", _NS)
    if fill_kind is None and style_el is not None:
        fill_ref = style_el.find("a:fillRef", _NS)
        if fill_ref is not None and int(fill_ref.attrib.get("idx", "0")) > 0:
            ref_rgb = _resolve_xml_color(fill_ref, theme)
            if ref_rgb is not None:
                fill_kind, fill_val = ("solid", ref_rgb)
    if stroke_rgb is None and style_el is not None:
        ln_ref = style_el.find("a:lnRef", _NS)
        if ln_ref is not None and int(ln_ref.attrib.get("idx", "0")) > 0:
            stroke_rgb = _resolve_xml_color(ln_ref, theme)

    shape_bg_rgb = slide_bg_rgb
    prst_geom = sp_pr.find("a:prstGeom", _NS) if sp_pr is not None else None
    prst = prst_geom.attrib.get("prst", "rect") if prst_geom is not None else "rect"

    if prst in ("line", "straightConnector1", "bentConnector3") or shape.shape_type == MSO_SHAPE_TYPE.LINE:
        draw.line([(x0, y0), (x1, y1)], fill=stroke_rgb or (100, 116, 139), width=max(2, stroke_w))
    elif fill_kind == "image" and fill_val is not None:
        im = fill_val.resize((bw, bh), Image.Resampling.LANCZOS)
        canvas.paste(im, (x0, y0), im)
    elif fill_kind == "gradient" and fill_val is not None:
        _draw_linear_gradient(canvas, (x0, y0, x1, y1), fill_val[0], fill_val[1], vertical=True)
        shape_bg_rgb = fill_val[0]
        if stroke_rgb is not None:
            draw.rectangle([x0, y0, x1, y1], outline=stroke_rgb, width=stroke_w)
    elif fill_kind == "solid" or stroke_rgb is not None:
        solid_rgb = fill_val if fill_kind == "solid" else None
        if solid_rgb is not None:
            shape_bg_rgb = solid_rgb
        if prst == "ellipse":
            draw.ellipse([x0, y0, x1, y1], fill=solid_rgb, outline=stroke_rgb, width=stroke_w)
        elif prst in ("roundRect", "snip1Rect", "round1Rect", "round2SameRect"):
            rad = max(4, min(28, min(bw, bh) // 6))
            draw.rounded_rectangle([x0, y0, x1, y1], radius=rad, fill=solid_rgb, outline=stroke_rgb, width=stroke_w)
        elif prst == "diamond":
            mx, my = (x0 + x1) // 2, (y0 + y1) // 2
            draw.polygon([(mx, y0), (x1, my), (mx, y1), (x0, my)], fill=solid_rgb, outline=stroke_rgb)
        elif prst in ("triangle", "rtTriangle"):
            pts = [(x0, y0), (x1, y1), (x0, y1)] if prst == "rtTriangle" else [((x0 + x1) // 2, y0), (x1, y1), (x0, y1)]
            draw.polygon(pts, fill=solid_rgb, outline=stroke_rgb)
        elif prst == "rightArrow":
            head_x = x0 + int(bw * 0.65)
            bar_t = y0 + int(bh * 0.25)
            bar_b = y1 - int(bh * 0.25)
            pts = [(x0, bar_t), (head_x, bar_t), (head_x, y0), (x1, (y0 + y1) // 2), (head_x, y1), (head_x, bar_b), (x0, bar_b)]
            draw.polygon(pts, fill=solid_rgb, outline=stroke_rgb)
        else:
            draw.rectangle([x0, y0, x1, y1], fill=solid_rgb, outline=stroke_rgb, width=stroke_w)

    # 4. Rich Text Frame inside shape
    if getattr(shape, "has_text_frame", False) and (shape.text_frame.text or "").strip():
        lum = 0.299 * shape_bg_rgb[0] + 0.587 * shape_bg_rgb[1] + 0.114 * shape_bg_rgb[2]
        default_fg = (255, 255, 255) if lum < 130 else _hex_to_rgb(theme.get("tx1", "111827"))
        is_title_ph = False
        try:
            is_title_ph = shape.is_placeholder and shape.placeholder_format.idx in (0, 10)
        except Exception:
            pass
        _draw_pptx_text_frame(
            draw,
            shape.text_frame,
            (x0, y0, x1, y1),
            px_per_emu_x,
            px_per_emu_y,
            theme,
            default_fg,
            default_pt=32.0 if is_title_ph else 18.0,
        )


def _render_ppt_pages(
    file_path: str,
    ppt_data: Dict[str, Any],
    width: int = 1280,
    max_pages: int = 30,
) -> List[Tuple[str, Image.Image]]:
    ext = Path(file_path).suffix.lower()
    if ext == ".pptx" and Presentation is not None:
        prs = Presentation(file_path)
        sw_emu = int(prs.slide_width or 12192000)
        sh_emu = int(prs.slide_height or 6858000)
        canvas_w = width
        canvas_h = max(360, int(round(canvas_w * (sh_emu / max(1, sw_emu)))))
        sx = canvas_w / max(1, sw_emu)
        sy = canvas_h / max(1, sh_emu)
        theme = _extract_pptx_theme_colors(prs)

        def base_tx(l: float, t: float, w: float, h: float) -> Tuple[int, int, int, int]:
            return (int(round(l * sx)), int(round(t * sy)), int(round((l + w) * sx)), int(round((t + h) * sy)))

        pages: List[Tuple[str, Image.Image]] = []
        for idx, slide in enumerate(list(prs.slides)[:max_pages]):
            img = Image.new("RGB", (canvas_w, canvas_h), (255, 255, 255))
            draw = ImageDraw.Draw(img)
            bg_rgb = _paint_slide_background(img, slide, theme)

            # Render non-placeholder decorative shapes from slide master & layout first
            for bg_owner in (getattr(getattr(slide, "slide_layout", None), "slide_master", None), getattr(slide, "slide_layout", None)):
                if bg_owner is None:
                    continue
                for sh in bg_owner.shapes:
                    if getattr(sh, "is_placeholder", False):
                        continue
                    try:
                        _render_pptx_shape(img, draw, sh, bg_owner.part, base_tx, sx, sy, theme, bg_rgb)
                    except Exception:
                        continue

            # Render slide shapes in exact Z-order
            for sh in slide.shapes:
                try:
                    _render_pptx_shape(img, draw, sh, slide.part, base_tx, sx, sy, theme, bg_rgb)
                except Exception:
                    continue

            pages.append((f"Slide {idx + 1}", img))
        if pages:
            return pages

    # Legacy .ppt clean visual fallback
    slide_h = int(width * 9 / 16)
    font_badge = _get_font(18, True)
    font_title = _get_font(36, True)
    font_body = _get_font(24, False)
    pages_fb: List[Tuple[str, Image.Image]] = []
    for idx, sl in enumerate(ppt_data.get("slides", [])[:max_pages]):
        img = Image.new("RGB", (width, slide_h), (250, 251, 253))
        d = ImageDraw.Draw(img)
        d.rectangle([0, 0, width, 114], fill=(24, 34, 54))
        d.rectangle([0, 114, width, 119], fill=(37, 99, 235))
        d.rounded_rectangle([48, 22, 152, 50], radius=6, fill=(37, 99, 235))
        d.text((62, 25), f"SLIDE {idx + 1}", fill=(255, 255, 255), font=font_badge)
        title = str(sl.get("title") or f"Slide {idx + 1}")
        d.text((48, 60), _wrap_text(d, title, font_title, width - 96)[0], fill=(255, 255, 255), font=font_title)
        y = 152
        for block in sl.get("texts", []):
            for ln in _wrap_text(d, f"• {block}", font_body, width - 112):
                if y + 36 > slide_h - 36:
                    break
                d.text((56, y), ln, fill=(30, 41, 59), font=font_body)
                y += 36
            y += 8
        pages_fb.append((f"Slide {idx + 1}", img))
    return pages_fb


# =============================================================================
# Faithful Ordered Word (.docx / .doc) Renderer
# =============================================================================

def _render_word_pages(
    file_path: str,
    word_data: Dict[str, Any],
    width: int = 1080,
    max_pages: int = 30,
) -> List[Tuple[str, Image.Image]]:
    page_h = int(width * 1.414)
    margin_x = 76
    margin_top = 86
    margin_bottom = 78
    content_w = width - margin_x * 2

    font_header = _get_font(18, False)
    font_h1 = _get_font(34, True)
    font_h2 = _get_font(27, True)
    font_h3 = _get_font(23, True)
    font_body = _get_font(22, False)
    font_body_bold = _get_font(22, True)
    font_cell = _get_font(18, False)
    font_cell_bold = _get_font(18, True)

    doc_name = Path(file_path).name
    pages: List[Image.Image] = []

    def new_page() -> Tuple[Image.Image, ImageDraw.ImageDraw, int]:
        img = Image.new("RGB", (width, page_h), (255, 255, 255))
        d = ImageDraw.Draw(img)
        page_num = len(pages) + 1
        d.text((margin_x, 34), doc_name[:56], fill=(130, 140, 158), font=font_header)
        p_lbl = f"Page {page_num}"
        pw = _text_width(d, p_lbl, font_header)
        d.text((width - margin_x - pw, 34), p_lbl, fill=(130, 140, 158), font=font_header)
        d.line([(margin_x, 64), (width - margin_x, 64)], fill=(230, 235, 242), width=2)
        pages.append(img)
        return img, d, margin_top

    img, draw, y = new_page()
    ext = Path(file_path).suffix.lower()

    if ext == ".docx" and docx is not None:
        doc = docx.Document(file_path)
        para_map = {p._element: p for p in doc.paragraphs}
        tbl_map = {t._element: t for t in doc.tables}

        for child in doc.element.body:
            if len(pages) >= max_pages and y > page_h - margin_bottom - 40:
                break

            if child in para_map:
                p = para_map[child]
                # Render inline images embedded inside this paragraph in exact reading order
                for blip in child.findall(".//a:blip", _NS):
                    r_id = blip.attrib.get(f"{{{_NS['r']}}}embed")
                    if r_id and r_id in doc.part.rels:
                        try:
                            blob = doc.part.rels[r_id].target_part.blob
                            em = Image.open(io.BytesIO(blob)).convert("RGBA")
                            max_h = int(page_h * 0.45)
                            scale = min(1.0, content_w / max(1, em.width), max_h / max(1, em.height))
                            tw, th = max(1, int(em.width * scale)), max(1, int(em.height * scale))
                            if y + th + 16 > page_h - margin_bottom:
                                if len(pages) >= max_pages:
                                    break
                                img, draw, y = new_page()
                            resized = em.resize((tw, th), Image.Resampling.LANCZOS)
                            img.paste(resized, (margin_x + (content_w - tw) // 2, y), resized)
                            y += th + 16
                        except Exception:
                            pass

                text = (p.text or "").strip()
                if not text:
                    continue
                style = str(getattr(getattr(p, "style", None), "name", None) or "Normal")
                first_run = next((r for r in p.runs if (r.text or "").strip()), None)
                run_bold = bool(first_run and first_run.bold)
                run_rgb = (36, 42, 54)
                if first_run and first_run.font.color and first_run.font.color.rgb:
                    run_rgb = _hex_to_rgb(str(first_run.font.color.rgb))

                if "Heading 1" in style or style == "Title":
                    f, line_h, color, gap_before, gap_after = font_h1, 46, (15, 23, 42), 14, 12
                elif "Heading 2" in style:
                    f, line_h, color, gap_before, gap_after = font_h2, 38, (24, 34, 54), 12, 10
                elif "Heading" in style:
                    f, line_h, color, gap_before, gap_after = font_h3, 33, (38, 50, 74), 10, 8
                else:
                    f = font_body_bold if run_bold else font_body
                    line_h, color, gap_before, gap_after = 33, run_rgb, 2, 10

                align = str(p.alignment or "").upper()
                y += gap_before
                for ln in _wrap_text(draw, text, f, content_w):
                    if y + line_h > page_h - margin_bottom:
                        if len(pages) >= max_pages:
                            break
                        img, draw, y = new_page()
                    lw = _text_width(draw, ln, f)
                    tx = (
                        margin_x + max(0, (content_w - lw) // 2)
                        if "CENTER" in align
                        else margin_x + max(0, content_w - lw)
                        if "RIGHT" in align
                        else margin_x
                    )
                    draw.text((tx, y), ln, fill=color, font=f)
                    y += line_h
                y += gap_after

            elif child in tbl_map:
                tbl = tbl_map[child]
                rows = [[(c.text or "").strip().replace("\n", " ") for c in row.cells[:18]] for row in tbl.rows[:60]]
                if not rows:
                    continue
                col_count = max(1, max(len(r) for r in rows))
                col_w = max(72, content_w // col_count)
                y += 10
                for r_idx, row in enumerate(rows):
                    cell_font = font_cell_bold if r_idx == 0 else font_cell
                    row_lines = [
                        _wrap_text(draw, str(row[c] if c < len(row) else ""), cell_font, col_w - 14)[:4]
                        for c in range(col_count)
                    ]
                    row_h = max(34, max(len(ls) for ls in row_lines) * 24 + 12)
                    if y + row_h > page_h - margin_bottom:
                        if len(pages) >= max_pages:
                            break
                        img, draw, y = new_page()
                    bg = (238, 243, 250) if r_idx == 0 else ((250, 251, 254) if r_idx % 2 == 1 else (255, 255, 255))
                    for c in range(col_count):
                        cx = margin_x + c * col_w
                        draw.rectangle([cx, y, cx + col_w, y + row_h], fill=bg, outline=(203, 213, 225), width=1)
                        cy = y + 6
                        for ln in row_lines[c]:
                            draw.text((cx + 7, cy), ln, fill=(24, 32, 46), font=cell_font)
                            cy += 24
                    y += row_h
                y += 14

        return [(f"Page {i + 1}", pg) for i, pg in enumerate(pages)]

    # Legacy .doc fallback
    for p in word_data.get("paragraphs", []):
        if len(pages) >= max_pages and y > page_h - margin_bottom - 40:
            break
        text = str(p.get("text", "")).strip()
        if not text:
            continue
        for ln in _wrap_text(draw, text, font_body, content_w):
            if y + 33 > page_h - margin_bottom:
                if len(pages) >= max_pages:
                    break
                img, draw, y = new_page()
            draw.text((margin_x, y), ln, fill=(36, 42, 54), font=font_body)
            y += 33
        y += 10
    return [(f"Page {i + 1}", pg) for i, pg in enumerate(pages)]


# =============================================================================
# Univer-Inspired Styled Excel Renderer (Merges, Fills, Borders, Widths, Fonts)
# =============================================================================

def _col_letter(idx: int) -> str:
    res = ""
    n = idx + 1
    while n > 0:
        n, rem = divmod(n - 1, 26)
        res = chr(65 + rem) + res
    return res


def _render_excel_pages(
    file_path: str,
    excel_data: Dict[str, Any],
    width: int = 1280,
    max_pages: int = 30,
) -> List[Tuple[str, Image.Image]]:
    font_title = _get_font(22, True)
    font_col = _get_font(16, True)
    doc_name = Path(file_path).name
    pages: List[Tuple[str, Image.Image]] = []
    rows_per_page = 32
    gutter_w = 54
    margin = 32

    for sh in excel_data.get("sheets", []):
        if len(pages) >= max_pages:
            break
        sheet_name = str(sh.get("name", "Sheet"))
        styled_rows = sh.get("styledRows") or [[{"v": c} for c in r] for r in (sh.get("rows") or [[""]])]
        merges = sh.get("merges") or []
        num_cols = max(1, min(18, max((len(r) for r in styled_rows), default=1)))
        col_widths = list(sh.get("colWidths") or [115] * num_cols)[:num_cols]
        while len(col_widths) < num_cols:
            col_widths.append(115)

        avail_w = width - margin * 2 - gutter_w
        tot_w = sum(col_widths)
        if tot_w > avail_w:
            sc = avail_w / tot_w
            col_widths = [max(56, int(round(w * sc))) for w in col_widths]

        canvas_w = max(width, margin * 2 + gutter_w + sum(col_widths))
        row_heights_all = list(sh.get("rowHeights") or [32] * len(styled_rows))

        # Build merge lookup tables
        merge_origin: Dict[Tuple[int, int], Tuple[int, int]] = {}
        merge_covered: set[Tuple[int, int]] = set()
        for mg in merges:
            r1, c1, r2, c2 = mg["r1"], mg["c1"], mg["r2"], min(mg["c2"], num_cols - 1)
            merge_origin[(r1, c1)] = (r2, c2)
            for rr in range(r1, r2 + 1):
                for cc in range(c1, c2 + 1):
                    if (rr, cc) != (r1, c1):
                        merge_covered.add((rr, cc))

        total_rows = max(1, len(styled_rows))
        for start_r in range(0, total_rows, rows_per_page):
            if len(pages) >= max_pages:
                break
            end_r = min(total_rows, start_r + rows_per_page)
            chunk_hs = [
                max(30, int(row_heights_all[r] if r < len(row_heights_all) else 32))
                for r in range(start_r, end_r)
            ]
            canvas_h = margin * 2 + 52 + 32 + sum(chunk_hs) + 12
            img = Image.new("RGB", (canvas_w, canvas_h), (255, 255, 255))
            d = ImageDraw.Draw(img)

            # Title strip
            d.rounded_rectangle([margin, margin, canvas_w - margin, margin + 42], radius=8, fill=(241, 245, 249))
            d.text((margin + 14, margin + 9), f"{doc_name}  ·  {sheet_name}  (Rows {start_r + 1}–{end_r})"[:96], fill=(15, 23, 42), font=font_title)

            y = margin + 52
            col_xs = [margin + gutter_w]
            for cw in col_widths:
                col_xs.append(col_xs[-1] + cw)

            # Column letters header
            d.rectangle([margin, y, margin + gutter_w, y + 32], fill=(226, 232, 240), outline=(196, 206, 220))
            for c in range(num_cols):
                d.rectangle([col_xs[c], y, col_xs[c + 1], y + 32], fill=(226, 232, 240), outline=(196, 206, 220))
                lbl = _col_letter(c)
                lw = _text_width(d, lbl, font_col)
                d.text((col_xs[c] + (col_widths[c] - lw) // 2, y + 6), lbl, fill=(51, 65, 85), font=font_col)
            y += 32

            row_ys = [y]
            for rh in chunk_hs:
                row_ys.append(row_ys[-1] + rh)

            # Draw row gutters first
            for offset in range(end_r - start_r):
                abs_r = start_r + offset
                ry0, ry1 = row_ys[offset], row_ys[offset + 1]
                d.rectangle([margin, ry0, margin + gutter_w, ry1], fill=(241, 245, 249), outline=(210, 218, 228))
                rnum = str(abs_r + 1)
                rw = _text_width(d, rnum, font_col)
                d.text((margin + (gutter_w - rw) // 2, ry0 + max(4, (ry1 - ry0 - 18) // 2)), rnum, fill=(100, 116, 139), font=font_col)

            # Draw cells (respecting merged spans, fills, borders, fonts, alignment)
            for offset in range(end_r - start_r):
                abs_r = start_r + offset
                row_data = styled_rows[abs_r]
                for c in range(num_cols):
                    if (abs_r, c) in merge_covered:
                        continue
                    cell = row_data[c] if c < len(row_data) else {"v": ""}
                    span_r2, span_c2 = merge_origin.get((abs_r, c), (abs_r, c))
                    clamped_r2 = min(span_r2, end_r - 1)
                    clamped_c2 = min(span_c2, num_cols - 1)

                    cx0, cy0 = col_xs[c], row_ys[offset]
                    cx1, cy1 = col_xs[clamped_c2 + 1], row_ys[clamped_r2 - start_r + 1]

                    bg = _hex_to_rgb(cell["bg"]) if cell.get("bg") else ((248, 250, 252) if offset % 2 == 1 else (255, 255, 255))
                    fg = _hex_to_rgb(cell["fg"]) if cell.get("fg") else (15, 23, 42)
                    f_sz = max(13, min(26, int(round(float(cell.get("fontSize") or 11) * 1.45))))
                    f_use = _get_font(f_sz, bool(cell.get("bold")))

                    d.rectangle([cx0, cy0, cx1, cy1], fill=bg, outline=(214, 222, 232), width=1)

                    # Explicit Excel borders
                    bd = cell.get("border") or {}
                    if bd.get("t"):
                        d.line([(cx0, cy0), (cx1, cy0)], fill=_hex_to_rgb(bd["t"]), width=2)
                    if bd.get("b"):
                        d.line([(cx0, cy1), (cx1, cy1)], fill=_hex_to_rgb(bd["b"]), width=2)
                    if bd.get("l"):
                        d.line([(cx0, cy0), (cx0, cy1)], fill=_hex_to_rgb(bd["l"]), width=2)
                    if bd.get("r"):
                        d.line([(cx1, cy0), (cx1, cy1)], fill=_hex_to_rgb(bd["r"]), width=2)

                    raw_val = str(cell.get("v") or "").replace("\n", " ")
                    if raw_val:
                        max_tw = max(12, (cx1 - cx0) - 12)
                        disp = raw_val
                        while disp and _text_width(d, disp, f_use) > max_tw:
                            disp = disp[:-1]
                        if disp != raw_val and len(disp) > 1:
                            disp = disp[:-1] + "…"
                        tw = _text_width(d, disp, f_use)
                        al = cell.get("align", "left")
                        tx = cx0 + (cx1 - cx0 - tw) // 2 if al == "center" else (cx1 - tw - 6 if al == "right" else cx0 + 6)
                        ty = cy0 + max(3, ((cy1 - cy0) - f_sz - 2) // 2)
                        d.text((tx, ty), disp, fill=fg, font=f_use)

            part_lbl = sheet_name if total_rows <= rows_per_page else f"{sheet_name} ({start_r // rows_per_page + 1})"
            pages.append((part_lbl, img))

    return pages


def _stitch_long_screenshot(page_images: List[Image.Image], max_total_height: int = 24000) -> Image.Image:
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

    canvas = Image.new("RGB", (out_w, total_h), (236, 240, 247))
    draw = ImageDraw.Draw(canvas)
    y = pad
    for im in included:
        x = pad + (max_w - im.width) // 2
        draw.rectangle([x - 1, y - 1, x + im.width, y + im.height], outline=(203, 213, 225), width=1)
        canvas.paste(im, (x, y))
        y += im.height + gap
    return canvas


# =============================================================================
# Public Read-Only Worker Entrypoints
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
    security_limits.validate_file_size(abs_path, security_limits.MAX_OFFICE_FILE_BYTES, "Office document")
    if ext in (".docx", ".xlsx", ".pptx"):
        security_limits.validate_zip_archive(abs_path)

    category = (
        "word"
        if ext in (".doc", ".docx")
        else "excel"
        if ext in (".xls", ".xlsx")
        else "powerpoint"
    )
    legacy = ext in (".doc", ".xls", ".ppt")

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
        h = hashlib.md5(f"v2:{abs_path}:{os.path.getmtime(abs_path)}".encode("utf-8")).hexdigest()[:12]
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
    tag = hashlib.md5(f"v2:{abs_path}:{os.path.getmtime(abs_path)}".encode("utf-8")).hexdigest()[:8]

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


def create_sample_office_docs(output_dir: str) -> Dict[str, str]:
    """Utility for automated testing: create styled sample .docx, .xlsx, and .pptx files."""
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
        from openpyxl.styles import Alignment, Font, PatternFill  # type: ignore

        x_path = os.path.join(output_dir, "sample_assets.xlsx")
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "Assets"
        ws.merge_cells("A1:D1")
        ws["A1"] = "Aritsia Art Production Sheet"
        ws["A1"].font = Font(bold=True, size=14, color="FFFFFF")
        ws["A1"].fill = PatternFill("solid", fgColor="2563EB")
        ws["A1"].alignment = Alignment(horizontal="center", vertical="center")
        ws.row_dimensions[1].height = 30
        ws.append(["ID", "Asset Name", "Resolution", "Status"])
        for c in range(1, 5):
            ws.cell(row=2, column=c).font = Font(bold=True)
            ws.cell(row=2, column=c).fill = PatternFill("solid", fgColor="DBEAFE")
        ws.append(["A01", "Hero_Idle", "1024x1024", "Done"])
        ws.append(["A02", "Boss_Aura", "1536x1024", "WIP"])
        ws.column_dimensions["B"].width = 24
        wb.save(x_path)
        wb.close()
        out["xlsx"] = x_path

    if Presentation is not None:
        from pptx.dml.color import RGBColor  # type: ignore

        p_path = os.path.join(output_dir, "sample_pitch.pptx")
        prs = Presentation()
        prs.slide_width = Inches(13.333)
        prs.slide_height = Inches(7.5)
        blank = prs.slide_layouts[6] if len(prs.slide_layouts) > 6 else prs.slide_layouts[0]
        s1 = prs.slides.add_slide(blank)
        s1.background.fill.solid()
        s1.background.fill.fore_color.rgb = RGBColor(15, 23, 42)

        card = s1.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(0.8), Inches(1.2), Inches(6.2), Inches(4.8))
        card.fill.solid()
        card.fill.fore_color.rgb = RGBColor(37, 99, 235)
        card.text_frame.text = "Aritsia 美术管线方案\n保留完整幻灯片真实坐标与视觉布局"

        # Add an embedded PNG right beside the card to test exact image placement
        img_buf = io.BytesIO()
        Image.new("RGBA", (120, 120), (56, 189, 248, 255)).save(img_buf, "PNG")
        img_buf.seek(0)
        s1.shapes.add_picture(img_buf, Inches(7.8), Inches(1.4), Inches(4.2), Inches(4.2))
        s1.notes_slide.notes_text_frame.text = "内部评审演示页"
        prs.save(p_path)
        out["pptx"] = p_path

    return out
