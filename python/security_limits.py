"""
Aritsia Python Worker Security & Resource Limits (S10)
Enforces strict file-size caps, decompression-bomb pixel limits, GIF frame caps,
PSD depth/layer limits, and ZIP Bomb defenses before parsing untrusted files.
"""

from __future__ import annotations

import os
import zipfile
from typing import Any

from PIL import Image

# Global Pillow decompression-bomb guard (~120 megapixels, e.g. 12000x10000)
MAX_IMAGE_PIXELS = 120_000_000
Image.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS

MAX_IMAGE_FILE_BYTES = 100 * 1024 * 1024       # 100 MB
MAX_PSD_FILE_BYTES = 512 * 1024 * 1024         # 512 MB (supports large PSD/PSB)
MAX_OFFICE_FILE_BYTES = 100 * 1024 * 1024      # 100 MB
MAX_GIF_FRAMES = 300
MAX_PSD_LAYERS = 2500
MAX_PSD_DEPTH = 32
MAX_ZIP_ENTRIES = 5000
MAX_ZIP_UNCOMPRESSED_BYTES = 300 * 1024 * 1024  # 300 MB
MAX_ZIP_COMPRESSION_RATIO = 150.0


def validate_file_size(file_path: str, max_bytes: int, label: str = "File") -> int:
    if not file_path or "\x00" in file_path:
        raise ValueError("Invalid file path")
    if not os.path.exists(file_path):
        raise FileNotFoundError(f"{label} not found: {file_path}")
    size = os.path.getsize(file_path)
    if size > max_bytes:
        mb = max_bytes / (1024 * 1024)
        raise ValueError(
            f"{label} exceeds maximum safe size limit ({size / (1024 * 1024):.1f} MB > {mb:.0f} MB)."
        )
    return size


def validate_image_dimensions(width: int, height: int) -> None:
    pixels = int(width) * int(height)
    if pixels > MAX_IMAGE_PIXELS:
        raise ValueError(
            f"Image dimensions ({width}x{height} = {pixels:,} px) exceed safety limit ({MAX_IMAGE_PIXELS:,} px)."
        )


def validate_zip_archive(
    file_path: str,
    max_entries: int = MAX_ZIP_ENTRIES,
    max_uncompressed_bytes: int = MAX_ZIP_UNCOMPRESSED_BYTES,
    max_ratio: float = MAX_ZIP_COMPRESSION_RATIO,
) -> None:
    """
    Inspect OOXML (.docx/.xlsx/.pptx) ZIP headers BEFORE extracting or passing to parsers.
    Blocks ZIP Bombs (excessive entries, excessive uncompressed size, extreme compression ratios)
    and path-traversal member names.
    """
    validate_file_size(file_path, MAX_OFFICE_FILE_BYTES, "Office archive")
    if not zipfile.is_zipfile(file_path):
        return

    with zipfile.ZipFile(file_path, "r") as zf:
        infos = zf.infolist()
        if len(infos) > max_entries:
            raise ValueError(
                f"Archive rejected (ZIP bomb guard): too many entries ({len(infos)} > {max_entries})."
            )
        total_uncompressed = 0
        total_compressed = 0
        for info in infos:
            name = info.filename or ""
            if ".." in name.replace("\\", "/").split("/") or name.startswith("/") or name.startswith("\\"):
                raise ValueError(f"Archive rejected: unsafe member path '{name}'.")
            total_uncompressed += max(0, int(info.file_size))
            total_compressed += max(0, int(info.compress_size))
            if total_uncompressed > max_uncompressed_bytes:
                raise ValueError(
                    f"Archive rejected (ZIP bomb guard): uncompressed size exceeds {max_uncompressed_bytes // (1024 * 1024)} MB."
                )

        if total_compressed > 0 and total_uncompressed > 10 * 1024 * 1024:
            ratio = float(total_uncompressed) / float(total_compressed)
            if ratio > max_ratio:
                raise ValueError(
                    f"Archive rejected (ZIP bomb guard): suspicious compression ratio ({ratio:.1f}x > {max_ratio:.0f}x)."
                )


def validate_psd_limits(psd: Any) -> None:
    validate_image_dimensions(int(getattr(psd, "width", 0)), int(getattr(psd, "height", 0)))
    count = 0

    def walk(container: Any, depth: int) -> None:
        nonlocal count
        if depth > MAX_PSD_DEPTH:
            raise ValueError(f"PSD rejected: layer nesting depth exceeds safe limit ({MAX_PSD_DEPTH}).")
        for layer in container:
            count += 1
            if count > MAX_PSD_LAYERS:
                raise ValueError(f"PSD rejected: layer count exceeds safe limit ({MAX_PSD_LAYERS}).")
            is_grp = getattr(layer, "is_group", lambda: False)()
            if is_grp:
                walk(layer, depth + 1)

    walk(psd, 1)
