"""Edit explicitly created Office working copies inside the active workspace."""

from __future__ import annotations

import os
import re
import shutil
import tempfile
from pathlib import Path
from uuid import uuid4

from security_limits import MAX_OFFICE_FILE_BYTES, validate_file_size, validate_zip_archive

EDITABLE_EXTENSIONS = {".docx", ".xlsx", ".pptx", ".pdf"}
LEGACY_EXTENSIONS = {".doc", ".xls", ".ppt"}
COPY_ID = re.compile(r"[0-9a-f]{32}\Z")
WORKING_DIRECTORY = "Aritsia Office"
RESERVED_FILE_STEMS = {"CON", "PRN", "AUX", "NUL", *(f"{kind}{i}" for kind in ("COM", "LPT") for i in range(1, 10))}


def _workspace(workspace_root):
    root = Path(workspace_root).resolve(strict=True)
    if not root.is_dir():
        raise ValueError("An existing workspace directory is required.")
    return root


def _inside_directory(path, parent):
    if path.is_symlink() or path.resolve() != path or path.parent != parent:
        raise ValueError("Office workspace path points outside its own directory.")
    return path


def _validate_document(path):
    if not path.is_file() or path.is_symlink():
        raise ValueError("The Office document is missing or is a symbolic link.")
    suffix = path.suffix.lower()
    if suffix not in EDITABLE_EXTENSIONS | LEGACY_EXTENSIONS:
        raise ValueError("Unsupported Office document type.")
    validate_file_size(str(path), MAX_OFFICE_FILE_BYTES, "Office document")
    if suffix in {".docx", ".xlsx", ".pptx"}:
        validate_zip_archive(str(path))
    elif suffix == ".pdf":
        with path.open("rb") as handle:
            if not handle.read(1024).lstrip().startswith(b"%PDF-"):
                raise ValueError("The file is not a PDF.")
    return suffix


def _safe_name(name, suffix):
    if not isinstance(name, str):
        raise ValueError("A filename is required.")
    name = name.strip()
    if (
        not name
        or len(name) > 140
        or name in {".", ".."}
        or name.endswith(".")
        or re.search(r'[<>:"/\\|?*\x00-\x1f]', name)
        or name.split(".", 1)[0].upper() in RESERVED_FILE_STEMS
    ):
        raise ValueError("Use a plain Office filename without a directory or reserved characters.")
    ext = Path(name).suffix.lower()
    if ext and ext != suffix:
        raise ValueError(f"The filename must use the {suffix} extension.")
    return name if ext else name + suffix


def _working_copy(workspace_root, working_copy_id):
    if not isinstance(working_copy_id, str) or not COPY_ID.fullmatch(working_copy_id):
        raise ValueError("A valid Office working copy identifier is required.")
    root = _workspace(workspace_root)
    directory = _inside_directory(root / WORKING_DIRECTORY, root)
    entry = _inside_directory(directory / working_copy_id, directory)
    if not entry.is_dir():
        raise ValueError("The Office working copy does not exist in this workspace.")
    files = [
        child for child in entry.iterdir()
        if child.suffix.lower() in EDITABLE_EXTENSIONS | LEGACY_EXTENSIONS
    ]
    if len(files) != 1:
        raise ValueError("The Office working copy is missing or ambiguous.")
    result = _inside_directory(files[0], entry)
    _validate_document(result)
    return result


def _copy_result(path, copy_id):
    return {
        "workingCopyId": copy_id,
        "name": path.name,
        "format": path.suffix[1:].lower(),
        "relativePath": str(Path(WORKING_DIRECTORY, copy_id, path.name).as_posix()),
    }


def _copy_exclusive(source, target):
    with source.open("rb") as src:
        created = False
        try:
            with target.open("xb") as out:
                created = True
                shutil.copyfileobj(src, out)
        except BaseException:
            if created:
                target.unlink(missing_ok=True)
            raise


def copy_office_working_document(workspace_root, source_path, convert_legacy=False):
    root = _workspace(workspace_root)
    source = Path(source_path)
    suffix = _validate_document(source)
    name = _safe_name(source.name, suffix)
    directory = _inside_directory(root / WORKING_DIRECTORY, root)
    directory.mkdir(exist_ok=True)
    copy_id = uuid4().hex
    entry = _inside_directory(directory / copy_id, directory)
    entry.mkdir()
    try:
        target = _inside_directory(entry / name, entry)
        _copy_exclusive(source, target)
        if convert_legacy and suffix in LEGACY_EXTENSIONS:
            target = _convert_legacy_document(target)
    except BaseException:
        shutil.rmtree(entry)
        raise
    return {
        **_copy_result(target, copy_id),
        "convertedFrom": suffix[1:] if target.suffix != suffix else None,
    }


def resolve_office_working_document(workspace_root, working_copy_id):
    source = _working_copy(workspace_root, working_copy_id)
    return {**_copy_result(source, working_copy_id), "path": str(source)}


def resolve_workspace_office_document(workspace_root, workspace_file):
    root = _workspace(workspace_root)
    parts = workspace_file.split("/")
    if any(not part or part in {".", ".."} or re.search(r"[:\\\x00-\x1f]", part) for part in parts):
        raise ValueError("Use a file path relative to the active workspace.")
    source = root.joinpath(*parts)
    resolved = source.resolve(strict=True)
    if not resolved.is_relative_to(root) or source.is_symlink():
        raise ValueError("Office file is outside the active workspace.")
    _validate_document(resolved)
    return {"path": str(resolved)}


def export_office_working_document(workspace_root, working_copy_id, output_name=None):
    source = _working_copy(workspace_root, working_copy_id)
    target_root = _workspace(workspace_root)
    name = _safe_name(
        output_name if output_name is not None else f"{source.stem}_edited{source.suffix}",
        source.suffix.lower(),
    )
    target = _inside_directory(target_root / name, target_root)
    try:
        _copy_exclusive(source, target)
    except FileExistsError:
        raise ValueError("An item with that export name already exists in the workspace.")
    return {"name": name, "relativePath": name, "format": source.suffix[1:].lower(), "path": str(target)}


def _convert_legacy_document(source):
    import docx
    import openpyxl
    from pptx import Presentation
    from office_engine import _parse_word, _parse_powerpoint
    import xlrd

    suffix = source.suffix.lower()
    if suffix == ".doc":
        parsed = _parse_word(str(source), suffix)
        document = docx.Document()
        for paragraph in parsed["paragraphs"]:
            document.add_paragraph(paragraph["text"])
        target = source.with_suffix(".docx")
        document.save(target)
    elif suffix == ".xls":
        old_workbook = xlrd.open_workbook(str(source), on_demand=True)
        workbook = openpyxl.Workbook()
        workbook.remove(workbook.active)
        try:
            if sum(sheet.nrows * sheet.ncols for sheet in old_workbook.sheets()) > 100_000:
                raise ValueError("This legacy workbook is too large for automatic conversion.")
            for index, old_sheet in enumerate(old_workbook.sheets(), 1):
                try:
                    sheet = workbook.create_sheet(old_sheet.name)
                except ValueError:
                    sheet = workbook.create_sheet(f"Sheet {index}")
                for row in old_sheet.get_rows():
                    sheet.append([cell.value if cell.ctype != xlrd.XL_CELL_EMPTY else None for cell in row])
                # Preserve strings as strings instead of interpreting imported text as formulas.
                for row in sheet.iter_rows():
                    for cell in row:
                        if cell.data_type == "f":
                            cell.data_type = "s"
            target = source.with_suffix(".xlsx")
            workbook.save(target)
        finally:
            old_workbook.release_resources()
            workbook.close()
    else:
        parsed = _parse_powerpoint(str(source), suffix)
        document = Presentation()
        for item in parsed["slides"]:
            slide = document.slides.add_slide(document.slide_layouts[1])
            slide.shapes.title.text = item.get("title", "")
            slide.placeholders[1].text = "\n".join(item.get("texts", []))
        target = source.with_suffix(".pptx")
        document.save(target)
    source.unlink()
    return target


def _text(operation, key, *, nonempty=False):
    value = operation.get(key)
    if not isinstance(value, str) or len(value) > 32_000 or (nonempty and not value):
        raise ValueError(f"{key} must be valid text of up to 32000 characters.")
    return value


def _index(operation, key, length):
    value = operation.get(key)
    if type(value) is not int or not 1 <= value <= length:
        raise ValueError(f"{key} must be an existing 1-based index.")
    return value - 1


def _set_paragraph_text(paragraph, text):
    if paragraph.runs:
        paragraph.runs[0].text = text
        for run in paragraph.runs[1:]:
            run.text = ""
    else:
        paragraph.add_run(text)


def _edit_word(source, dest, operations):
    from docx import Document

    document = Document(source)
    for operation in operations:
        action = operation.get("action")
        if action == "append_paragraph":
            text = _text(operation, "text")
            if "style" in operation:
                document.add_paragraph(text, style=_text(operation, "style", nonempty=True))
            else:
                document.add_paragraph(text)
        elif action == "set_paragraph":
            # Keep indexes aligned with the nonempty paragraphs returned by Office inspection.
            paragraphs = [paragraph for paragraph in document.paragraphs if paragraph.text.strip()]
            paragraph = paragraphs[_index(operation, "paragraph", len(paragraphs))]
            _set_paragraph_text(paragraph, _text(operation, "text"))
        elif action == "set_table_cell":
            table = document.tables[_index(operation, "table", len(document.tables))]
            row = table.rows[_index(operation, "row", len(table.rows))]
            cell = row.cells[_index(operation, "column", len(row.cells))]
            cell.text = _text(operation, "text")
        else:
            raise ValueError("Unknown Word operation.")
    document.save(dest)


def _edit_excel(source, dest, operations):
    from openpyxl import load_workbook
    from openpyxl.utils.cell import coordinate_from_string, column_index_from_string

    workbook = load_workbook(source, keep_links=False)
    try:
        for operation in operations:
            action = operation.get("action")
            if action == "add_sheet":
                sheet_name = _text(operation, "sheet", nonempty=True)
                if len(sheet_name) > 31 or sheet_name in workbook.sheetnames:
                    raise ValueError("Choose a unique sheet name of up to 31 characters.")
                workbook.create_sheet(sheet_name)
                continue
            if action not in {"set_cell", "set_formula", "clear_cell"}:
                raise ValueError("Unknown Excel operation.")
            sheet = workbook[_text(operation, "sheet", nonempty=True)]
            coordinate = _text(operation, "cell", nonempty=True)
            col_letter, row = coordinate_from_string(coordinate)
            column = column_index_from_string(col_letter)
            if column > 16384 or row > 1048576:
                raise ValueError("The Excel cell address is outside the worksheet bounds.")
            cell = sheet.cell(row=row, column=column)
            if action == "clear_cell":
                cell.value = None
            elif action == "set_formula":
                formula = _text(operation, "formula", nonempty=True)
                if not formula.startswith("=") or re.search(r"[\[\]|]|\b(?:WEBSERVICE|RTD|HYPERLINK)\s*\(", formula, re.I):
                    raise ValueError("Formulas must start with '=' and reference only local workbook data.")
                cell.value = formula
            else:
                value = operation.get("value")
                if value is not None and not isinstance(value, (str, bool, int, float)):
                    raise ValueError("An Excel cell value must be text, a number, boolean or null.")
                if isinstance(value, str):
                    value = _text(operation, "value")
                cell.value = value
                if cell.data_type == "f":
                    cell.data_type = "s"
        workbook.save(dest)
    finally:
        workbook.close()


def _edit_powerpoint(source, dest, operations):
    from pptx import Presentation

    document = Presentation(source)
    for operation in operations:
        action = operation.get("action")
        if action == "append_slide":
            slide = document.slides.add_slide(document.slide_layouts[1])
            slide.shapes.title.text = _text(operation, "title")
            slide.placeholders[1].text = _text(operation, "text")
        elif action == "set_shape_text":
            slide = document.slides[_index(operation, "slide", len(document.slides))]
            shape = slide.shapes[_index(operation, "shape", len(slide.shapes))]
            if not shape.has_text_frame:
                raise ValueError("The selected slide shape does not have a text frame.")
            shape.text_frame.text = _text(operation, "text")
        elif action == "set_notes":
            slide = document.slides[_index(operation, "slide", len(document.slides))]
            notes = slide.notes_slide.notes_text_frame
            if notes is None:
                raise ValueError("The slide has no notes text frame.")
            notes.text = _text(operation, "text")
        else:
            raise ValueError("Unknown PowerPoint operation.")
    document.save(dest)


def _edit_pdf(source, dest, operations):
    from pypdf import PdfReader, PdfWriter
    from pypdf.annotations import FreeText

    with source.open("rb") as handle:
        reader = PdfReader(handle)
        if reader.is_encrypted:
            raise ValueError("Encrypted PDFs cannot be edited.")
        writer = PdfWriter(clone_from=reader)
        for operation in operations:
            action = operation.get("action")
            if action not in {"rotate_page", "add_text_annotation", "set_form_field"}:
                raise ValueError("Unknown PDF operation.")
            page_index = _index(operation, "page", len(writer.pages))
            page = writer.pages[page_index]
            if action == "rotate_page":
                rotation = operation.get("degrees")
                if type(rotation) is not int or rotation not in {-270, -180, -90, 90, 180, 270}:
                    raise ValueError("PDF rotation must be a nonzero multiple of 90 degrees up to 270.")
                page.rotate(rotation)
            elif action == "add_text_annotation":
                rect = operation.get("rect")
                if not isinstance(rect, list) or len(rect) != 4 or any(type(v) not in {float, int} for v in rect):
                    raise ValueError("Annotation rect must be [left, bottom, right, top] in PDF points.")
                left, bottom, right, top = rect
                box = page.mediabox
                if not (float(box.left) <= left < right <= float(box.right)
                        and float(box.bottom) <= bottom < top <= float(box.top)):
                    raise ValueError("Annotation rectangle must fit within the page bounds.")
                annotation = FreeText(
                    text=_text(operation, "text", nonempty=True), rect=tuple(rect),
                    font_color="000000", background_color="FFF2B3"
                )
                writer.add_annotation(page_index, annotation)
            else:
                name = _text(operation, "field", nonempty=True)
                value = _text(operation, "text")
                fields = reader.get_fields() or {}
                if name not in fields:
                    raise ValueError("No PDF form field exists with that name.")
                writer.update_page_form_field_values(page, {name: value}, auto_regenerate=False)
        with dest.open("wb") as handle:
            writer.write(handle)


def edit_office_working_document(workspace_root, working_copy_id, operations):
    source = _working_copy(workspace_root, working_copy_id)
    edit = {
        ".docx": _edit_word, ".xlsx": _edit_excel, ".pptx": _edit_powerpoint, ".pdf": _edit_pdf
    }.get(source.suffix.lower())
    if not edit:
        raise ValueError("Copy this legacy document again with convert_legacy enabled to edit it.")
    if not isinstance(operations, list) or not 1 <= len(operations) <= 100:
        raise ValueError("Supply between 1 and 100 Office edit operations.")
    if not all(isinstance(operation, dict) for operation in operations):
        raise ValueError("Each Office edit operation must be an object.")
    with tempfile.NamedTemporaryFile(dir=source.parent, suffix=".tmp", delete=False) as temp:
        dest = Path(temp.name)
    try:
        before = source.stat()
        edit(source, dest, operations)
        validate_file_size(str(dest), MAX_OFFICE_FILE_BYTES, "Edited Office document")
        after = source.stat()
        if (before.st_ino, before.st_size, before.st_mtime_ns) != (after.st_ino, after.st_size, after.st_mtime_ns):
            raise ValueError("The working copy changed during this operation. Inspect it and try again.")
        os.replace(dest, source)
    finally:
        dest.unlink(missing_ok=True)
    return {**_copy_result(source, working_copy_id), "operationsApplied": len(operations)}


def inspect_pdf_document(file_path):
    from pypdf import PdfReader

    source = Path(file_path)
    if _validate_document(source) != ".pdf":
        raise ValueError("Expected a PDF document.")
    with source.open("rb") as handle:
        document = PdfReader(handle)
        if document.is_encrypted:
            raise ValueError("Encrypted PDFs cannot be inspected.")
        count = len(document.pages)
        fields = document.get_fields() or {}
        chunks = []
        remaining = 16_000
        for number, page in enumerate(document.pages[:30], 1):
            stream = page.get_contents()
            if stream is not None and len(stream.get_data()) > 10 * 1024 * 1024:
                continue
            text = (page.extract_text() or "")[:remaining]
            remaining -= len(text)
            chunks.append(f"Page {number}:\n{text}")
            if not remaining:
                break
        return {
            "path": str(source), "name": source.name, "format": "pdf", "category": "pdf",
            "legacy": False, "pageCount": count, "summaryText": "\n\n".join(chunks),
            "previewPath": None, "formFields": list(fields)[:200],
        }
