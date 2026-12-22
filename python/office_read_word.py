"""Extract Word text and tables for document inspection and legacy conversion."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any, Dict, List

try:
    import docx  # type: ignore
except ImportError:
    docx = None  # type: ignore

try:
    import olefile  # type: ignore
except ImportError:
    olefile = None  # type: ignore


def _extract_legacy_doc_paragraphs(file_path: str) -> List[Dict[str, Any]]:
    raw_chunks: List[str] = []
    if olefile is not None and olefile.isOleFile(file_path):
        with olefile.OleFileIO(file_path) as ole:
            if ole.exists("WordDocument"):
                wd = ole.openstream("WordDocument").read()
                utf16_runs = re.findall(rb"(?:[\x20-\x7e\x0d\x0a\x09]\x00|[\x00-\xff][\x30-\x9f\xff]){6,}", wd)
                for run in utf16_runs:
                    try:
                        decoded = run.decode("utf-16le", errors="ignore").strip()
                        if len(decoded) >= 3:
                            raw_chunks.append(decoded)
                    except Exception:
                        pass
                if not raw_chunks:
                    ascii_runs = re.findall(rb"[\x20-\x7e\r\n\t]{8,}", wd)
                    for run in ascii_runs:
                        decoded = run.decode("latin-1", errors="ignore").strip()
                        if len(decoded) >= 4:
                            raw_chunks.append(decoded)
    else:
        raw = Path(file_path).read_bytes()
        text = raw.decode("utf-8", errors="ignore")
        if text.startswith("{\\rtf"):
            text = re.sub(r"\\[a-zA-Z]+\d* ?|[{}]", "", text)
        raw_chunks = [ln.strip() for ln in text.splitlines() if ln.strip()]

    paragraphs: List[Dict[str, Any]] = []
    seen = set()
    idx = 0
    for chunk in raw_chunks:
        for line in re.split(r"[\r\n\x0b\x0c]+", chunk):
            cleaned = re.sub(r"[\x00-\x08\x0e-\x1f]+", "", line).strip()
            if len(cleaned) < 2 or cleaned in seen:
                continue
            if cleaned.startswith(("Microsoft", "Word.Document", "Normal.dot", "Times New Roman", "Cambria", "Calibri")):
                continue
            seen.add(cleaned)
            paragraphs.append({"index": idx, "style": "Normal", "text": cleaned})
            idx += 1
            if idx >= 500:
                break
        if idx >= 500:
            break

    if not paragraphs:
        paragraphs.append({"index": 0, "style": "Normal", "text": "(Legacy .doc contains no extractable plain text)"})
    return paragraphs


def parse_word(file_path: str, ext: str) -> Dict[str, Any]:
    if ext == ".doc":
        paragraphs = _extract_legacy_doc_paragraphs(file_path)
        return {"paragraphs": paragraphs, "tables": []}

    if docx is None:
        raise RuntimeError("python-docx is not installed in Python runtime")

    doc = docx.Document(file_path)
    paragraphs: List[Dict[str, Any]] = []
    for p in doc.paragraphs:
        txt = (p.text or "").strip()
        if not txt:
            continue
        style_name = getattr(getattr(p, "style", None), "name", None) or "Normal"
        paragraphs.append({"index": len(paragraphs), "style": str(style_name), "text": txt})

    tables: List[Dict[str, Any]] = []
    for t_idx, tbl in enumerate(doc.tables):
        rows: List[List[str]] = []
        for row in tbl.rows[:120]:
            rows.append([(cell.text or "").strip().replace("\n", " ") for cell in row.cells[:24]])
        if rows:
            tables.append({"index": t_idx, "rows": rows})

    return {"paragraphs": paragraphs, "tables": tables}


def summarize_word(parsed: Dict[str, Any]) -> tuple[int, str]:
    parts: List[str] = []
    for p in parsed.get("paragraphs", []):
        style = p.get("style", "Normal")
        txt = p.get("text", "")
        if "Heading 1" in style:
            parts.append(f"# {txt}")
        elif "Heading 2" in style:
            parts.append(f"## {txt}")
        elif "Heading" in style:
            parts.append(f"### {txt}")
        else:
            parts.append(txt)
    for ti, tbl in enumerate(parsed.get("tables", [])):
        parts.append(f"\n[Table {ti + 1}]")
        for row in tbl.get("rows", [])[:40]:
            parts.append(" | ".join(row))
    return len(parsed["paragraphs"]) // 18 + 1, "\n".join(parts).strip()
