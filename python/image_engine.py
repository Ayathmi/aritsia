"""
Aritsia Image Engine
Handles PNG transparency & 8-bit PNG detection, GIF frame disassembly & reassembly,
standard image format inspection (JPG/JPEG/PNG/BMP/WEBP/GIF),
and selection mask extraction to temporary PNG files.
"""

from __future__ import annotations

import base64
import hashlib
import io
import os
import struct
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
from PIL import Image, ImageSequence


def _read_png_ihdr(file_path: str) -> Optional[Dict[str, Any]]:
    """Directly inspect PNG IHDR chunk for authoritative bit depth and color type."""
    try:
        with open(file_path, "rb") as f:
            sig = f.read(8)
            if sig != b"\x89PNG\r\n\x1a\n":
                return None
            length_bytes = f.read(4)
            chunk_type = f.read(4)
            if chunk_type != b"IHDR":
                return None
            ihdr = f.read(13)
            if len(ihdr) < 13:
                return None
            width, height, bit_depth, color_type, comp, flt, interlace = struct.unpack(">IIBBBBB", ihdr)
            # Check for tRNS chunk for indexed/RGB transparency
            has_trns = False
            f.seek(8)
            while True:
                hdr = f.read(8)
                if len(hdr) < 8:
                    break
                clen, ctype = struct.unpack(">I4s", hdr)
                if ctype == b"tRNS":
                    has_trns = True
                    break
                if ctype == b"IDAT" or ctype == b"IEND":
                    break
                f.seek(clen + 4, os.SEEK_CUR)
            # Color types: 0=Grayscale, 2=Truecolor(RGB), 3=Indexed-color(8-bit palette),
            # 4=Grayscale+Alpha, 6=Truecolor+Alpha(RGBA)
            return {
                "width": width,
                "height": height,
                "bitDepth": bit_depth,
                "colorType": color_type,
                "hasTrns": has_trns,
            }
    except Exception:
        return None


def inspect_image(file_path: str) -> Dict[str, Any]:
    """
    Inspect JPG, JPEG, PNG, BMP, WEBP, GIF images.
    - PNG: detects transparency (alpha channel or tRNS) AND whether it is an 8-bit PNG
      (indexed palette color_type=3 or 8-bit grayscale/indexed, plus per-channel bit depth).
    - GIF: reports frame count, animation flag, and per-frame durations.
    """
    ext = Path(file_path).suffix.lower()
    stat = os.stat(file_path)

    with Image.open(file_path) as img:
        fmt = (img.format or ext.lstrip(".")).upper()
        width, height = img.size
        mode = img.mode
        n_frames = int(getattr(img, "n_frames", 1))
        is_animated = bool(getattr(img, "is_animated", n_frames > 1))

        has_alpha = (
            "A" in mode
            or "a" in mode
            or "transparency" in img.info
        )

        is_8bit_png = False
        png_bit_depth: Optional[int] = None
        png_color_type: Optional[int] = None

        if fmt == "PNG" or ext == ".png":
            ihdr = _read_png_ihdr(file_path)
            if ihdr:
                png_bit_depth = ihdr["bitDepth"]
                png_color_type = ihdr["colorType"]
                # Color type 3 = indexed palette (classic "PNG-8"), color type 0 with <=8 bit = 8-bit grayscale
                # Also check Pillow mode == 'P' or 'L'
                is_8bit_png = bool(ihdr["colorType"] == 3 or (ihdr["colorType"] == 0 and ihdr["bitDepth"] <= 8))
                if ihdr["colorType"] in (4, 6) or ihdr["hasTrns"]:
                    has_alpha = True
            else:
                is_8bit_png = mode in ("P", "L", "1")

        # Verify actual non-opaque alpha pixels for RGBA images if needed
        has_transparent_pixels = False
        if has_alpha:
            try:
                rgba = img.convert("RGBA")
                alpha_extrema = rgba.getchannel("A").getextrema()
                has_transparent_pixels = alpha_extrema[0] < 255
            except Exception:
                has_transparent_pixels = True

        durations: List[int] = []
        if fmt == "GIF" or ext == ".gif":
            try:
                for frame in ImageSequence.Iterator(img):
                    durations.append(int(frame.info.get("duration", 100)))
            except Exception:
                durations = [100] * n_frames

        return {
            "path": file_path,
            "name": os.path.basename(file_path),
            "format": fmt,
            "width": int(width),
            "height": int(height),
            "mode": mode,
            "fileSize": int(stat.st_size),
            "hasAlpha": bool(has_alpha),
            "hasTransparentPixels": bool(has_transparent_pixels),
            "is8BitPng": bool(is_8bit_png),
            "pngBitDepth": png_bit_depth,
            "pngColorType": png_color_type,
            "isAnimated": bool(is_animated),
            "frameCount": n_frames,
            "frameDurations": durations,
        }


def disassemble_gif(gif_path: str, output_dir: str) -> Dict[str, Any]:
    """Disassemble an animated GIF into individual RGBA PNG frames with timing metadata."""
    os.makedirs(output_dir, exist_ok=True)
    stem = Path(gif_path).stem
    frames: List[Dict[str, Any]] = []

    with Image.open(gif_path) as img:
        width, height = img.size
        loop = int(img.info.get("loop", 0))
        idx = 0
        for frame in ImageSequence.Iterator(img):
            rgba = frame.convert("RGBA")
            duration = int(frame.info.get("duration", 100))
            out_path = os.path.join(output_dir, f"{stem}_frame_{idx:04d}.png")
            rgba.save(out_path, "PNG")
            frames.append(
                {
                    "index": idx,
                    "path": out_path,
                    "duration": duration,
                    "width": int(rgba.width),
                    "height": int(rgba.height),
                }
            )
            idx += 1

    return {
        "sourcePath": gif_path,
        "width": int(width),
        "height": int(height),
        "loop": loop,
        "frameCount": len(frames),
        "frames": frames,
    }


def reassemble_gif(
    frame_paths: List[str],
    durations: List[int],
    output_path: str,
    loop: int = 0,
) -> Dict[str, Any]:
    """Reassemble edited PNG frames back into an animated GIF."""
    if not frame_paths:
        raise ValueError("No frames provided for GIF reassembly")

    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    pil_frames: List[Image.Image] = []
    for p in frame_paths:
        with Image.open(p) as f:
            pil_frames.append(f.convert("RGBA"))

    first = pil_frames[0]
    rest = pil_frames[1:]
    dur_list = durations if len(durations) == len(pil_frames) else [100] * len(pil_frames)
    first.save(
        output_path,
        save_all=True,
        append_images=rest,
        duration=dur_list,
        loop=loop,
        disposal=2,
    )
    return {
        "outputPath": output_path,
        "frameCount": len(pil_frames),
        "width": int(first.width),
        "height": int(first.height),
    }


def extract_selection(
    source_image_path: str,
    mask_png_base64: str,
    output_dir: str,
    crop_to_selection: bool = True,
) -> Dict[str, Any]:
    """
    Given a source image and an alpha selection mask (where alpha > 0 indicates selected pixels,
    supporting both hard edges and feathered soft-brush gradients):
      1. Extracts the selected region into a temporary PNG file (preserving soft alpha & original transparency).
      2. Also saves an OpenAI-compatible inpaint mask PNG (same dimensions as source, where
         selected regions have alpha=0 [transparent = editable] and unselected regions have alpha=255 [opaque = preserved]).
    """
    os.makedirs(output_dir, exist_ok=True)
    src = Image.open(source_image_path).convert("RGBA")

    raw_b64 = mask_png_base64.split(",", 1)[-1]
    mask_bytes = base64.b64decode(raw_b64)
    mask_img = Image.open(io.BytesIO(mask_bytes)).convert("RGBA")
    if mask_img.size != src.size:
        mask_img = mask_img.resize(src.size, Image.Resampling.BILINEAR)

    src_arr = np.array(src, dtype=np.float32)
    mask_alpha = np.array(mask_img.getchannel("A"), dtype=np.float32) / 255.0

    # Find bounding box of selected pixels
    ys, xs = np.where(mask_alpha > 0.01)
    if len(xs) == 0 or len(ys) == 0:
        raise ValueError("Selection mask is empty")

    left, top = int(xs.min()), int(ys.min())
    right, bottom = int(xs.max()) + 1, int(ys.max()) + 1

    # Extracted region: modulate source alpha by selection mask alpha (preserves feathered soft edges!)
    extracted_arr = src_arr.copy()
    extracted_arr[:, :, 3] = src_arr[:, :, 3] * mask_alpha
    extracted_full = Image.fromarray(np.clip(extracted_arr, 0, 255).astype(np.uint8), mode="RGBA")

    if crop_to_selection:
        extracted_img = extracted_full.crop((left, top, right, bottom))
    else:
        extracted_img = extracted_full

    # OpenAI /v1/images/edits mask: transparent (alpha=0) where selected/editable, opaque (alpha=255) elsewhere
    inpaint_alpha = np.clip((1.0 - mask_alpha) * 255.0, 0, 255).astype(np.uint8)
    inpaint_rgba = np.zeros((src.height, src.width, 4), dtype=np.uint8)
    inpaint_rgba[:, :, 3] = inpaint_alpha
    inpaint_mask_img = Image.fromarray(inpaint_rgba, mode="RGBA")

    sig = hashlib.md5(mask_bytes + source_image_path.encode("utf-8")).hexdigest()[:10]
    stem = Path(source_image_path).stem
    extracted_path = os.path.join(output_dir, f"{stem}_sel_{sig}.png")
    inpaint_mask_path = os.path.join(output_dir, f"{stem}_mask_{sig}.png")

    extracted_img.save(extracted_path, "PNG")
    inpaint_mask_img.save(inpaint_mask_path, "PNG")

    return {
        "extractedPath": extracted_path,
        "inpaintMaskPath": inpaint_mask_path,
        "width": int(extracted_img.width),
        "height": int(extracted_img.height),
        "sourceWidth": int(src.width),
        "sourceHeight": int(src.height),
        "bbox": {
            "left": left,
            "top": top,
            "right": right,
            "bottom": bottom,
            "width": right - left,
            "height": bottom - top,
        },
    }


def convert_to_png(source_path: str, output_path: str) -> Dict[str, Any]:
    """Convert any supported image (BMP/WEBP/JPG/etc.) into RGBA PNG for API submission."""
    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    with Image.open(source_path) as img:
        rgba = img.convert("RGBA")
        rgba.save(output_path, "PNG")
        return {
            "outputPath": output_path,
            "width": int(rgba.width),
            "height": int(rgba.height),
        }
