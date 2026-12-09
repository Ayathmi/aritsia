"""
Aritsia Persistent Python Worker
Speaks newline-delimited JSON-RPC over stdin/stdout so the Electron main process
can execute PSD/PNG/GIF/selection/merge tasks with near-zero latency.
"""

from __future__ import annotations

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

import image_engine
import office_engine
import psd_engine


def _ping(**_kwargs: Any) -> Dict[str, Any]:
    return {
        "ok": True,
        "pythonVersion": sys.version.split()[0],
        "pillowVersion": PIL.__version__,
        "psdToolsVersion": psd_tools.__version__,
    }


METHODS: Dict[str, Callable[..., Any]] = {
    "ping": _ping,
    "inspect_psd": psd_engine.inspect_psd,
    "export_psd_layers": psd_engine.export_psd_layers,
    "merge_image_into_psd": psd_engine.merge_image_into_psd,
    "create_sample_psd": psd_engine.create_sample_psd,
    "inspect_image": image_engine.inspect_image,
    "disassemble_gif": image_engine.disassemble_gif,
    "reassemble_gif": image_engine.reassemble_gif,
    "extract_selection": image_engine.extract_selection,
    "convert_to_png": image_engine.convert_to_png,
    "inspect_office_doc": office_engine.inspect_office_doc,
    "render_office_screenshots": office_engine.render_office_screenshots,
    "edit_office_doc": office_engine.edit_office_doc,
    "create_sample_office_docs": office_engine.create_sample_office_docs,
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
