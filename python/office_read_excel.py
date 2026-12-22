"""Read bounded spreadsheet scenes and their formatted cell values from XLS and XLSX."""

from __future__ import annotations

import colorsys
import datetime
from typing import Any, Dict, List, Optional, Tuple

from office_drawing import hex_to_rgb

try:
    import openpyxl  # type: ignore
except ImportError:
    openpyxl = None  # type: ignore

try:
    import xlrd  # type: ignore
except ImportError:
    xlrd = None  # type: ignore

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


def _rgb_to_hex(rgb: Tuple[int, int, int]) -> str:
    return f"#{rgb[0]:02x}{rgb[1]:02x}{rgb[2]:02x}"


def _apply_excel_tint(hex_rgb: str, tint: float) -> str:
    rgb = hex_to_rgb(hex_rgb)
    hue, lightness, saturation = colorsys.rgb_to_hls(rgb[0] / 255.0, rgb[1] / 255.0, rgb[2] / 255.0)
    if tint < 0:
        lightness = lightness * (1.0 + tint)
    elif tint > 0:
        lightness = lightness * (1.0 - tint) + tint
    lightness = max(0.0, min(1.0, lightness))
    r, g, b = colorsys.hls_to_rgb(hue, lightness, saturation)
    return _rgb_to_hex((int(round(r * 255)), int(round(g * 255)), int(round(b * 255))))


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


def _parse_xls(file_path: str) -> Dict[str, Any]:
    sheets: List[Dict[str, Any]] = []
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


def _styled_cell(cell: Any, txt: str) -> Dict[str, Any]:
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
    return entry


def _read_worksheet(ws: Any) -> Dict[str, Any]:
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
            s_row.append(_styled_cell(cell, txt))
        rows.append(row_vals)
        styled_rows.append(s_row)

    return {
        "name": ws.title,
        "rows": rows,
        "styledRows": styled_rows,
        "merges": merges,
        "colWidths": col_widths,
        "rowHeights": row_heights,
        "maxRow": ws.max_row or 0,
        "maxCol": ws.max_column or 0,
    }


def parse_excel(file_path: str, ext: str) -> Dict[str, Any]:
    if ext == ".xls":
        return _parse_xls(file_path)

    if openpyxl is None:
        raise RuntimeError("openpyxl is not installed in Python runtime")

    wb = openpyxl.load_workbook(file_path, data_only=True)
    try:
        sheets = [_read_worksheet(wb[name]) for name in wb.sheetnames]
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


def summarize_excel(parsed: Dict[str, Any]) -> tuple[int, str]:
    parts: List[str] = []
    for sh in parsed.get("sheets", []):
        parts.append(f"## Sheet: {sh.get('name', 'Sheet')}")
        for row in sh.get("rows", [])[:80]:
            if any(cell.strip() for cell in row):
                parts.append(" | ".join(row))
    return len(parsed["sheets"]), "\n".join(parts).strip()
