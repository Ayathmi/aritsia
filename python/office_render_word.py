"""Lay out Word paragraphs, tables and embedded images in document order."""

from __future__ import annotations

import io
from pathlib import Path
from typing import Any, Dict, List, Tuple

from PIL import Image, ImageDraw

from office_drawing import DRAWING_NS, get_font, hex_to_rgb, text_width, wrap_text


def render_word_pages(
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

    font_header = get_font(18, False)
    font_h1 = get_font(34, True)
    font_h2 = get_font(27, True)
    font_h3 = get_font(23, True)
    font_body = get_font(22, False)
    font_body_bold = get_font(22, True)
    font_cell = get_font(18, False)
    font_cell_bold = get_font(18, True)

    doc_name = Path(file_path).name
    pages: List[Image.Image] = []

    def new_page() -> Tuple[Image.Image, ImageDraw.ImageDraw, int]:
        img = Image.new("RGB", (width, page_h), (255, 255, 255))
        d = ImageDraw.Draw(img)
        page_num = len(pages) + 1
        d.text((margin_x, 34), doc_name[:56], fill=(130, 140, 158), font=font_header)
        p_lbl = f"Page {page_num}"
        pw = text_width(d, p_lbl, font_header)
        d.text((width - margin_x - pw, 34), p_lbl, fill=(130, 140, 158), font=font_header)
        d.line([(margin_x, 64), (width - margin_x, 64)], fill=(230, 235, 242), width=2)
        pages.append(img)
        return img, d, margin_top

    img, draw, y = new_page()
    ext = Path(file_path).suffix.lower()

    if ext == ".docx":
        import docx

        doc = docx.Document(file_path)
        para_map = {p._element: p for p in doc.paragraphs}
        tbl_map = {t._element: t for t in doc.tables}

        for child in doc.element.body:
            if len(pages) >= max_pages and y > page_h - margin_bottom - 40:
                break

            if child in para_map:
                p = para_map[child]
                # Render inline images embedded inside this paragraph in exact reading order
                for blip in child.findall(".//a:blip", DRAWING_NS):
                    r_id = blip.attrib.get(f"{{{DRAWING_NS['r']}}}embed")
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
                    run_rgb = hex_to_rgb(str(first_run.font.color.rgb))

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
                for ln in wrap_text(draw, text, f, content_w):
                    if y + line_h > page_h - margin_bottom:
                        if len(pages) >= max_pages:
                            break
                        img, draw, y = new_page()
                    lw = text_width(draw, ln, f)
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
                        wrap_text(draw, str(row[c] if c < len(row) else ""), cell_font, col_w - 14)[:4]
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
        for ln in wrap_text(draw, text, font_body, content_w):
            if y + 33 > page_h - margin_bottom:
                if len(pages) >= max_pages:
                    break
                img, draw, y = new_page()
            draw.text((margin_x, y), ln, fill=(36, 42, 54), font=font_body)
            y += 33
        y += 10
    return [(f"Page {i + 1}", pg) for i, pg in enumerate(pages)]
