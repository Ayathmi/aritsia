"""
Aritsia PSD Engine
Provides full PSD parsing, hierarchical layer/group tree inspection,
style-aware single-layer & group export (with/without Photoshop layer styles),
and non-destructive PSD merging (save-as copy or atomic overwrite).
"""

from __future__ import annotations

from datetime import datetime
import hashlib
import io
import math
import os
import shutil
import tempfile
import traceback
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from PIL import Image, ImageChops, ImageCms, ImageFilter
from psd_tools import PSDImage
from psd_tools.api.layers import Group, Layer, PixelLayer
from psd_tools.constants import BlendMode, Compression, Resource
import security_limits


_BLEND_MODE_MAP: Dict[str, BlendMode] = {
    "NORMAL": BlendMode.NORMAL,
    "MULTIPLY": BlendMode.MULTIPLY,
    "SCREEN": BlendMode.SCREEN,
    "OVERLAY": BlendMode.OVERLAY,
    "SOFT_LIGHT": BlendMode.SOFT_LIGHT,
    "HARD_LIGHT": BlendMode.HARD_LIGHT,
    "DARKEN": BlendMode.DARKEN,
    "LIGHTEN": BlendMode.LIGHTEN,
    "COLOR_DODGE": BlendMode.COLOR_DODGE,
    "COLOR_BURN": BlendMode.COLOR_BURN,
    "LINEAR_DODGE": BlendMode.LINEAR_DODGE,
    "DIFFERENCE": BlendMode.DIFFERENCE,
}


def _extract_icc_bytes(psd: PSDImage) -> Optional[bytes]:
    try:
        res = getattr(psd, "image_resources", None)
        if res and Resource.ICC_PROFILE in res:
            data = res.get_data(Resource.ICC_PROFILE)
            if isinstance(data, (bytes, bytearray)) and len(data) > 0:
                return bytes(data)
    except Exception:
        pass
    return None


def _describe_icc_profile(icc_bytes: Optional[bytes]) -> str:
    if not icc_bytes:
        return "sRGB (default)"
    try:
        prof = ImageCms.ImageCmsProfile(io.BytesIO(icc_bytes))
        desc = ImageCms.getProfileDescription(prof) or ImageCms.getProfileName(prof) or "Embedded ICC"
        return str(desc).strip()
    except Exception:
        return "Embedded ICC"


def _normalize_img_to_srgb(img: Image.Image, icc_bytes: Optional[bytes]) -> Image.Image:
    """Convert RGBA/RGB image with embedded Adobe RGB / Display P3 ICC profile cleanly to sRGB."""
    rgba = img.convert("RGBA")
    if not icc_bytes:
        return rgba
    try:
        src_prof = ImageCms.ImageCmsProfile(io.BytesIO(icc_bytes))
        desc = (ImageCms.getProfileDescription(src_prof) or "").lower()
        if "srgb" in desc:
            return rgba
        dst_prof = ImageCms.createProfile("sRGB")
        rgb = rgba.convert("RGB")
        converted = ImageCms.profileToProfile(rgb, src_prof, dst_prof, outputMode="RGB")
        converted = converted.convert("RGBA")
        converted.putalpha(rgba.getchannel("A"))
        return converted
    except Exception:
        return rgba


def _check_file_unlocked(file_path: str) -> None:
    if not os.path.exists(file_path):
        return
    try:
        with open(file_path, "r+b"):
            pass
    except PermissionError as exc:
        raise PermissionError(
            f"Target PSD is locked or open in another application (e.g., Photoshop): {file_path}"
        ) from exc


def _expand_layer_name_template(
    layer_name: str,
    name_template: Optional[str] = None,
    template_vars: Optional[Dict[str, str]] = None,
) -> str:
    if not name_template or not name_template.strip():
        return (layer_name or "Aritsia Generated").strip()
    tv = template_vars or {}
    now = datetime.now()
    subs = {
        "name": layer_name or "Aritsia",
        "role": tv.get("role") or tv.get("character") or "Char",
        "part": tv.get("part") or tv.get("layer") or "Layer",
        "date": now.strftime("%Y%m%d"),
        "time": now.strftime("%H%M%S"),
    }
    out = name_template
    for k, v in subs.items():
        out = out.replace("{" + k + "}", str(v))
        # Also support Chinese placeholders from audit spec: {角色}/{部位}/{日期}
    out = out.replace("{角色}", subs["role"]).replace("{部位}", subs["part"]).replace("{日期}", subs["date"])
    return out.strip() or layer_name or "Aritsia Generated"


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


def inspect_psd(
    psd_path: str,
    thumb_dir: Optional[str] = None,
    lazy_preview: bool = False,
) -> Dict[str, Any]:
    """Parse PSD/PSB header, ICC profile, full layer hierarchy, and optional preview thumbnail."""
    security_limits.validate_file_size(psd_path, security_limits.MAX_PSD_FILE_BYTES, "PSD/PSB")
    psd = PSDImage.open(psd_path)
    security_limits.validate_psd_limits(psd)
    icc_bytes = _extract_icc_bytes(psd)
    icc_desc = _describe_icc_profile(icc_bytes)
    stat = os.stat(psd_path)

    layers: List[Dict[str, Any]] = []
    raw_layers = list(psd)
    total = len(raw_layers)
    for rev_idx, layer in enumerate(reversed(raw_layers)):
        orig_idx = total - 1 - rev_idx
        layers.append(_build_layer_node(layer, [orig_idx]))

    preview_path: Optional[str] = None
    # F02: For very large PSDs (>80MB or >150 layers) when lazy_preview is requested, skip eager composite
    skip_composite = bool(lazy_preview and (stat.st_size > 80 * 1024 * 1024 or total > 150))
    if thumb_dir and not skip_composite:
        os.makedirs(thumb_dir, exist_ok=True)
        h = hashlib.md5(f"{psd_path}:{stat.st_mtime}".encode("utf-8")).hexdigest()[:12]
        preview_path = os.path.join(thumb_dir, f"psd_preview_{h}.png")
        if not os.path.exists(preview_path):
            try:
                comp = psd.composite()
                if comp is not None:
                    comp = _normalize_img_to_srgb(comp, icc_bytes)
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
        "iccProfile": icc_desc,
        "isPsb": Path(psd_path).suffix.lower() == ".psb" or int(getattr(psd, "version", 1)) == 2,
        "mtimeMs": int(stat.st_mtime * 1000),
        "fileSize": int(stat.st_size),
        "layerCount": sum(1 for _ in psd.descendants()),
        "layers": layers,
        "previewPath": preview_path,
    }


def render_psd_layer_thumb(
    psd_path: str,
    layer_id: str,
    thumb_dir: str,
    max_dim: int = 160,
    max_size: Optional[int] = None,
) -> Dict[str, Any]:
    """F02: On-demand lazy thumbnail renderer for a single PSD layer/group."""
    security_limits.validate_file_size(psd_path, security_limits.MAX_PSD_FILE_BYTES, "PSD/PSB")
    psd = PSDImage.open(psd_path)
    layer = _find_layer_by_id(psd, layer_id)
    if layer is None:
        raise ValueError(f"Layer not found: {layer_id}")
    icc_bytes = _extract_icc_bytes(psd)
    os.makedirs(thumb_dir, exist_ok=True)
    dim = max(32, min(512, int(max_size if max_size is not None else max_dim)))
    h = hashlib.md5(f"{psd_path}:{layer_id}:{dim}:{os.path.getmtime(psd_path)}".encode("utf-8")).hexdigest()[:12]
    out_path = os.path.join(thumb_dir, f"layer_thumb_{h}.png")
    if not os.path.exists(out_path):
        img = _render_layer_image(psd, layer, apply_styles=False, keep_canvas_size=False)
        img = _normalize_img_to_srgb(img, icc_bytes)
        img.thumbnail((dim, dim), Image.Resampling.LANCZOS)
        img.save(out_path, "PNG")
        w, ht = img.size
    else:
        with Image.open(out_path) as existing:
            w, ht = existing.size
    return {"layerId": layer_id, "previewPath": out_path, "thumbPath": out_path, "width": w, "height": ht}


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
    security_limits.validate_file_size(psd_path, security_limits.MAX_PSD_FILE_BYTES, "PSD/PSB")
    psd = PSDImage.open(psd_path)
    icc_bytes = _extract_icc_bytes(psd)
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
        # F02: Normalize ICC color profile (Adobe RGB / Display P3 -> sRGB) to avoid color drift
        img = _normalize_img_to_srgb(img, icc_bytes)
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


def _find_parent_and_index(psd: PSDImage, node_id: str) -> Tuple[Any, int, Optional[Layer]]:
    if not node_id:
        return psd, len(psd), None
    parts = [int(p) for p in node_id.split(".") if p != ""]
    if not parts:
        return psd, len(psd), None
    parent: Any = psd
    for idx in parts[:-1]:
        if idx < 0 or idx >= len(parent):
            return psd, len(psd), None
        parent = parent[idx]
    last_idx = parts[-1]
    if last_idx < 0 or last_idx >= len(parent):
        return parent, len(parent), None
    return parent, last_idx, parent[last_idx]


def list_psd_backups(source_psd_path: str, backup_dir: Optional[str] = None) -> List[Dict[str, Any]]:
    src_abs = os.path.abspath(source_psd_path)
    stem = _safe_name(Path(src_abs).stem)
    bdir = backup_dir or os.path.join(os.path.dirname(src_abs), ".aritsia_psd_backups")
    if not os.path.isdir(bdir):
        return []
    items: List[Dict[str, Any]] = []
    prefix = f"{stem}__backup_"
    for name in os.listdir(bdir):
        if name.startswith(prefix) and name.lower().endswith(".psd"):
            full = os.path.join(bdir, name)
            try:
                st = os.stat(full)
                items.append({
                    "path": full,
                    "name": name,
                    "size": int(st.st_size),
                    "mtimeMs": int(st.st_mtime * 1000),
                })
            except Exception:
                pass
    items.sort(key=lambda x: (x["mtimeMs"], x["name"]), reverse=True)
    return items


def _create_timestamped_backup(source: str, backup_dir: Optional[str]) -> str:
    """Reserve a unique recovery point even for several writes in the same clock tick."""
    directory = backup_dir or os.path.join(os.path.dirname(source), ".aritsia_psd_backups")
    os.makedirs(directory, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
    prefix = f"{_safe_name(Path(source).stem)}__backup_{stamp}_"
    with open(source, "rb") as original:
        backup = tempfile.NamedTemporaryFile(dir=directory, prefix=prefix, suffix=".psd", delete=False)
        try:
            with backup:
                shutil.copyfileobj(original, backup)
        except BaseException:
            os.unlink(backup.name)
            raise
    return backup.name


def _prune_psd_backups(source: str, backup_dir: Optional[str], retention: int, *protected: str) -> None:
    """Count the selected restore point and fresh snapshot toward the limit, but never prune them."""
    backups = list_psd_backups(source, backup_dir)
    surplus = len(backups) - retention
    if surplus <= 0:
        return
    retained = {Path(path).resolve() for path in protected}
    for item in reversed(backups):
        path = Path(item["path"])
        if path.resolve() in retained:
            continue
        try:
            path.unlink()
        except OSError:
            continue
        surplus -= 1
        if not surplus:
            break


def restore_psd_backup(
    backup_path: str,
    target_psd_path: str,
    backup_dir: Optional[str] = None,
) -> Dict[str, Any]:
    if not os.path.isfile(backup_path):
        raise FileNotFoundError(f"Backup PSD not found: {backup_path}")
    dst_abs = os.path.abspath(target_psd_path)
    _check_file_unlocked(dst_abs)
    pre_backup = None
    if os.path.isfile(dst_abs):
        if os.path.samefile(backup_path, dst_abs):
            raise shutil.SameFileError("Select a backup different from the target PSD.")
        pre_backup = _create_timestamped_backup(dst_abs, backup_dir)

    fd, staged = tempfile.mkstemp(prefix=".aritsia_restore_", suffix=".psd", dir=os.path.dirname(dst_abs))
    os.close(fd)
    try:
        shutil.copy2(backup_path, staged)
        os.replace(staged, dst_abs)
    finally:
        Path(staged).unlink(missing_ok=True)
    if pre_backup:
        _prune_psd_backups(dst_abs, backup_dir, 10, pre_backup, backup_path)
    return {
        "ok": True,
        "targetPath": dst_abs,
        "restoredPath": dst_abs,
        "fromBackup": os.path.abspath(backup_path),
        "preRestoreBackup": pre_backup,
    }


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
    target_group_id: Optional[str] = None,
    target_layer_id: Optional[str] = None,
    insert_position: str = "top",
    blend_mode: Optional[str] = None,
    clipping: bool = False,
    name_template: Optional[str] = None,
    template_vars: Optional[Dict[str, str]] = None,
    role_name: Optional[str] = None,
    part_name: Optional[str] = None,
    expected_mtime_ms: Optional[int] = None,
    backup_dir: Optional[str] = None,
    backup_retention: int = 5,
) -> Dict[str, Any]:
    """
    F01: Non-destructive precise PSD layer merge with:
      - Pre-merge lock detection & optional version mtime verification
      - Timestamped automatic backup retention on overwrite mode
      - Targeted group/position insertion (top, above_layer, below_layer, replace_layer, clipping_mask)
      - Inherited coordinates/opacity/blend_mode when replacing an existing layer
      - Layer naming template expansion (e.g. AI_{角色}_{部位}_{日期})
    """
    src_abs = os.path.abspath(source_psd_path)
    dst_abs = src_abs if mode == "overwrite" else os.path.abspath(target_psd_path)
    security_limits.validate_file_size(src_abs, security_limits.MAX_PSD_FILE_BYTES, "PSD/PSB")
    security_limits.validate_file_size(image_path, security_limits.MAX_IMAGE_FILE_BYTES, "Image")
    os.makedirs(os.path.dirname(dst_abs), exist_ok=True)

    # Pre-merge checks (F01 / DeepSeek F03)
    if mode == "overwrite":
        _check_file_unlocked(dst_abs)
        if expected_mtime_ms is not None and os.path.exists(dst_abs):
            actual_ms = int(os.path.getmtime(dst_abs) * 1000)
            if abs(actual_ms - int(expected_mtime_ms)) > 2000:
                raise RuntimeError(
                    f"Target PSD was modified externally since inspection (expected={expected_mtime_ms}, actual={actual_ms}). Please re-inspect or save as a new copy."
                )

    psd = PSDImage.open(src_abs)
    gen_img = Image.open(image_path).convert("RGBA")

    psd_w, psd_h = int(psd.width), int(psd.height)
    top, left = int(offset_y), int(offset_x)

    ref_parent: Any = psd
    ref_index: int = len(psd)
    ref_layer: Optional[Layer] = None

    if target_layer_id:
        ref_parent, ref_index, ref_layer = _find_parent_and_index(psd, target_layer_id)
    elif target_group_id:
        grp = _find_layer_by_id(psd, target_group_id)
        if isinstance(grp, Group):
            ref_parent = grp
            ref_index = len(grp)

    # Inherit target layer geometry & attributes when replacing a layer in-place
    effective_opacity = max(0, min(255, int(opacity)))
    effective_blend = blend_mode
    effective_clipping = bool(clipping or insert_position == "clipping_mask")
    merged_vars = dict(template_vars or {})
    if role_name:
        merged_vars["role"] = role_name
        merged_vars["角色"] = role_name
    if part_name:
        merged_vars["part"] = part_name
        merged_vars["部位"] = part_name
    final_name = _expand_layer_name_template(layer_name, name_template, merged_vars)

    if insert_position == "replace_layer" and ref_layer is not None:
        rb = getattr(ref_layer, "bbox", (0, 0, psd_w, psd_h))
        rw = max(1, int(rb[2] - rb[0]))
        rh = max(1, int(rb[3] - rb[1]))
        left, top = int(rb[0]), int(rb[1])
        if gen_img.size != (rw, rh):
            gen_img = gen_img.resize((rw, rh), Image.Resampling.LANCZOS)
        if not name_template and (not layer_name or layer_name == "Aritsia Generated"):
            final_name = str(getattr(ref_layer, "name", final_name))
        if blend_mode is None:
            effective_blend = str(getattr(ref_layer, "blend_mode", "NORMAL")).replace("BlendMode.", "")
        effective_clipping = bool(getattr(ref_layer, "clipping", effective_clipping))
    elif placement == "fit_canvas":
        if gen_img.size != (psd_w, psd_h):
            gen_img = gen_img.resize((psd_w, psd_h), Image.Resampling.LANCZOS)
        top, left = 0, 0
    elif placement == "selection_bbox" and target_width and target_height:
        if gen_img.size != (int(target_width), int(target_height)):
            gen_img = gen_img.resize((int(target_width), int(target_height)), Image.Resampling.LANCZOS)
    elif placement == "center":
        left = (psd_w - gen_img.width) // 2
        top = (psd_h - gen_img.height) // 2

    if str(psd.color_mode).endswith("GRAYSCALE"):
        gen_img = gen_img.convert("LA")

    new_layer = PixelLayer.frompil(
        gen_img,
        psd,
        name=final_name,
        top=top,
        left=left,
        compression=Compression.RLE,
    )
    new_layer.opacity = effective_opacity
    new_layer.visible = True
    if effective_blend and effective_blend.upper() in _BLEND_MODE_MAP:
        try:
            new_layer.blend_mode = _BLEND_MODE_MAP[effective_blend.upper()]
        except Exception:
            pass
    if effective_clipping:
        try:
            new_layer.clipping = True
        except Exception:
            pass

    # Insert at precise position in PSD/Group (remember PSD order is bottom=0 -> top=len-1)
    if insert_position == "replace_layer" and ref_layer is not None and 0 <= ref_index < len(ref_parent):
        ref_parent[ref_index] = new_layer
    elif insert_position in ("above_layer", "clipping_mask") and ref_layer is not None:
        ref_parent.insert(min(len(ref_parent), ref_index + 1), new_layer)
    elif insert_position == "below_layer" and ref_layer is not None:
        ref_parent.insert(max(0, ref_index), new_layer)
    else:
        ref_parent.append(new_layer)

    # Create persistent timestamped backup before overwrite
    saved_backup_path: Optional[str] = None
    if mode == "overwrite":
        keep = max(1, int(backup_retention or 5))
        saved_backup_path = _create_timestamped_backup(dst_abs, backup_dir)

    fd, tmp_path = tempfile.mkstemp(prefix=".aritsia_merge_", suffix=".psd", dir=os.path.dirname(dst_abs))
    os.close(fd)
    try:
        psd.save(tmp_path)
        os.replace(tmp_path, dst_abs)
    except Exception as exc:
        raise RuntimeError(
            f"PSD merge failed: {exc}. Generated image preserved at: {image_path}"
            + (f" | Backup preserved at: {saved_backup_path}" if saved_backup_path else "")
        ) from exc
    finally:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except Exception:
                pass

    if saved_backup_path:
        _prune_psd_backups(dst_abs, backup_dir, keep, saved_backup_path)

    return {
        "outputPath": dst_abs,
        "mode": mode,
        "layerName": new_layer.name,
        "insertPosition": insert_position,
        "backupPath": saved_backup_path,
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
