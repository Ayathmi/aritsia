"""Resolve PowerPoint theme colors, DrawingML fills and inherited slide backgrounds."""

from __future__ import annotations

import colorsys
import io
from typing import Any, Dict, Optional, Tuple
from xml.etree import ElementTree as ET

from PIL import Image, ImageDraw

from office_drawing import DRAWING_NS, hex_to_rgb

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
        hue, lightness, saturation = colorsys.rgb_to_hls(r, g, b)
        if lum_mod is not None:
            lightness = lightness * lum_mod
        if lum_off is not None:
            lightness = lightness + lum_off
        lightness = max(0.0, min(1.0, lightness))
        r, g, b = colorsys.hls_to_rgb(hue, lightness, saturation)
    return (
        max(0, min(255, int(round(r * 255)))),
        max(0, min(255, int(round(g * 255)))),
        max(0, min(255, int(round(b * 255)))),
    )


def extract_theme_colors(prs: Any) -> Dict[str, str]:
    scheme = dict(_DEFAULT_THEME_COLORS)
    try:
        for master in prs.slide_masters:
            for rel in master.part.rels.values():
                if "theme" in str(rel.reltype).lower():
                    root = ET.fromstring(rel.target_part.blob)
                    clr_scheme = root.find(".//a:clrScheme", DRAWING_NS)
                    if clr_scheme is not None:
                        for child in clr_scheme:
                            tag = child.tag.split("}")[-1]
                            srgb = child.find("a:srgbClr", DRAWING_NS)
                            sysc = child.find("a:sysClr", DRAWING_NS)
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


def resolve_xml_color(elem: Any, theme: Dict[str, str]) -> Optional[Tuple[int, int, int]]:
    if elem is None:
        return None
    srgb = elem.find("a:srgbClr", DRAWING_NS)
    sch = elem.find("a:schemeClr", DRAWING_NS)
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

    rgb = hex_to_rgb(base_hex)
    lum_mod_el = node.find("a:lumMod", DRAWING_NS)
    lum_off_el = node.find("a:lumOff", DRAWING_NS)
    tint_el = node.find("a:tint", DRAWING_NS)
    shade_el = node.find("a:shade", DRAWING_NS)

    lum_mod = int(lum_mod_el.attrib["val"]) / 100000.0 if lum_mod_el is not None and "val" in lum_mod_el.attrib else None
    lum_off = int(lum_off_el.attrib["val"]) / 100000.0 if lum_off_el is not None and "val" in lum_off_el.attrib else None
    tint = int(tint_el.attrib["val"]) / 100000.0 if tint_el is not None and "val" in tint_el.attrib else None
    shade = int(shade_el.attrib["val"]) / 100000.0 if shade_el is not None and "val" in shade_el.attrib else None

    return _apply_ooxml_tint_lum(rgb, lum_mod=lum_mod, lum_off=lum_off, tint=tint, shade=shade)


def draw_linear_gradient(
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


def resolve_fill(
    container_xml: Any,
    part: Any,
    theme: Dict[str, str],
) -> Tuple[Optional[str], Any]:
    """Returns ('solid', rgb) | ('gradient', (c1, c2)) | ('image', PIL.Image) | ('none', None)."""
    if container_xml is None:
        return (None, None)
    if container_xml.find("a:noFill", DRAWING_NS) is not None:
        return ("none", None)

    solid = container_xml.find("a:solidFill", DRAWING_NS)
    if solid is not None:
        rgb = resolve_xml_color(solid, theme)
        if rgb is not None:
            return ("solid", rgb)

    grad = container_xml.find("a:gradFill", DRAWING_NS)
    if grad is not None:
        stops = grad.findall(".//a:gs", DRAWING_NS)
        colors = [c for c in (resolve_xml_color(st, theme) for st in stops) if c is not None]
        if len(colors) >= 2:
            return ("gradient", (colors[0], colors[-1]))
        if len(colors) == 1:
            return ("solid", colors[0])

    blip = container_xml.find(".//a:blipFill/a:blip", DRAWING_NS)
    if blip is not None and part is not None:
        r_id = blip.attrib.get(f"{{{DRAWING_NS['r']}}}embed")
        if r_id and r_id in part.rels:
            try:
                blob = part.rels[r_id].target_part.blob
                im = Image.open(io.BytesIO(blob)).convert("RGBA")
                return ("image", im)
            except Exception:
                pass
    return (None, None)


def paint_slide_background(canvas: Image.Image, slide: Any, theme: Dict[str, str]) -> Tuple[int, int, int]:
    """Walks slide -> slide_layout -> slide_master background inheritance and paints canvas."""
    w, h = canvas.size
    for holder in (slide, getattr(slide, "slide_layout", None), getattr(getattr(slide, "slide_layout", None), "slide_master", None)):
        if holder is None:
            continue
        c_sld = holder._element.find("p:cSld", DRAWING_NS)
        bg = c_sld.find("p:bg", DRAWING_NS) if c_sld is not None else None
        if bg is None:
            continue
        bg_pr = bg.find("p:bgPr", DRAWING_NS)
        if bg_pr is not None:
            kind, payload = resolve_fill(bg_pr, holder.part, theme)
            if kind == "solid":
                canvas.paste(payload, [0, 0, w, h])
                return payload
            if kind == "gradient":
                draw_linear_gradient(canvas, (0, 0, w, h), payload[0], payload[1], vertical=True)
                return payload[0]
            if kind == "image":
                bg_img = payload.resize((w, h), Image.Resampling.LANCZOS).convert("RGB")
                canvas.paste(bg_img, (0, 0))
                return (245, 245, 248)
        bg_ref = bg.find("p:bgRef", DRAWING_NS)
        if bg_ref is not None:
            rgb = resolve_xml_color(bg_ref, theme)
            if rgb is not None:
                canvas.paste(rgb, [0, 0, w, h])
                return rgb
    return (255, 255, 255)
