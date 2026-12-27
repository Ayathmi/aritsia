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
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageOps, ImageSequence, PngImagePlugin
import security_limits


def render_album_thumbnail(storage_root: str, source: str) -> str:
    """Cache a small, orientation-correct preview without passing image bytes through RPC."""
    root = Path(storage_root).resolve(strict=True)
    original = Path(source).resolve(strict=True)
    if not any(original.is_relative_to(root / folder) for folder in ("generated", "cache")):
        raise ValueError("Album images must be inside the app's generation or cache directory.")
    if not original.is_file() or original.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"}:
        raise ValueError("Unsupported album image.")
    cache = root / "cache" / "album-thumbnails"
    if cache.resolve() != cache:
        raise ValueError("Invalid thumbnail cache directory.")
    cache.mkdir(parents=True, exist_ok=True)
    stat = original.stat()
    version = f"256:{original}:{stat.st_mtime_ns}:{stat.st_size}"
    target = cache / (hashlib.sha256(version.encode()).hexdigest() + ".png")
    if not target.is_symlink() and target.is_file():
        return str(target)

    security_limits.validate_file_size(str(original), security_limits.MAX_IMAGE_FILE_BYTES, "Image")
    with Image.open(original, formats=("PNG", "JPEG", "WEBP", "GIF", "BMP")) as image:
        security_limits.validate_image_dimensions(*image.size)
        image.thumbnail((256, 256), Image.Resampling.LANCZOS)
        preview = ImageOps.exif_transpose(image).convert("RGBA")
        preview.info.clear()
    with tempfile.NamedTemporaryFile(dir=cache, delete=False) as temp:
        temporary = Path(temp.name)
    try:
        preview.save(temporary, format="PNG", compress_level=3)
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)
    return str(target)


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
    security_limits.validate_file_size(file_path, security_limits.MAX_IMAGE_FILE_BYTES, "Image")
    stat = os.stat(file_path)

    with Image.open(file_path) as img:
        fmt = (img.format or ext.lstrip(".")).upper()
        width, height = img.size
        security_limits.validate_image_dimensions(width, height)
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
    security_limits.validate_file_size(gif_path, security_limits.MAX_IMAGE_FILE_BYTES, "GIF")
    os.makedirs(output_dir, exist_ok=True)
    stem = Path(gif_path).stem
    frames: List[Dict[str, Any]] = []

    with Image.open(gif_path) as img:
        width, height = img.size
        security_limits.validate_image_dimensions(width, height)
        n_frames = int(getattr(img, "n_frames", 1))
        if n_frames > security_limits.MAX_GIF_FRAMES:
            raise ValueError(
                f"GIF rejected: frame count ({n_frames}) exceeds safe limit ({security_limits.MAX_GIF_FRAMES})."
            )
        loop = int(img.info.get("loop", 0))
        idx = 0
        for frame in ImageSequence.Iterator(img):
            rgba = frame.convert("RGBA")
            duration = int(frame.info.get("duration", 100))
            disposal = int(getattr(frame, "disposal_method", frame.info.get("disposal", 2)) or 2)
            out_path = os.path.join(output_dir, f"{stem}_frame_{idx:04d}.png")
            rgba.save(out_path, "PNG")
            frames.append(
                {
                    "index": idx,
                    "path": out_path,
                    "duration": duration,
                    "disposal": disposal,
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
    disposals: Optional[List[int]] = None,
    output_format: str = "gif",
    replace_map: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    """
    F07: Reassemble edited PNG frames into animated GIF or WebP while preserving
    per-frame duration, loop count, transparency, disposal metadata, and partial replacements.
    """
    if not frame_paths:
        raise ValueError("No frames provided for animation reassembly")

    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    pil_frames: List[Image.Image] = []
    repl = replace_map or {}
    for idx, p in enumerate(frame_paths):
        actual = repl.get(str(idx), p)
        with Image.open(actual) as f:
            rgba = f.convert("RGBA")
            if pil_frames and rgba.size != pil_frames[0].size:
                rgba = rgba.resize(pil_frames[0].size, Image.Resampling.LANCZOS)
            pil_frames.append(rgba)

    first = pil_frames[0]
    rest = pil_frames[1:]
    dur_list = durations if len(durations) == len(pil_frames) else [100] * len(pil_frames)
    fmt = (output_format or Path(output_path).suffix.lstrip(".") or "gif").lower()

    if fmt == "webp":
        first.save(
            output_path,
            format="WEBP",
            save_all=True,
            append_images=rest,
            duration=dur_list,
            loop=loop,
            lossless=False,
            quality=90,
        )
    else:
        disp = disposals if (disposals and len(disposals) == len(pil_frames)) else 2
        first.save(
            output_path,
            format="GIF",
            save_all=True,
            append_images=rest,
            duration=dur_list,
            loop=loop,
            disposal=disp,
        )
    return {
        "outputPath": output_path,
        "format": fmt,
        "frameCount": len(pil_frames),
        "width": int(first.width),
        "height": int(first.height),
    }


def analyze_gif_continuity(frame_paths: List[str]) -> Dict[str, Any]:
    """F07: Detect visual frame-to-frame jumps/pops to assist animation continuity repair."""
    if len(frame_paths) < 2:
        return {"frameCount": len(frame_paths), "meanDiff": 0.0, "averageDiff": 0.0, "diffs": [], "jumpIndices": [], "anomalies": []}

    prev_arr: Optional[np.ndarray] = None
    diffs: List[float] = []
    for p in frame_paths[: security_limits.MAX_GIF_FRAMES]:
        with Image.open(p) as im:
            small = im.convert("RGBA").resize((96, 96), Image.Resampling.BILINEAR)
            arr = np.asarray(small, dtype=np.float32) / 255.0
            if prev_arr is not None:
                mse = float(np.mean((arr - prev_arr) ** 2))
                diffs.append(round(mse * 1000.0, 3))
            prev_arr = arr

    if not diffs:
        return {"frameCount": len(frame_paths), "meanDiff": 0.0, "averageDiff": 0.0, "diffs": [], "jumpIndices": [], "anomalies": []}
    mean_d = float(np.mean(diffs))
    std_d = float(np.std(diffs))
    threshold = max(mean_d + 1.8 * std_d, mean_d * 2.2, 8.0)
    jump_indices = [i + 1 for i, d in enumerate(diffs) if d > threshold]
    anomalies = [
        {"fromIndex": i, "toIndex": i + 1, "score": diffs[i]}
        for i in range(len(diffs))
        if diffs[i] > threshold
    ]
    return {
        "frameCount": len(frame_paths),
        "meanDiff": round(mean_d, 3),
        "averageDiff": round(mean_d, 3),
        "threshold": round(threshold, 3),
        "diffs": diffs,
        "jumpIndices": jump_indices,
        "anomalies": anomalies,
    }


def extract_selection(
    source_image_path: str,
    mask_png_base64: str,
    output_dir: str,
    crop_to_selection: bool = True,
    feather_px: float = 0.0,
    expand_px: int = 0,
) -> Dict[str, Any]:
    """
    F03: Enhanced selection extractor supporting:
      - Optional mask expand (>0) / contract (<0) in pixels
      - Optional Gaussian feathering radius in pixels
      - Soft alpha preservation + OpenAI-compatible inpaint mask PNG
    """
    security_limits.validate_file_size(source_image_path, security_limits.MAX_IMAGE_FILE_BYTES, "Image")
    os.makedirs(output_dir, exist_ok=True)
    src = Image.open(source_image_path).convert("RGBA")
    security_limits.validate_image_dimensions(src.width, src.height)

    raw_b64 = mask_png_base64.split(",", 1)[-1]
    mask_bytes = base64.b64decode(raw_b64)
    mask_img = Image.open(io.BytesIO(mask_bytes)).convert("RGBA")
    if mask_img.size != src.size:
        mask_img = mask_img.resize(src.size, Image.Resampling.BILINEAR)

    alpha_pil = mask_img.getchannel("A")
    exp = max(-64, min(64, int(expand_px or 0)))
    if exp != 0:
        # Morphological dilate (MaxFilter) or erode (MinFilter) using odd kernel sizes
        steps = abs(exp)
        k = min(15, max(3, steps * 2 + 1))
        if k % 2 == 0:
            k += 1
        alpha_pil = alpha_pil.filter(ImageFilter.MaxFilter(k) if exp > 0 else ImageFilter.MinFilter(k))

    fth = max(0.0, min(64.0, float(feather_px or 0.0)))
    if fth > 0.1:
        alpha_pil = alpha_pil.filter(ImageFilter.GaussianBlur(radius=fth))

    src_arr = np.array(src, dtype=np.float32)
    mask_alpha = np.array(alpha_pil, dtype=np.float32) / 255.0

    # Find bounding box of selected pixels
    ys, xs = np.where(mask_alpha > 0.01)
    if len(xs) == 0 or len(ys) == 0:
        raise ValueError("Selection mask is empty")

    left, top = int(xs.min()), int(ys.min())
    right, bottom = int(xs.max()) + 1, int(ys.max()) + 1

    extracted_arr = src_arr.copy()
    extracted_arr[:, :, 3] = src_arr[:, :, 3] * mask_alpha
    extracted_full = Image.fromarray(np.clip(extracted_arr, 0, 255).astype(np.uint8), mode="RGBA")

    if crop_to_selection:
        extracted_img = extracted_full.crop((left, top, right, bottom))
    else:
        extracted_img = extracted_full

    inpaint_alpha = np.clip((1.0 - mask_alpha) * 255.0, 0, 255).astype(np.uint8)
    inpaint_rgba = np.zeros((src.height, src.width, 4), dtype=np.uint8)
    inpaint_rgba[:, :, 3] = inpaint_alpha
    inpaint_mask_img = Image.fromarray(inpaint_rgba, mode="RGBA")

    sig = hashlib.md5(
        mask_bytes + f":{exp}:{fth}:".encode("utf-8") + source_image_path.encode("utf-8")
    ).hexdigest()[:10]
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


def prepare_outpaint_canvas(
    source_image_path: str,
    pad_left: int = 0,
    pad_top: int = 0,
    pad_right: int = 0,
    pad_bottom: int = 0,
    output_dir: str = "",
) -> Dict[str, Any]:
    """
    F03: Outpaint canvas expander.
    Creates an expanded RGBA source canvas and matching OpenAI-compatible outpaint mask
    (alpha=255 over preserved original image, alpha=0 over expanded regions to synthesize).
    """
    security_limits.validate_file_size(source_image_path, security_limits.MAX_IMAGE_FILE_BYTES, "Image")
    pl = max(0, min(4096, int(pad_left or 0)))
    pt = max(0, min(4096, int(pad_top or 0)))
    pr = max(0, min(4096, int(pad_right or 0)))
    pb = max(0, min(4096, int(pad_bottom or 0)))
    if pl + pt + pr + pb <= 0:
        raise ValueError("Outpaint requires at least one positive padding side.")

    src = Image.open(source_image_path).convert("RGBA")
    new_w = src.width + pl + pr
    new_h = src.height + pt + pb
    security_limits.validate_image_dimensions(new_w, new_h)

    os.makedirs(output_dir, exist_ok=True)
    expanded = Image.new("RGBA", (new_w, new_h), (0, 0, 0, 0))
    expanded.paste(src, (pl, pt))

    # Mask: opaque where original image lives (keep), transparent where padded (generate)
    mask = Image.new("RGBA", (new_w, new_h), (0, 0, 0, 0))
    opaque_box = Image.new("RGBA", (src.width, src.height), (0, 0, 0, 255))
    mask.paste(opaque_box, (pl, pt))

    stem = Path(source_image_path).stem
    sig = hashlib.md5(f"{source_image_path}:{pl}:{pt}:{pr}:{pb}".encode("utf-8")).hexdigest()[:8]
    out_img_path = os.path.join(output_dir, f"{stem}_outpaint_{sig}.png")
    out_mask_path = os.path.join(output_dir, f"{stem}_outpaint_mask_{sig}.png")
    expanded.save(out_img_path, "PNG")
    mask.save(out_mask_path, "PNG")

    return {
        "canvasPath": out_img_path,
        "expandedPath": out_img_path,
        "inpaintMaskPath": out_mask_path,
        "width": new_w,
        "height": new_h,
        "sourceWidth": int(src.width),
        "sourceHeight": int(src.height),
        "bbox": {"left": pl, "top": pt, "right": pl + src.width, "bottom": pt + src.height, "width": src.width, "height": src.height},
    }


def apply_ai_provenance_png(
    image_path: Optional[str] = None,
    source_path: Optional[str] = None,
    output_path: str = "",
    embed_metadata: bool = True,
    add_watermark: bool = False,
    watermark_text: str = "AI Generated · Aritsia",
    model: str = "",
    prompt_summary: str = "",
) -> Dict[str, Any]:
    """
    S15: Embed AI provenance PNG tEXt metadata chunks and optional subtle corner watermark on export.
    """
    src_img_path = source_path or image_path
    if not src_img_path:
        raise ValueError("source_path or image_path is required")
    security_limits.validate_file_size(src_img_path, security_limits.MAX_IMAGE_FILE_BYTES, "Image")
    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    img = Image.open(src_img_path).convert("RGBA")

    if add_watermark and watermark_text.strip():
        overlay = Image.new("RGBA", img.size, (0, 0, 0, 0))
        draw = ImageDraw.Draw(overlay)
        label = watermark_text.strip()[:48]
        pad_x, pad_y = 10, 6
        tw = max(80, len(label) * 7)
        th = 16
        rx2 = img.width - 12
        ry2 = img.height - 12
        rx1 = max(8, rx2 - tw - pad_x * 2)
        ry1 = max(8, ry2 - th - pad_y * 2)
        draw.rounded_rectangle([rx1, ry1, rx2, ry2], radius=6, fill=(15, 23, 42, 155))
        draw.text((rx1 + pad_x, ry1 + pad_y - 1), label, fill=(241, 245, 249, 225))
        img = Image.alpha_composite(img, overlay)

    pnginfo = PngImagePlugin.PngInfo()
    if embed_metadata:
        pnginfo.add_text("Software", "Aritsia")
        pnginfo.add_text("AI-Generated", "true")
        if model:
            pnginfo.add_text("AI-Model", str(model)[:120])
        if prompt_summary:
            pnginfo.add_text("AI-Prompt-Summary", str(prompt_summary)[:240])
        pnginfo.add_text("Source", "Generated with AI assistance via Aritsia")

    img.save(output_path, "PNG", pnginfo=pnginfo if embed_metadata else None)
    return {
        "outputPath": output_path,
        "width": int(img.width),
        "height": int(img.height),
        "metadataEmbedded": bool(embed_metadata),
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
