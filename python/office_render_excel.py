"""Lay out and paint merged, styled spreadsheet cells as paginated images."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List, Tuple

from PIL import Image, ImageDraw

from office_drawing import get_font, hex_to_rgb, text_width


def _col_letter(idx: int) -> str:
    res = ""
    n = idx + 1
    while n > 0:
        n, rem = divmod(n - 1, 26)
        res = chr(65 + rem) + res
    return res


def render_excel_pages(
    file_path: str,
    excel_data: Dict[str, Any],
    width: int = 1280,
    max_pages: int = 30,
) -> List[Tuple[str, Image.Image]]:
    font_title = get_font(22, True)
    font_col = get_font(16, True)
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
                lw = text_width(d, lbl, font_col)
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
                rw = text_width(d, rnum, font_col)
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

                    bg = hex_to_rgb(cell["bg"]) if cell.get("bg") else ((248, 250, 252) if offset % 2 == 1 else (255, 255, 255))
                    fg = hex_to_rgb(cell["fg"]) if cell.get("fg") else (15, 23, 42)
                    f_sz = max(13, min(26, int(round(float(cell.get("fontSize") or 11) * 1.45))))
                    f_use = get_font(f_sz, bool(cell.get("bold")))

                    d.rectangle([cx0, cy0, cx1, cy1], fill=bg, outline=(214, 222, 232), width=1)

                    # Explicit Excel borders
                    bd = cell.get("border") or {}
                    if bd.get("t"):
                        d.line([(cx0, cy0), (cx1, cy0)], fill=hex_to_rgb(bd["t"]), width=2)
                    if bd.get("b"):
                        d.line([(cx0, cy1), (cx1, cy1)], fill=hex_to_rgb(bd["b"]), width=2)
                    if bd.get("l"):
                        d.line([(cx0, cy0), (cx0, cy1)], fill=hex_to_rgb(bd["l"]), width=2)
                    if bd.get("r"):
                        d.line([(cx1, cy0), (cx1, cy1)], fill=hex_to_rgb(bd["r"]), width=2)

                    raw_val = str(cell.get("v") or "").replace("\n", " ")
                    if raw_val:
                        max_tw = max(12, (cx1 - cx0) - 12)
                        disp = raw_val
                        while disp and text_width(d, disp, f_use) > max_tw:
                            disp = disp[:-1]
                        if disp != raw_val and len(disp) > 1:
                            disp = disp[:-1] + "…"
                        tw = text_width(d, disp, f_use)
                        al = cell.get("align", "left")
                        tx = cx0 + (cx1 - cx0 - tw) // 2 if al == "center" else (cx1 - tw - 6 if al == "right" else cx0 + 6)
                        ty = cy0 + max(3, ((cy1 - cy0) - f_sz - 2) // 2)
                        d.text((tx, ty), disp, fill=fg, font=f_use)

            part_lbl = sheet_name if total_rows <= rows_per_page else f"{sheet_name} ({start_r // rows_per_page + 1})"
            pages.append((part_lbl, img))

    return pages
