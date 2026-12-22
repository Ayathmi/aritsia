"""Publish cached first-page previews and paginated or vertically stitched PNG screenshots."""

from __future__ import annotations

import hashlib
import os
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from PIL import Image, ImageDraw

PageRenderer = Callable[[str, Dict[str, Any], int, int], list[tuple[str, Image.Image]]]


def _safe_stem(path_str: str) -> str:
    stem = Path(path_str).stem or "document"
    cleaned = "".join(c if c.isalnum() or c in ("-", "_") else "_" for c in stem).strip("_")
    return cleaned[:48] or "document"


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


def _cache_key(path: str) -> str:
    return hashlib.md5(f"v2:{path}:{os.path.getmtime(path)}".encode("utf-8")).hexdigest()


def save_preview(
    abs_path: str,
    thumb_dir: str,
    parsed: Dict[str, Any],
    render: PageRenderer,
    width: int,
) -> Optional[str]:
    os.makedirs(thumb_dir, exist_ok=True)
    preview_path = os.path.join(thumb_dir, f"office_preview_{_cache_key(abs_path)[:12]}.png")
    if os.path.exists(preview_path):
        return preview_path
    # A preview is optional. Preserve the inspector's data if painting fails.
    try:
        rendered = render(abs_path, parsed, width, 1)
        if not rendered:
            return None
        rendered[0][1].save(preview_path, "PNG")
        return preview_path
    except Exception:
        return None


def save_screenshots(
    abs_path: str,
    category: str,
    rendered: list[tuple[str, Image.Image]],
    output_dir: str,
    include_long_screenshot: bool,
) -> Dict[str, Any]:
    os.makedirs(output_dir, exist_ok=True)
    stem = _safe_stem(abs_path)
    tag = _cache_key(abs_path)[:8]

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
