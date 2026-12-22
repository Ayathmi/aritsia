"""Shared font selection, text layout and color conversion for Office previews."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from PIL import ImageDraw, ImageFont

DRAWING_NS = {
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
}

_FONT_CACHE: Dict[Tuple[int, bool], ImageFont.FreeTypeFont | ImageFont.ImageFont] = {}
_RESOLVED_FONT_PATHS: Optional[Tuple[Optional[str], Optional[str]]] = None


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


def get_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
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


def text_width(draw: ImageDraw.ImageDraw, text: str, font: Any) -> int:
    if not text:
        return 0
    try:
        bbox = draw.textbbox((0, 0), text, font=font)
        return max(0, int(bbox[2] - bbox[0]))
    except Exception:
        return len(text) * 10


def wrap_text(draw: ImageDraw.ImageDraw, text: str, font: Any, max_width: int) -> List[str]:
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
            if text_width(draw, test, font) <= safe_w or not curr:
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


def hex_to_rgb(hex_str: str) -> Tuple[int, int, int]:
    h = (hex_str or "").strip().lstrip("#")
    if len(h) == 8:
        h = h[2:]
    if len(h) != 6:
        return (30, 41, 59)
    try:
        return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16))
    except Exception:
        return (30, 41, 59)
