"""Dispatch read-only Office inspection and screenshot requests after validating the input."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Callable, Dict, NamedTuple, Optional

import security_limits
from office_output import PageRenderer, save_preview, save_screenshots
from office_read_excel import parse_excel, summarize_excel
from office_read_powerpoint import parse_powerpoint, summarize_powerpoint
from office_read_word import parse_word, summarize_word
from office_render_excel import render_excel_pages
from office_render_powerpoint import render_powerpoint_pages
from office_render_word import render_word_pages
from office_samples import create_sample_office_docs

__all__ = ["inspect_office_doc", "render_office_screenshots", "create_sample_office_docs"]


class _OfficeFormat(NamedTuple):
    """Bind the reader, summary and both preview sizes to one format family."""

    category: str
    parse: Callable[[str, str], Dict[str, Any]]
    summarize: Callable[[Dict[str, Any]], tuple[int, str]]
    render: PageRenderer
    preview_width: int
    screenshot_width: int


_WORD = _OfficeFormat("word", parse_word, summarize_word, render_word_pages, 960, 1080)
_EXCEL = _OfficeFormat("excel", parse_excel, summarize_excel, render_excel_pages, 1080, 1280)
_POWERPOINT = _OfficeFormat("powerpoint", parse_powerpoint, summarize_powerpoint, render_powerpoint_pages, 1080, 1280)
_LEGACY = {".doc": _WORD, ".xls": _EXCEL, ".ppt": _POWERPOINT}
_OOXML = {".docx": _WORD, ".xlsx": _EXCEL, ".pptx": _POWERPOINT}
_FORMATS = {**_LEGACY, **_OOXML}
OFFICE_EXTENSIONS = set(_FORMATS)


def _read_document(file_path: str) -> tuple[str, str, _OfficeFormat, Dict[str, Any]]:
    abs_path = os.path.abspath(file_path)
    if not os.path.isfile(abs_path):
        raise FileNotFoundError(f"Office document not found: {abs_path}")

    ext = Path(abs_path).suffix.lower()
    if ext not in OFFICE_EXTENSIONS:
        raise ValueError(f"Unsupported Office document extension: {ext}")
    security_limits.validate_file_size(abs_path, security_limits.MAX_OFFICE_FILE_BYTES, "Office document")
    if ext in _OOXML:
        security_limits.validate_zip_archive(abs_path)
    adapter = _FORMATS[ext]
    return abs_path, ext, adapter, adapter.parse(abs_path, ext)


def inspect_office_doc(
    file_path: str,
    thumb_dir: Optional[str] = None,
    render_preview: bool = True,
) -> Dict[str, Any]:
    abs_path, ext, adapter, parsed = _read_document(file_path)
    category = adapter.category
    count, summary_text = adapter.summarize(parsed)
    preview_path = None
    if render_preview and thumb_dir:
        preview_path = save_preview(abs_path, thumb_dir, parsed, adapter.render, adapter.preview_width)

    return {
        "path": abs_path,
        "name": Path(abs_path).name,
        "format": ext.lstrip("."),
        "category": category,
        "legacy": ext in _LEGACY,
        "pageCount": int(count),
        "summaryText": summary_text[:16000],
        "previewPath": preview_path,
        "word": parsed if category == "word" else None,
        "excel": parsed if category == "excel" else None,
        "powerpoint": parsed if category == "powerpoint" else None,
    }


def render_office_screenshots(
    file_path: str,
    output_dir: str,
    max_pages: int = 30,
    include_long_screenshot: bool = True,
) -> Dict[str, Any]:
    abs_path, _, adapter, parsed = _read_document(file_path)
    rendered = adapter.render(abs_path, parsed, adapter.screenshot_width, max_pages)
    return save_screenshots(abs_path, adapter.category, rendered, output_dir, include_long_screenshot)
