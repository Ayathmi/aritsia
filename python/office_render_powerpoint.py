"""Paint slide contents in EMU coordinates, preserving group transforms and shape order."""

from __future__ import annotations

import io
from pathlib import Path
from typing import Any, Callable, Dict, List, Tuple

from PIL import Image, ImageDraw

from office_drawing import DRAWING_NS, get_font, hex_to_rgb, text_width, wrap_text
from office_slide_styles import (
    draw_linear_gradient,
    extract_theme_colors,
    paint_slide_background,
    resolve_fill,
    resolve_xml_color,
)

try:
    from pptx import Presentation
    from pptx.enum.shapes import MSO_SHAPE_TYPE
    from pptx.enum.text import PP_ALIGN, MSO_ANCHOR
except ImportError:
    Presentation = None

_Box = Tuple[int, int, int, int]
_Transform = Callable[[float, float, float, float], _Box]


class _SlidePainter:
    """Draw a single slide's shapes in paint order on its inherited background."""

    def __init__(self, canvas: Image.Image, theme: Dict[str, str], background: Tuple[int, int, int]) -> None:
        self.canvas = canvas
        self.draw = ImageDraw.Draw(canvas)
        self.theme = theme
        self.background = background

    def draw_shape(self, shape: Any, part: Any, tx_fn: _Transform, sx: float, sy: float) -> None:
        if shape.shape_type == MSO_SHAPE_TYPE.GROUP:
            self._draw_group(shape, part, tx_fn, sx, sy)
            return

        left = int(getattr(shape, "left", 0) or 0)
        top = int(getattr(shape, "top", 0) or 0)
        width = int(getattr(shape, "width", 0) or 0)
        height = int(getattr(shape, "height", 0) or 0)
        if width <= 0 or height <= 0:
            return
        box = tx_fn(left, top, width, height)
        if shape.shape_type == MSO_SHAPE_TYPE.PICTURE:
            self._draw_picture(shape, box)
            return
        if getattr(shape, "has_table", False):
            self._draw_table(shape.table, part, box, sx, sy)
            return

        shape_bg_rgb = self._draw_geometry(shape, part, box, sx)
        if getattr(shape, "has_text_frame", False) and (shape.text_frame.text or "").strip():
            lum = 0.299 * shape_bg_rgb[0] + 0.587 * shape_bg_rgb[1] + 0.114 * shape_bg_rgb[2]
            default_fg = (255, 255, 255) if lum < 130 else hex_to_rgb(self.theme.get("tx1", "111827"))
            is_title_ph = False
            try:
                is_title_ph = shape.is_placeholder and shape.placeholder_format.idx in (0, 10)
            except Exception:
                pass
            self._draw_text_frame(
                shape.text_frame, box, sx, sy, default_fg, default_pt=32.0 if is_title_ph else 18.0
            )

    def _draw_group(self, shape: Any, part: Any, tx_fn: _Transform, sx: float, sy: float) -> None:
        # Map child coordinates (chOff / chExt) back into the parent shape (off / ext).
        grp_sp_pr = shape._element.find("p:grpSpPr", DRAWING_NS)
        xfrm = grp_sp_pr.find("a:xfrm", DRAWING_NS) if grp_sp_pr is not None else None
        if xfrm is not None:
            off = xfrm.find("a:off", DRAWING_NS)
            ext = xfrm.find("a:ext", DRAWING_NS)
            ch_off = xfrm.find("a:chOff", DRAWING_NS)
            ch_ext = xfrm.find("a:chExt", DRAWING_NS)
            if all(el is not None for el in (off, ext, ch_off, ch_ext)):
                gx, gy = int(off.attrib.get("x", 0)), int(off.attrib.get("y", 0))
                gw, gh = max(1, int(ext.attrib.get("cx", 1))), max(1, int(ext.attrib.get("cy", 1)))
                cx0, cy0 = int(ch_off.attrib.get("x", 0)), int(ch_off.attrib.get("y", 0))
                cw, ch = max(1, int(ch_ext.attrib.get("cx", 1))), max(1, int(ch_ext.attrib.get("cy", 1)))

                def child_tx(left: float, top: float, width: float, height: float) -> _Box:
                    return tx_fn(
                        gx + (left - cx0) * gw / cw, gy + (top - cy0) * gh / ch,
                        width * gw / cw, height * gh / ch,
                    )

                for child in shape.shapes:
                    self.draw_shape(child, part, child_tx, sx * (gw / cw), sy * (gh / ch))
                return

        for child in shape.shapes:
            self.draw_shape(child, part, tx_fn, sx, sy)

    def _draw_picture(self, shape: Any, box: _Box) -> None:
        x0, y0, x1, y1 = box
        bw, bh = max(1, x1 - x0), max(1, y1 - y0)
        try:
            pic = Image.open(io.BytesIO(shape.image.blob)).convert("RGBA")
            pic = pic.resize((bw, bh), Image.Resampling.LANCZOS)
            rot = float(getattr(shape, "rotation", 0) or 0)
            if abs(rot) > 0.5:
                pic = pic.rotate(-rot, expand=True, resample=Image.Resampling.BICUBIC)
                px = x0 + (bw - pic.width) // 2
                py = y0 + (bh - pic.height) // 2
                self.canvas.paste(pic, (px, py), pic)
            else:
                self.canvas.paste(pic, (x0, y0), pic)
        except Exception:
            pass

    def _draw_table(self, tbl: Any, part: Any, box: _Box, sx: float, sy: float) -> None:
        x0, y0, x1, y1 = box
        bw, bh = max(1, x1 - x0), max(1, y1 - y0)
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

                tc_pr = cell._tc.find("a:tcPr", DRAWING_NS)
                f_kind, f_val = resolve_fill(tc_pr, part, self.theme)
                if f_kind == "solid":
                    c_bg = f_val
                else:
                    c_bg = hex_to_rgb(self.theme.get("accent1", "4472C4")) if r_idx == 0 else ((246, 248, 252) if r_idx % 2 == 1 else (255, 255, 255))
                self.draw.rectangle([cx0, cy0, cx1, cy1], fill=c_bg, outline=(200, 208, 222), width=1)

                lum = 0.299 * c_bg[0] + 0.587 * c_bg[1] + 0.114 * c_bg[2]
                cell_fg = (255, 255, 255) if lum < 135 else (20, 28, 42)
                self._draw_text_frame(
                    cell.text_frame, (cx0, cy0, cx1, cy1), sx, sy, cell_fg, default_pt=13.0
                )

    def _draw_geometry(
        self, shape: Any, part: Any, box: _Box, px_per_emu_x: float
    ) -> Tuple[int, int, int]:
        """Paint a shape and return its background for text contrast."""
        x0, y0, x1, y1 = box
        bw, bh = max(1, x1 - x0), max(1, y1 - y0)
        draw, canvas, theme = self.draw, self.canvas, self.theme
        sp_pr = shape._element.find("p:spPr", DRAWING_NS)
        fill_kind, fill_val = resolve_fill(sp_pr, part, theme)
        ln_el = sp_pr.find("a:ln", DRAWING_NS) if sp_pr is not None else None
        stroke_rgb = None
        stroke_w = 1
        if ln_el is not None and ln_el.find("a:noFill", DRAWING_NS) is None:
            s_fill = ln_el.find("a:solidFill", DRAWING_NS)
            if s_fill is not None:
                stroke_rgb = resolve_xml_color(s_fill, theme)
            w_emu = int(ln_el.attrib.get("w", 12700))
            stroke_w = max(1, min(8, int(round(w_emu * px_per_emu_x))))

        # Check style fallback (p:style/a:fillRef & a:lnRef) for themed AutoShapes
        style_el = shape._element.find("p:style", DRAWING_NS)
        if fill_kind is None and style_el is not None:
            fill_ref = style_el.find("a:fillRef", DRAWING_NS)
            if fill_ref is not None and int(fill_ref.attrib.get("idx", "0")) > 0:
                ref_rgb = resolve_xml_color(fill_ref, theme)
                if ref_rgb is not None:
                    fill_kind, fill_val = ("solid", ref_rgb)
        if stroke_rgb is None and style_el is not None:
            ln_ref = style_el.find("a:lnRef", DRAWING_NS)
            if ln_ref is not None and int(ln_ref.attrib.get("idx", "0")) > 0:
                stroke_rgb = resolve_xml_color(ln_ref, theme)

        shape_bg_rgb = self.background
        prst_geom = sp_pr.find("a:prstGeom", DRAWING_NS) if sp_pr is not None else None
        prst = prst_geom.attrib.get("prst", "rect") if prst_geom is not None else "rect"

        if prst in ("line", "straightConnector1", "bentConnector3") or shape.shape_type == MSO_SHAPE_TYPE.LINE:
            draw.line([(x0, y0), (x1, y1)], fill=stroke_rgb or (100, 116, 139), width=max(2, stroke_w))
        elif fill_kind == "image" and fill_val is not None:
            im = fill_val.resize((bw, bh), Image.Resampling.LANCZOS)
            canvas.paste(im, (x0, y0), im)
        elif fill_kind == "gradient" and fill_val is not None:
            draw_linear_gradient(canvas, (x0, y0, x1, y1), fill_val[0], fill_val[1], vertical=True)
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
        return shape_bg_rgb

    def _draw_text_frame(
        self,
        tf: Any,
        box: _Box,
        px_per_emu_x: float,
        px_per_emu_y: float,
        default_fg: Tuple[int, int, int],
        default_pt: float = 18.0,
    ) -> None:
        draw, theme = self.draw, self.theme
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
                laid_out.append(("", get_font(12, False), default_fg, "left", int(max(10, default_pt * px_per_pt * 0.55))))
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
                r_pr = first_run._r.find("a:rPr", DRAWING_NS)
                if r_pr is not None:
                    s_fill = r_pr.find("a:solidFill", DRAWING_NS)
                    c = resolve_xml_color(s_fill, theme) if s_fill is not None else None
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
            p_pr = para._p.find("a:pPr", DRAWING_NS)
            has_bullet = p_pr is not None and (
                p_pr.find("a:buChar", DRAWING_NS) is not None or p_pr.find("a:buAutoNum", DRAWING_NS) is not None
            )
            prefix = "• " if has_bullet else ""
            font_px = max(11, min(96, int(round(pt_size * px_per_pt))))
            font = get_font(font_px, is_bold)
            line_h = int(round(font_px * 1.28))

            wrapped = wrap_text(draw, prefix + raw_text.strip(), font, inner_w)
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
                lw = text_width(draw, ln, font)
                if p_align == "center":
                    tx = inner_x + max(0, (inner_w - lw) // 2)
                elif p_align == "right":
                    tx = inner_x + max(0, inner_w - lw)
                else:
                    tx = inner_x
                draw.text((tx, cy), ln, fill=fg, font=font)
            cy += line_h


def render_powerpoint_pages(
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
        theme = extract_theme_colors(prs)

        def base_tx(left: float, top: float, w: float, h: float) -> _Box:
            return round(left * sx), round(top * sy), round((left + w) * sx), round((top + h) * sy)

        pages: List[Tuple[str, Image.Image]] = []
        for idx, slide in enumerate(list(prs.slides)[:max_pages]):
            img = Image.new("RGB", (canvas_w, canvas_h), (255, 255, 255))
            painter = _SlidePainter(img, theme, paint_slide_background(img, slide, theme))

            # Render non-placeholder decorative shapes from slide master & layout first
            for bg_owner in (getattr(getattr(slide, "slide_layout", None), "slide_master", None), getattr(slide, "slide_layout", None)):
                if bg_owner is None:
                    continue
                for sh in bg_owner.shapes:
                    if getattr(sh, "is_placeholder", False):
                        continue
                    try:
                        painter.draw_shape(sh, bg_owner.part, base_tx, sx, sy)
                    except Exception:
                        continue

            # Render slide shapes in exact Z-order
            for sh in slide.shapes:
                try:
                    painter.draw_shape(sh, slide.part, base_tx, sx, sy)
                except Exception:
                    continue

            pages.append((f"Slide {idx + 1}", img))
        if pages:
            return pages
    return _render_legacy_slides(ppt_data, width, max_pages)


def _render_legacy_slides(
    ppt_data: Dict[str, Any], width: int, max_pages: int
) -> List[Tuple[str, Image.Image]]:
    slide_h = int(width * 9 / 16)
    font_badge = get_font(18, True)
    font_title = get_font(36, True)
    font_body = get_font(24, False)
    pages: List[Tuple[str, Image.Image]] = []
    for idx, sl in enumerate(ppt_data.get("slides", [])[:max_pages]):
        img = Image.new("RGB", (width, slide_h), (250, 251, 253))
        d = ImageDraw.Draw(img)
        d.rectangle([0, 0, width, 114], fill=(24, 34, 54))
        d.rectangle([0, 114, width, 119], fill=(37, 99, 235))
        d.rounded_rectangle([48, 22, 152, 50], radius=6, fill=(37, 99, 235))
        d.text((62, 25), f"SLIDE {idx + 1}", fill=(255, 255, 255), font=font_badge)
        title = str(sl.get("title") or f"Slide {idx + 1}")
        d.text((48, 60), wrap_text(d, title, font_title, width - 96)[0], fill=(255, 255, 255), font=font_title)
        y = 152
        for block in sl.get("texts", []):
            for ln in wrap_text(d, f"• {block}", font_body, width - 112):
                if y + 36 > slide_h - 36:
                    break
                d.text((56, y), ln, fill=(30, 41, 59), font=font_body)
                y += 36
            y += 8
        pages.append((f"Slide {idx + 1}", img))
    return pages
