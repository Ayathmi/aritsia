"""
Aritsia Persistent Python Worker
Speaks newline-delimited JSON-RPC over stdin/stdout so the Electron main process
can execute PSD/PNG/GIF/selection/merge tasks with near-zero latency.
"""

from __future__ import annotations

import hashlib
import json
import os
import sys
import traceback
from typing import Any, Callable, Dict

# Windows embeddable Python ignores PYTHONPATH when a ._pth file exists;
# explicitly register this script's directory so sibling modules always resolve.
_SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)

import PIL
import psd_tools

import security_limits  # noqa: F401 - initializes global Image.MAX_IMAGE_PIXELS guard
from generated_image_copy import copy_generated_image_to_workspace, resolve_workspace_image
import image_engine
import office_edit
import office_engine
import psd_engine


def _ping(**_kwargs: Any) -> Dict[str, Any]:
    return {
        "ok": True,
        "pythonVersion": sys.version.split()[0],
        "pillowVersion": PIL.__version__,
        "psdToolsVersion": psd_tools.__version__,
    }


def _review_file_versions(file_paths: list[str]) -> dict[str, str]:
    """Fingerprint resolved local inputs only. The reviewer receives no file contents."""
    versions = {}
    for path in file_paths:
        if not os.path.isfile(path):
            raise ValueError("A reviewed file is missing.")
        with open(path, "rb") as source:
            digest = hashlib.sha256()
            for block in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(block)
            versions[path] = digest.hexdigest()
    return versions


METHODS: Dict[str, Callable[..., Any]] = {
    "review_file_versions": _review_file_versions,
    "ping": _ping,
    "inspect_psd": psd_engine.inspect_psd,
    "render_psd_layer_thumb": psd_engine.render_psd_layer_thumb,
    "export_psd_layers": psd_engine.export_psd_layers,
    "merge_image_into_psd": psd_engine.merge_image_into_psd,
    "list_psd_backups": psd_engine.list_psd_backups,
    "restore_psd_backup": psd_engine.restore_psd_backup,
    "create_sample_psd": psd_engine.create_sample_psd,
    "inspect_image": image_engine.inspect_image,
    "render_album_thumbnail": image_engine.render_album_thumbnail,
    "disassemble_gif": image_engine.disassemble_gif,
    "reassemble_gif": image_engine.reassemble_gif,
    "analyze_gif_continuity": image_engine.analyze_gif_continuity,
    "extract_selection": image_engine.extract_selection,
    "prepare_outpaint_canvas": image_engine.prepare_outpaint_canvas,
    "apply_ai_provenance_png": image_engine.apply_ai_provenance_png,
    "convert_to_png": image_engine.convert_to_png,
    "copy_generated_image_to_workspace": copy_generated_image_to_workspace,
    "resolve_workspace_image": resolve_workspace_image,
    "inspect_office_doc": office_engine.inspect_office_doc,
    "render_office_screenshots": office_engine.render_office_screenshots,
    "create_sample_office_docs": office_engine.create_sample_office_docs,
    "copy_office_working_document": office_edit.copy_office_working_document,
    "create_office_working_document": office_edit.create_office_working_document,
    "read_office_structure": office_edit.read_office_structure,
    "resolve_office_working_document": office_edit.resolve_office_working_document,
    "resolve_workspace_office_document": office_edit.resolve_workspace_office_document,
    "edit_office_working_document": office_edit.edit_office_working_document,
    "export_office_working_document": office_edit.export_office_working_document,
    "inspect_pdf_document": office_edit.inspect_pdf_document,
}


def handle_request(req: Dict[str, Any]) -> Dict[str, Any]:
    req_id = req.get("id")
    method = req.get("method")
    params = req.get("params") or {}

    if method not in METHODS:
        return {
            "id": req_id,
            "ok": False,
            "error": f"Unknown method: {method}",
        }

    try:
        # Check again after acquiring the command queue's lock on the working copy.
        approved = params.pop("_approved_sources", None)
        if approved and _review_file_versions(list(approved)) != approved:
            raise ValueError("Reviewed file changed. Request a fresh approval.")
        result = METHODS[method](**params)
        return {
            "id": req_id,
            "ok": True,
            "result": result,
        }
    except Exception as exc:
        return {
            "id": req_id,
            "ok": False,
            "error": str(exc),
            "traceback": traceback.format_exc(),
        }


def handle_request_json(req_json: str) -> str:
    """In-process JSON string entrypoint for Android Chaquopy bridge."""
    try:
        req = json.loads(req_json)
    except json.JSONDecodeError as exc:
        return json.dumps({"id": None, "ok": False, "error": f"Invalid JSON: {exc}"}, ensure_ascii=False)
    resp = handle_request(req)
    return json.dumps(resp, ensure_ascii=False)


def main() -> None:
    # Ensure UTF-8 stdio on Windows regardless of system codepage
    if hasattr(sys.stdin, "reconfigure"):
        sys.stdin.reconfigure(encoding="utf-8")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    # Signal ready immediately
    sys.stdout.write(json.dumps({"event": "ready", "info": _ping()}, ensure_ascii=False) + "\n")
    sys.stdout.flush()

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except json.JSONDecodeError as exc:
            sys.stdout.write(json.dumps({"id": None, "ok": False, "error": f"Invalid JSON: {exc}"}) + "\n")
            sys.stdout.flush()
            continue

        resp = handle_request(req)
        sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
