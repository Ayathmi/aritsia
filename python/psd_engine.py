"""
Aritsia PSD Engine
Provides full PSD parsing, hierarchical layer/group tree inspection,
style-aware single-layer & group export (with/without Photoshop layer styles),
and non-destructive PSD merging (save-as copy or atomic overwrite).
"""

from __future__ import annotations

import hashlib
import math
import os
import shutil
import tempfile
import traceback
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from PIL import Image, ImageChops, ImageFilter
from psd_tools import PSDImage
from psd_tools.api.layers import Group, Layer, PixelLayer
from psd_tools.constants import BlendMode, Compression


def _safe_name(name: str) -> str:
    cleaned = "".join(c if c.isalnum() or c in ("-", "_", ".", " ") else "_" for c in (name or "layer"))
    cleaned = cleaned.strip().replace(" ", "_")
    return cleaned[:48] or "layer"


def _layer_effect_names(layer: Layer) -> List[str]:
    names: List[str] = []
    try:
        if layer.has_effects():
            for eff in layer.effects:
                enabled = getattr(eff, "enabled", True)
                if enabled:
                    names.append(eff.name if hasattr(eff, "name") else eff.__class__.__name__)
    except Exception:
        pass
    return names


def _build_layer_node(layer: Layer, path_indices: List[int]) -> Dict[str, Any]:
    node_id = ".".join(str(i) for i in path_indices)
    is_group = isinstance(layer, Group) or getattr(layer, "is_group", lambda: False)()
    effects = _layer_effect_names(layer)
    bbox = getattr(layer, "bbox", (0, 0, 0, 0))
    left, top, right, bottom = int(bbox[0]), int(bbox[1]), int(bbox[2]), int(bbox[3])

    node: Dict[str, Any] = {
        "id": node_id,
        "name": str(getattr(layer, "name", f"Layer {node_id}")),
        "kind": str(getattr(layer, "kind", "group" if is_group else "pixel")),
        "isGroup": bool(is_group),
        "visible": bool(getattr(layer, "visible", True)),
        "opacity": int(getattr(layer, "opacity", 255)),
        "blendMode": str(getattr(layer, "blend_mode", "NORMAL")).replace("BlendMode.", ""),
        "hasEffects": len(effects) > 0,
        "effects": effects,
        "bbox": {
            "left": left,
            "top": top,
            "right": right,
            "bottom": bottom,
            "width": max(0, right - left),
            "height": max(0, bottom - top),
        },
        "children": [],
    }

    if is_group:
        # In PSD files layers are stored bottom-to-top; present top-to-bottom like Photoshop
        raw_children = list(layer)
        total = len(raw_children)
        for rev_idx, child in enumerate(reversed(raw_children)):
            orig_idx = total - 1 - rev_idx
            node["children"].append(_build_layer_node(child, path_indices + [orig_idx]))

    return node


def _find_layer_by_id(psd: PSDImage, node_id: str) -> Optional[Layer]:
    if not node_id:
        return None
    parts = [int(p) for p in node_id.split(".") if p != ""]
    curr: Any = psd
    for idx in parts:
        if idx < 0 or idx >= len(curr):
            return None
        curr = curr[idx]
    return curr


def inspect_psd(psd_path: str, thumb_dir: Optional[str] = None) -> Dict[str, Any]:
    """Parse PSD header, color mode, full layer hierarchy, and generate preview thumbnail."""
    psd = PSDImage.open(psd_path)
    layers: List[Dict[str, Any]] = []
    raw_layers = list(psd)
    total = len(raw_layers)
    for rev_idx, layer in enumerate(reversed(raw_layers)):
        orig_idx = total - 1 - rev_idx
        layers.append(_build_layer_node(layer, [orig_idx]))

    preview_path: Optional[str] = None
    if thumb_dir:
        os.makedirs(thumb_dir, exist_ok=True)
        h = hashlib.md5(f"{psd_path}:{os.path.getmtime(psd_path)}".encode("utf-8")).hexdigest()[:12]
        preview_path = os.path.join(thumb_dir, f"psd_preview_{h}.png")
        if not os.path.exists(preview_path):
            try:
                comp = psd.composite()
                if comp is not None:
                    comp = comp.convert("RGBA")
                    comp.thumbnail((1024, 1024), Image.Resampling.LANCZOS)
                    comp.save(preview_path, "PNG")
            except Exception:
                preview_path = None

    return {
        "path": psd_path,
        "width": int(psd.width),
        "height": int(psd.height),
        "channels": int(psd.channels),
        "depth": int(psd.depth),
        "colorMode": str(psd.color_mode).replace("ColorMode.", ""),
        "layerCount": sum(1 for _ in psd.descendants()),
        "layers": layers,
        "previewPath": preview_path,
    }


def _extract_rgb_color(color_desc: Any, default: Tuple[int, int, int] = (0, 0, 0)) -> Tuple[int, int, int]:
    """Extract (R, G, B) ints 0..255 from a psd-tools Descriptor color object."""
    if color_desc is None:
        return default
    try:
        vals: Dict[str, float] = {}
        for k, v in color_desc.items():
            key_str = str(k)
            val = getattr(v, "value", v)
            if isinstance(val, (int, float)):
                vals[key_str] = float(val)
        r = int(round(vals.get("b'Rd  '", vals.get("Rd  ", vals.get("Key.RED", default[0])))))
        g = int(round(vals.get("b'Grn '", vals.get("Grn ", vals.get("Key.GREEN", default[1])))))
        b = int(round(vals.get("b'Bl  '", vals.get("Bl  ", vals.get("Key.BLUE", default[2])))))
        return (max(0, min(255, r)), max(0, min(255, g)), max(0, min(255, b)))
    except Exception:
        return default


def _apply_extra_photoshop_effects(img: Image.Image, layer: Layer) -> Image.Image:
    """
    Supplemental renderer for Photoshop layer styles beyond psd-tools built-in drop shadow/stroke:
    - ColorOverlay
    - OuterGlow
    - InnerShadow
    """
    if not layer.has_effects():
        return img

    result = img.convert("RGBA")
    try:
        for eff in layer.effects:
            if not getattr(eff, "enabled", True):
                continue
            ename = (getattr(eff, "name", "") or eff.__class__.__name__).lower()
            opacity = float(getattr(eff, "opacity", 100.0)) / 100.0
            opacity = max(0.0, min(1.0, opacity))

            if "coloroverlay" in ename or "solidfill" in ename:
                rgb = _extract_rgb_color(getattr(eff, "color", None), (255, 255, 255))
                alpha_ch = result.getchannel("A")
                overlay = Image.new("RGBA", result.size, (rgb[0], rgb[1], rgb[2], int(255 * opacity)))
                overlay_a = ImageChops.multiply(alpha_ch, overlay.getchannel("A"))
                overlay.putalpha(overlay_a)
                result = Image.alpha_composite(result, overlay)

            elif "outerglow" in ename:
                rgb = _extract_rgb_color(getattr(eff, "color", None), (255, 255, 190))
                size = float(getattr(eff, "size", 8.0))
                radius = max(1.0, min(64.0, size * 0.5))
                alpha_ch = result.getchannel("A")
                blurred = alpha_ch.filter(ImageFilter.GaussianBlur(radius=radius))
                glow_arr = np.array(blurred, dtype=np.float32) * opacity
                glow_alpha = Image.fromarray(np.clip(glow_arr, 0, 255).astype(np.uint8), mode="L")
                glow = Image.new("RGBA", result.size, (rgb[0], rgb[1], rgb[2], 255))
                glow.putalpha(glow_alpha)
                result = Image.alpha_composite(glow, result)

            elif "innershadow" in ename:
                rgb = _extract_rgb_color(getattr(eff, "color", None), (0, 0, 0))
                size = float(getattr(eff, "size", 5.0))
                dist = float(getattr(eff, "distance", 5.0))
                angle = math.radians(float(getattr(eff, "angle", 120.0)))
                dx = int(round(-math.cos(angle) * dist))
                dy = int(round(math.sin(angle) * dist))
                alpha_ch = result.getchannel("A")
                inv_alpha = ImageChops.invert(alpha_ch)
                shifted = ImageChops.offset(inv_alpha, dx, dy)
                blurred = shifted.filter(ImageFilter.GaussianBlur(radius=max(1.0, size * 0.5)))
                clipped = ImageChops.multiply(blurred, alpha_ch)
                sh_arr = np.array(clipped, dtype=np.float32) * opacity
                sh_alpha = Image.fromarray(np.clip(sh_arr, 0, 255).astype(np.uint8), mode="L")
                shadow = Image.new("RGBA", result.size, (rgb[0], rgb[1], rgb[2], 255))
                shadow.putalpha(sh_alpha)
                result = Image.alpha_composite(result, shadow)
    except Exception:
        pass
    return result


def _render_group_without_effects(psd: PSDImage, group: Group, keep_canvas_size: bool = True) -> Image.Image:
    """Composite a Group's visible pixel/shape descendants without Photoshop layer effects."""
    canvas = Image.new("RGBA", (max(1, psd.width), max(1, psd.height)), (0, 0, 0, 0))

    def _walk(node: Layer, parent_opacity: float) -> None:
        if node is not group and not node.is_visible():
            return
        node_opacity = parent_opacity * (float(getattr(node, "opacity", 255)) / 255.0)
        if isinstance(node, Group):
            for child in node:
                _walk(child, node_opacity)
            return
        raw = node.topil()
        if raw is None:
            return
        raw = raw.convert("RGBA")
        if node_opacity < 0.999:
            arr = np.array(raw, dtype=np.float32)
            arr[:, :, 3] *= node_opacity
            raw = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode="RGBA")
        # Paste safely within canvas bounds (handles layers extending outside canvas)
        layer_canvas = Image.new("RGBA", (canvas.width, canvas.height), (0, 0, 0, 0))
        layer_canvas.paste(raw, (int(node.left), int(node.top)))
        canvas.alpha_composite(layer_canvas)

    _walk(group, 1.0)
    if not keep_canvas_size:
        bbox = canvas.getbbox()
        if bbox:
            return canvas.crop(bbox)
    return canvas


def _render_layer_image(
    psd: PSDImage,
    layer: Layer,
    apply_styles: bool = True,
    keep_canvas_size: bool = True,
) -> Image.Image:
    """
    Render a single layer or group cleanly, optionally applying or stripping layer styles.
    Forces visibility so even currently hidden layers selected by the user export properly.
    """
    if not apply_styles:
        if isinstance(layer, Group):
            return _render_group_without_effects(psd, layer, keep_canvas_size=keep_canvas_size)
        raw = layer.topil()
        if raw is None:
            viewport = (0, 0, psd.width, psd.height) if keep_canvas_size else None
            raw = layer.composite(viewport=viewport, force=True)
        else:
            raw = raw.convert("RGBA")
            opacity = getattr(layer, "opacity", 255)
            if opacity < 255:
                arr = np.array(raw, dtype=np.float32)
                arr[:, :, 3] *= opacity / 255.0
                raw = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8), mode="RGBA")
            if keep_canvas_size:
                canvas = Image.new("RGBA", (max(1, psd.width), max(1, psd.height)), (0, 0, 0, 0))
                canvas.paste(raw, (int(layer.left), int(layer.top)))
                raw = canvas
        if raw is None:
            return Image.new("RGBA", (max(1, psd.width), max(1, psd.height)), (0, 0, 0, 0))
        return raw

    # apply_styles == True:
    # Note: psd-tools 1.27 forbids passing both viewport and include_effects simultaneously.
    # Passing full canvas viewport already includes effects within canvas; otherwise use include_effects=True.
    if keep_canvas_size:
        rendered = layer.composite(
            viewport=(0, 0, psd.width, psd.height),
            force=True,
            layer_filter=lambda l: True if l is layer else bool(l.is_visible()),
        )
    else:
        rendered = layer.composite(
            force=True,
            include_effects=True,
            layer_filter=lambda l: True if l is layer else bool(l.is_visible()),
        )
    if rendered is None:
        return Image.new("RGBA", (max(1, psd.width), max(1, psd.height)), (0, 0, 0, 0))
    rendered = rendered.convert("RGBA")
    rendered = _apply_extra_photoshop_effects(rendered, layer)
    return rendered


def export_psd_layers(
    psd_path: str,
    layer_ids: List[str],
    output_dir: str,
    apply_styles: bool = True,
    keep_canvas_size: bool = True,
) -> List[Dict[str, Any]]:
    """Export one or more selected layers/groups as individual PNG files."""
    psd = PSDImage.open(psd_path)
    os.makedirs(output_dir, exist_ok=True)
    stem = _safe_name(Path(psd_path).stem)
    results: List[Dict[str, Any]] = []

    for node_id in layer_ids:
        layer = _find_layer_by_id(psd, node_id)
        if layer is None:
            continue

        img = _render_layer_image(
            psd,
            layer,
            apply_styles=apply_styles,
            keep_canvas_size=keep_canvas_size,
        )
        style_tag = "styled" if apply_styles else "raw"
        layer_slug = _safe_name(getattr(layer, "name", f"layer_{node_id}"))
        out_name = f"{stem}__{node_id.replace('.', '-')}_{layer_slug}_{style_tag}.png"
        out_path = os.path.join(output_dir, out_name)
        img.save(out_path, "PNG")

        bbox = getattr(layer, "bbox", (0, 0, psd.width, psd.height))
        results.append(
            {
                "layerId": node_id,
                "layerName": str(getattr(layer, "name", f"Layer {node_id}")),
                "isGroup": bool(isinstance(layer, Group)),
                "applyStyles": bool(apply_styles),
                "outputPath": out_path,
                "width": int(img.width),
                "height": int(img.height),
                "canvasWidth": int(psd.width),
                "canvasHeight": int(psd.height),
                "bbox": {
                    "left": int(bbox[0]),
                    "top": int(bbox[1]),
                    "right": int(bbox[2]),
                    "bottom": int(bbox[3]),
                },
            }
        )

    return results


def merge_image_into_psd(
    source_psd_path: str,
    image_path: str,
    target_psd_path: str,
    mode: str = "save_as",
    layer_name: str = "Aritsia Generated",
    placement: str = "fit_canvas",
    offset_x: int = 0,
    offset_y: int = 0,
    target_width: Optional[int] = None,
    target_height: Optional[int] = None,
    opacity: int = 255,
) -> Dict[str, Any]:
    """
    Merge a generated image as a new PixelLayer on top of an existing PSD.
    Supports:
      - mode="save_as": writes a new PSD copy at target_psd_path without modifying source_psd_path
      - mode="overwrite": atomically replaces source_psd_path with backup safety
    """
    src_abs = os.path.abspath(source_psd_path)
    dst_abs = src_abs if mode == "overwrite" else os.path.abspath(target_psd_path)
    os.makedirs(os.path.dirname(dst_abs), exist_ok=True)

    psd = PSDImage.open(src_abs)
    gen_img = Image.open(image_path).convert("RGBA")

    psd_w, psd_h = int(psd.width), int(psd.height)
    top, left = int(offset_y), int(offset_x)

    if placement == "fit_canvas":
        if gen_img.size != (psd_w, psd_h):
            gen_img = gen_img.resize((psd_w, psd_h), Image.Resampling.LANCZOS)
        top, left = 0, 0
    elif placement == "selection_bbox" and target_width and target_height:
        if gen_img.size != (int(target_width), int(target_height)):
            gen_img = gen_img.resize((int(target_width), int(target_height)), Image.Resampling.LANCZOS)
    elif placement == "center":
        left = (psd_w - gen_img.width) // 2
        top = (psd_h - gen_img.height) // 2
    # placement == "original" uses offset_x, offset_y as-is

    # Convert to match PSD color mode if needed while preserving alpha
    if str(psd.color_mode).endswith("GRAYSCALE"):
        gen_img = gen_img.convert("LA")

    new_layer = PixelLayer.frompil(
        gen_img,
        psd,
        name=layer_name or "Aritsia Generated",
        top=top,
        left=left,
        compression=Compression.RLE,
    )
    new_layer.opacity = max(0, min(255, int(opacity)))
    new_layer.visible = True
    psd.append(new_layer)

    # Atomic save via temporary file in destination directory
    fd, tmp_path = tempfile.mkstemp(prefix=".aritsia_merge_", suffix=".psd", dir=os.path.dirname(dst_abs))
    os.close(fd)
    try:
        psd.save(tmp_path)
        if mode == "overwrite":
            backup_path = dst_abs + ".aritsia.bak"
            shutil.copy2(dst_abs, backup_path)
            try:
                shutil.move(tmp_path, dst_abs)
                os.remove(backup_path)
            except Exception:
                # Restore backup if atomic move fails
                if os.path.exists(backup_path) and not os.path.exists(dst_abs):
                    shutil.move(backup_path, dst_abs)
                raise
        else:
            shutil.move(tmp_path, dst_abs)
    finally:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except Exception:
                pass

    return {
        "outputPath": dst_abs,
        "mode": mode,
        "layerName": new_layer.name,
        "canvasWidth": psd_w,
        "canvasHeight": psd_h,
        "layerWidth": int(gen_img.width),
        "layerHeight": int(gen_img.height),
        "left": left,
        "top": top,
    }


def create_sample_psd(output_path: str, width: int = 512, height: int = 512) -> Dict[str, Any]:
    """Utility for automated testing: create a multi-layer PSD file."""
    psd = PSDImage.new("RGBA", (width, height), color=(0, 0, 0, 0))
    bg = Image.new("RGBA", (width, height), (28, 32, 46, 255))
    fg = Image.new("RGBA", (width // 2, height // 2), (110, 164, 255, 220))
    psd.append(PixelLayer.frompil(bg, psd, name="Background", top=0, left=0))
    psd.append(PixelLayer.frompil(fg, psd, name="Character_Base", top=height // 4, left=width // 4))
    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    psd.save(output_path)
    return {"path": output_path, "width": width, "height": height}
