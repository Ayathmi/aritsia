"""Bounded, structured DOCX controls for the offline Office worker."""

from __future__ import annotations

import math
import re
from bisect import bisect_left, bisect_right
from copy import deepcopy
from itertools import islice
from pathlib import Path
from urllib.parse import urlsplit

from docx import Document
from docx.enum.section import WD_ORIENT, WD_SECTION_START
from docx.enum.style import WD_STYLE_TYPE
from docx.enum.table import WD_TABLE_ALIGNMENT, WD_CELL_VERTICAL_ALIGNMENT, WD_ROW_HEIGHT_RULE
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.image.exceptions import InvalidImageStreamError, UnexpectedEndOfFileError, UnrecognizedImageError
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Pt, RGBColor
from docx.table import Table
from docx.text.paragraph import Paragraph
from docx.text.run import Run
from PIL import Image

from security_limits import MAX_IMAGE_FILE_BYTES, validate_file_size, validate_image_dimensions


PARTS = {
    "header", "footer", "first_page_header", "first_page_footer",
    "even_page_header", "even_page_footer",
}
PARAGRAPH_ALIGN = {
    "left": WD_ALIGN_PARAGRAPH.LEFT, "center": WD_ALIGN_PARAGRAPH.CENTER,
    "right": WD_ALIGN_PARAGRAPH.RIGHT, "justify": WD_ALIGN_PARAGRAPH.JUSTIFY,
    "distributed": WD_ALIGN_PARAGRAPH.DISTRIBUTE,
}
TABLE_ALIGN = {
    "left": WD_TABLE_ALIGNMENT.LEFT, "center": WD_TABLE_ALIGNMENT.CENTER,
    "right": WD_TABLE_ALIGNMENT.RIGHT,
}
CELL_ALIGN = {
    "top": WD_CELL_VERTICAL_ALIGNMENT.TOP, "center": WD_CELL_VERTICAL_ALIGNMENT.CENTER,
    "bottom": WD_CELL_VERTICAL_ALIGNMENT.BOTTOM,
}
SECTION_STARTS = {
    "continuous": WD_SECTION_START.CONTINUOUS, "new_column": WD_SECTION_START.NEW_COLUMN,
    "new_page": WD_SECTION_START.NEW_PAGE, "even_page": WD_SECTION_START.EVEN_PAGE,
    "odd_page": WD_SECTION_START.ODD_PAGE,
}
STYLE_TYPES = {
    "paragraph": WD_STYLE_TYPE.PARAGRAPH, "character": WD_STYLE_TYPE.CHARACTER,
    "table": WD_STYLE_TYPE.TABLE,
}
COLOR_PATTERN = re.compile(r"[0-9a-fA-F]{6}\Z")
PLAIN_RUN_CHILDREN = {qn("w:rPr"), qn("w:t"), qn("w:br"), qn("w:cr"), qn("w:tab")}
PROPERTIES = {
    "title", "subject", "author", "keywords", "comments", "category", "language",
    "identifier", "last_modified_by", "version", "revision",
}


def _object(value, name):
    if not isinstance(value, dict):
        raise ValueError(f"{name} must be an object.")
    return value


def _text(value, name="text", *, maximum=32_000, nonempty=False):
    if (
        not isinstance(value, str) or len(value) > maximum or (nonempty and not value)
        or re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]", value)
    ):
        raise ValueError(f"{name} must be valid document text of up to {maximum} characters.")
    return value


def _integer(value, name, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ValueError(f"{name} must be an integer between {low} and {high}.")
    return value


def _number(value, name, low, high):
    if type(value) not in {int, float} or not low <= value <= high or not math.isfinite(value):
        raise ValueError(f"{name} must be between {low} and {high}.")
    return value


def _boolean(value, name, nullable=False):
    if type(value) is not bool and not (value is None and nullable):
        raise ValueError(f"{name} must be boolean.")
    return value


def _choice(value, choices, name, *, nullable=False):
    if value is None and nullable:
        return None
    if not isinstance(value, str) or value not in choices:
        raise ValueError(f"Unknown {name}.")
    return choices[value]


def _indexed(values, index, label):
    return values[_integer(index, label, 1, len(values)) - 1]


def _allowed_keys(mapping, allowed, label):
    if unexpected := sorted(set(mapping) - allowed):
        raise ValueError(f"Unknown {label} properties: {', '.join(unexpected)}.")


def _points(value, name, low=0, high=1_440, nullable=False):
    if value is None and nullable:
        return None
    return Pt(_number(value, name, low, high))


def _pt(value):
    return None if value is None else round(value.pt, 2)


def _color(value, name="color"):
    color = _text(value, name, maximum=7).removeprefix("#")
    if not COLOR_PATTERN.fullmatch(color):
        raise ValueError(f"{name} must be a six-digit RGB hex color.")
    return color.upper()


def _enum_name(value):
    return value.name.lower() if value is not None else None


def _get_section(doc, index):
    return _indexed(doc.sections, index, "section")


def _cell(table, row, column, *, legacy=False):
    current = _indexed(table.rows, row, "row")
    before = 0 if legacy else getattr(current, "grid_cols_before", 0)
    number = _integer(column, "column", 1, len(table.columns))
    return _indexed(current.cells, number - before, "column in the selected row")


def _detach_story(story):
    inherited = story._prior_headerfooter
    while inherited is not None and inherited.is_linked_to_previous:
        inherited = inherited._prior_headerfooter
    story.is_linked_to_previous = False
    if inherited is None:
        return
    original_part = inherited.part
    new_part = story.part
    links = {}
    elements = [deepcopy(child) for child in original_part.element]
    for child in elements:
        for node in child.iter():
            for attr in (qn("r:id"), qn("r:embed"), qn("r:link")):
                source_id = node.get(attr)
                if source_id is None or source_id not in original_part.rels:
                    continue
                if source_id not in links:
                    relation = original_part.rels[source_id]
                    target = relation.target_ref if relation.is_external else relation.target_part
                    links[source_id] = new_part.relate_to(target, relation.reltype, relation.is_external)
                node.set(attr, links[source_id])
    for child in list(new_part.element):
        new_part.element.remove(child)
    new_part.element.extend(elements)


def _container(doc, scope, *, writing=False):
    spec = _object({} if scope is None else scope, "scope")
    _allowed_keys(spec, {"part", "section", "cells"}, "scope")
    part = spec.get("part", "body")
    if part == "body":
        if "section" in spec:
            raise ValueError("section applies to headers and footers.")
        parent = doc
    elif isinstance(part, str) and part in PARTS:
        section = _get_section(doc, spec.get("section", 1))
        parent = getattr(section, part)
        if writing and parent.is_linked_to_previous:
            _detach_story(parent)
    else:
        raise ValueError("Unknown Word document part.")
    cells = spec.get("cells", [])
    if not isinstance(cells, list) or len(cells) > 4:
        raise ValueError("scope.cells must contain up to four nested table cell locations.")
    for address in cells:
        address = _object(address, "cell location")
        table = _indexed(parent.tables, address.get("table"), "table")
        parent = _cell(table, address.get("row"), address.get("column"))
    return parent


def _style(doc, name, kind):
    label = _text(name, "style", maximum=255, nonempty=True)
    try:
        result = doc.styles[label]
    except KeyError:
        raise ValueError(f"Word style does not exist: {label}.") from None
    if result.type != STYLE_TYPES[kind]:
        raise ValueError(f"{label} is not a {kind} style.")
    return result


FONT_FLAGS = {"bold", "italic", "underline", "strike", "small_caps", "all_caps", "superscript", "subscript"}
PARAGRAPH_FLAGS = {"keep_with_next", "keep_together", "page_break_before", "widow_control"}
PARAGRAPH_LENGTHS = {
    "space_before": "space_before_pt", "space_after": "space_after_pt",
    "left_indent": "left_indent_pt", "right_indent": "right_indent_pt",
    "first_line_indent": "first_line_indent_pt",
}


def _font(font, spec):
    spec = _object(spec, "font format")
    _allowed_keys(spec, FONT_FLAGS | {"font", "east_asia_font", "size_pt", "color", "highlight", "style"}, "font")
    for key in FONT_FLAGS & spec.keys():
        setattr(font, key, _boolean(spec[key], key, nullable=True))
    if "font" in spec:
        font.name = None if spec["font"] is None else _text(spec["font"], "font", maximum=255, nonempty=True)
    if "east_asia_font" in spec:
        rpr = font._element.get_or_add_rPr()
        fonts = rpr.get_or_add_rFonts()
        if spec["east_asia_font"] is None:
            fonts.attrib.pop(qn("w:eastAsia"), None)
        else:
            fonts.set(qn("w:eastAsia"), _text(spec["east_asia_font"], "east_asia_font", maximum=255, nonempty=True))
    if "size_pt" in spec:
        font.size = _points(spec["size_pt"], "size_pt", 1, 1_000, nullable=True)
    if "color" in spec:
        font.color.rgb = None if spec["color"] is None else RGBColor.from_string(_color(spec["color"]))
    if "highlight" in spec:
        from docx.enum.text import WD_COLOR_INDEX
        choices = {color.name.lower(): color for color in WD_COLOR_INDEX}
        font.highlight_color = _choice(spec["highlight"], choices, "highlight", nullable=True)


def _paragraph_format(paragraph_format, spec):
    spec = _object(spec, "paragraph format")
    allowed = {*PARAGRAPH_FLAGS, *PARAGRAPH_LENGTHS.values(), "alignment", "line_spacing", "line_height_pt"}
    _allowed_keys(spec, allowed | {"style"}, "paragraph format")
    if "alignment" in spec:
        paragraph_format.alignment = _choice(spec["alignment"], PARAGRAPH_ALIGN, "alignment", nullable=True)
    for attr, key in PARAGRAPH_LENGTHS.items():
        if key in spec:
            paragraph_format_value = _points(
                spec[key], key, -1_000 if attr.endswith("indent") else 0, 1_000, nullable=True
            )
            setattr(paragraph_format, attr, paragraph_format_value)
    for key in PARAGRAPH_FLAGS & spec.keys():
        setattr(paragraph_format, key, _boolean(spec[key], key, nullable=True))
    if "line_spacing" in spec and "line_height_pt" in spec:
        raise ValueError("Choose either a line spacing multiplier or a fixed line height.")
    if "line_spacing" in spec:
        value = spec["line_spacing"]
        paragraph_format.line_spacing = None if value is None else float(_number(value, "line_spacing", 0.25, 10))
    elif "line_height_pt" in spec:
        paragraph_format.line_spacing = _points(spec["line_height_pt"], "line_height_pt", 1, 1_000, nullable=True)


def _format_paragraph(doc, paragraph, spec):
    spec = _object(spec, "paragraph format")
    if "style" in spec:
        paragraph.style = None if spec["style"] is None else _style(doc, spec["style"], "paragraph")
    _paragraph_format(paragraph.paragraph_format, spec)


def _format_run(doc, run, spec):
    spec = _object(spec, "run format")
    if "style" in spec:
        run.style = None if spec["style"] is None else _style(doc, spec["style"], "character")
    _font(run.font, spec)


def _plain_run(run):
    return all(
        child.tag in PLAIN_RUN_CHILDREN
        and not (child.tag == qn("w:br") and child.get(qn("w:type")) in {"page", "column"})
        for child in run._r
    )


def _set_legacy_paragraph_text(paragraph, text):
    if paragraph.runs:
        paragraph.runs[0].text = text
        for run in paragraph.runs[1:]:
            run.text = ""
    else:
        paragraph.add_run(text)


def _paragraph(container, operation):
    mode = operation.get("index_mode", "legacy" if operation.get("action") == "set_paragraph" and "scope" not in operation else "all")
    paragraphs = container.paragraphs
    if mode == "legacy":
        paragraphs = [p for p in paragraphs if p.text.strip()]
    elif mode != "all":
        raise ValueError("index_mode must be all or legacy.")
    return _indexed(paragraphs, operation.get("paragraph"), "paragraph")


def _has_section_break(paragraph):
    return bool(paragraph._p.xpath("./w:pPr/w:sectPr"))


def _keep_required_paragraph(container):
    # These parts must contain a paragraph, and a table cell must end in one.
    if not hasattr(container, "sections"):
        blocks = list(container.iter_inner_content())
        if not blocks or isinstance(blocks[-1], Table):
            container.add_paragraph()


def _paragraph_operation(doc, container, op):
    action = op["action"]
    if action in {"append_paragraph", "insert_paragraph"}:
        text = _text(op.get("text"))
        style = _style(doc, op["style"], "paragraph") if "style" in op else None
        if action == "append_paragraph":
            paragraph = container.add_paragraph(text, style)
        else:
            position = _integer(op.get("paragraph"), "paragraph", 1, len(container.paragraphs) + 1)
            if position <= len(container.paragraphs):
                paragraph = container.paragraphs[position - 1].insert_paragraph_before(text, style)
            else:
                paragraph = container.add_paragraph(text, style)
    else:
        paragraph = _paragraph(container, op)
        if action == "delete_paragraph":
            if _has_section_break(paragraph):
                raise ValueError("This paragraph contains a section break and cannot be deleted.")
            paragraph._p.getparent().remove(paragraph._p)
            _keep_required_paragraph(container)
            return
        if action == "set_paragraph":
            if op.get("index_mode", "legacy" if "scope" not in op else "all") == "legacy":
                _set_legacy_paragraph_text(paragraph, _text(op.get("text")))
            else:
                paragraph.text = _text(op.get("text"))
            if "style" in op:
                paragraph.style = _style(doc, op["style"], "paragraph")
    if "format" in op or action == "format_paragraph":
        _format_paragraph(doc, paragraph, op.get("format"))


def _run_operation(doc, container, op):
    paragraph = _paragraph(container, op)
    action = op["action"]
    if action == "append_run":
        run = paragraph.add_run(_text(op.get("text")))
    elif action == "insert_run":
        position = _integer(op.get("run"), "run", 1, len(paragraph.runs) + 1)
        before = paragraph.runs[position - 1] if position <= len(paragraph.runs) else None
        run = paragraph.add_run(_text(op.get("text")))
        if before is not None:
            before._r.addprevious(run._r)
    else:
        run = _indexed(paragraph.runs, op.get("run"), "run")
        if action == "delete_run":
            run._r.getparent().remove(run._r)
            return
        if action == "set_run":
            if not _plain_run(run):
                raise ValueError("The selected run contains a field or drawing. Select a text run.")
            run.text = _text(op.get("text"))
    if "format" in op or action == "format_run":
        _format_run(doc, run, op.get("format"))


def _replace_group(runs, pattern, replacement, remaining):
    offsets = []
    position = 0
    texts = []
    for run in runs:
        text = run.text
        if text:
            texts.append(text)
            offsets.append((position, position + len(text), run))
            position += len(text)
    starts = [begin for begin, _, _ in offsets]
    ends = [end for _, end, _ in offsets]
    matches = list(islice(pattern.finditer("".join(texts)), remaining))
    for match in reversed(matches):
        start, stop = match.span()
        touched = offsets[bisect_right(ends, start):bisect_left(starts, stop)]
        first_start, _, first = touched[0]
        last_start, _, last = touched[-1]
        prefix = first.text[:start - first_start]
        suffix = last.text[stop - last_start:]
        if first is last:
            first.text = prefix + replacement + suffix
        else:
            first.text = prefix + replacement
            for _, _, run in touched[1:-1]:
                run.text = ""
            last.text = suffix
    return len(matches)


def _replace_paragraph(paragraph, pattern, replacement, remaining):
    runs = []
    sections = []
    for item in paragraph.iter_inner_content():
        if isinstance(item, Run) and _plain_run(item):
            runs.append(item)
        else:
            if runs:
                sections.append(runs)
                runs = []
            if hasattr(item, "runs") and all(_plain_run(run) for run in item.runs):
                sections.append(item.runs)
    if runs:
        sections.append(runs)
    total = 0
    for section in sections:
        total += _replace_group(section, pattern, replacement, remaining - total)
        if total >= remaining:
            break
    return total


def _walk_paragraphs(container, scope, include_tables=True, depth=0):
    paragraph_index = 0
    table_index = 0
    for block in container.iter_inner_content():
        if isinstance(block, Paragraph):
            paragraph_index += 1
            yield scope, paragraph_index, block
            continue
        table_index += 1
        if not include_tables or depth >= 4:
            continue
        visited = set()
        for row_index, row in enumerate(block.rows, 1):
            start = getattr(row, "grid_cols_before", 0) + 1
            for column, cell in enumerate(row.cells, start):
                if cell._tc in visited:
                    continue
                visited.add(cell._tc)
                trail = [*scope.get("cells", []), {"table": table_index, "row": row_index, "column": column}]
                yield from _walk_paragraphs(cell, {**scope, "cells": trail}, depth=depth + 1)


def _find_pattern(value, options):
    needle = _text(value, "search text", maximum=1_000, nonempty=True)
    expression = re.escape(needle)
    if _boolean(options.get("whole_word", False), "whole_word"):
        expression = rf"(?<!\w){expression}(?!\w)"
    flags = 0 if _boolean(options.get("case_sensitive", True), "case_sensitive") else re.IGNORECASE
    return re.compile(expression, flags)


def _replace_text(container, op):
    pattern = _find_pattern(op.get("query"), op)
    replacement = _text(op.get("text"))
    limit = _integer(op.get("max_replacements", 100), "max_replacements", 1, 10_000)
    if len(replacement) * limit > 4_000_000:
        raise ValueError("Choose fewer replacements for this length of replacement text.")
    if "paragraph" in op:
        count = _replace_paragraph(_paragraph(container, op), pattern, replacement, limit)
    else:
        include_tables = _boolean(op.get("include_tables", True), "include_tables")
        count = 0
        for _, _, paragraph in _walk_paragraphs(container, {}, include_tables):
            count += _replace_paragraph(paragraph, pattern, replacement, limit - count)
            if count >= limit:
                break
    if count == 0:
        raise ValueError("The requested Word text was not found in editable runs.")


def _move_block(container, op):
    blocks = list(container.iter_inner_content())
    block = _indexed(blocks, op.get("block"), "block")
    anchor = _indexed(blocks, op.get("to_block"), "to_block")
    if block._element is anchor._element:
        return
    if isinstance(block, Paragraph) and _has_section_break(block):
        raise ValueError("A section break cannot be moved as an ordinary paragraph.")
    if _boolean(op.get("after", False), "after"):
        anchor._element.addnext(block._element)
    else:
        anchor._element.addprevious(block._element)
    _keep_required_paragraph(container)


def _anchor_paragraph(container, op):
    return _paragraph(container, op) if "paragraph" in op else container.add_paragraph()


def _safe_hyperlink(value):
    target = _text(value, "url", maximum=2_000, nonempty=True)
    if target.startswith("#") and re.fullmatch(r"[\w.-]{1,80}", target[1:]):
        return "", target[1:]
    if any(char.isspace() for char in target):
        raise ValueError("Hyperlink URLs must use escaped whitespace.")
    try:
        url = urlsplit(target)
    except ValueError:
        raise ValueError("Invalid hyperlink URL.") from None
    if url.scheme.lower() in {"https", "http"} and url.hostname and not url.username and not url.password:
        return target, None
    if url.scheme.lower() == "mailto" and url.path:
        return target, None
    raise ValueError("Use an HTTP(S), email, or document bookmark hyperlink.")


def _inline_operation(doc, container, op):
    paragraph = _anchor_paragraph(container, op)
    action = op["action"]
    if action == "insert_break":
        choices = {"line": WD_BREAK.LINE, "page": WD_BREAK.PAGE, "column": WD_BREAK.COLUMN}
        paragraph.add_run().add_break(_choice(op.get("break_type", "page"), choices, "break type"))
    elif action == "insert_hyperlink":
        address, anchor = _safe_hyperlink(op.get("url"))
        link = OxmlElement("w:hyperlink")
        if anchor:
            link.set(qn("w:anchor"), anchor)
        else:
            link.set(qn("r:id"), paragraph.part.relate_to(address, RT.HYPERLINK, is_external=True))
        text_run = paragraph.add_run(_text(op.get("text"), nonempty=True))
        if "format" in op:
            _format_run(doc, text_run, op["format"])
        else:
            text_run.underline = True
            text_run.font.color.rgb = RGBColor.from_string("0563C1")
        link.append(text_run._r)
        paragraph._p.append(link)
    else:
        fields = {"page": "PAGE", "num_pages": "NUMPAGES", "section": "SECTION", "title": "TITLE", "author": "AUTHOR"}
        command = _choice(op.get("field"), fields, "field")
        node = OxmlElement("w:fldSimple")
        node.set(qn("w:instr"), command)
        fallback = "1" if command in {"PAGE", "NUMPAGES", "SECTION"} else ""
        node.append(paragraph.add_run(_text(op.get("text", fallback)))._r)
        paragraph._p.append(node)


def _inline_images(paragraph):
    return paragraph._p.xpath(".//wp:inline[a:graphic/a:graphicData/pic:pic]")


def _image_metadata(inline, index):
    doc_pr = inline.docPr
    return {
        "image": index, "altText": doc_pr.get("descr", ""), "title": doc_pr.get("title", ""),
        "widthPt": _pt(inline.extent.cx), "heightPt": _pt(inline.extent.cy),
    }


def _format_image(inline, spec):
    spec = _object(spec, "image format")
    _allowed_keys(spec, {"width_pt", "height_pt", "alt_text", "title"}, "image format")
    width = _points(spec["width_pt"], "width_pt", 1) if "width_pt" in spec else None
    height = _points(spec["height_pt"], "height_pt", 1) if "height_pt" in spec else None
    if width is not None and height is None:
        height = round(width * inline.extent.cy / inline.extent.cx)
    if height is not None and width is None:
        width = round(height * inline.extent.cx / inline.extent.cy)
    if width is not None:
        if not 0 < width <= Pt(1_440) or not 0 < height <= Pt(1_440):
            raise ValueError("Image dimensions exceed the supported page bounds.")
        inline.extent.cx = width
        inline.extent.cy = height
        transform = inline.graphic.graphicData.pic.spPr.xfrm
        transform.ext.cx = width
        transform.ext.cy = height
    for key, attribute in (("alt_text", "descr"), ("title", "title")):
        if key in spec:
            inline.docPr.set(attribute, _text(spec[key], key, maximum=1_000))


def _image_operation(container, op, image_sources):
    action = op["action"]
    paragraph = _anchor_paragraph(container, op) if action == "insert_image" else _paragraph(container, op)
    original = None
    if action != "insert_image":
        original = _indexed(_inline_images(paragraph), op.get("image"), "image")
        if action == "delete_image":
            drawing = original.getparent()
            drawing.remove(original)
            if not len(drawing):
                drawing.getparent().remove(drawing)
            return
        if action == "format_image":
            _format_image(original, op.get("format"))
            return
    image_id = _text(op.get("image_attachment_id"), "image_attachment_id", maximum=255, nonempty=True)
    if image_id not in image_sources:
        raise ValueError("The image_attachment_id is not an available image attachment.")
    source = Path(image_sources[image_id])
    try:
        validate_file_size(str(source), MAX_IMAGE_FILE_BYTES, "Image attachment")
        with Image.open(source) as image:
            validate_image_dimensions(image.width, image.height)
    except (OSError, Image.DecompressionBombError):
        raise ValueError("The image attachment is unavailable, invalid, or exceeds the image limits.") from None
    spec = _object(op.get("format", {}), "image format")
    _allowed_keys(spec, {"width_pt", "height_pt", "alt_text", "title"}, "image format")
    width = _points(spec["width_pt"], "width_pt", 1) if "width_pt" in spec else None
    height = _points(spec["height_pt"], "height_pt", 1) if "height_pt" in spec else None
    if width is None and height is None:
        width = original.extent.cx if original is not None else Pt(300)
    run = paragraph.add_run()
    try:
        picture = run.add_picture(str(source), width=width, height=height)
    except (OSError, InvalidImageStreamError, UnexpectedEndOfFileError, UnrecognizedImageError):
        raise ValueError("The image attachment cannot be embedded as a Word picture.") from None
    if not 0 < picture.width <= Pt(1_440) or not 0 < picture.height <= Pt(1_440):
        raise ValueError("Image dimensions exceed the supported page bounds.")
    if original is not None:
        for attribute in ("descr", "title"):
            value = original.docPr.get(attribute)
            if value is not None:
                picture._inline.docPr.set(attribute, value)
        original.getparent().replace(original, picture._inline)
        run._r.getparent().remove(run._r)
    _format_image(picture._inline, {key: value for key, value in spec.items() if key in {"alt_text", "title"}})


def _format_table(doc, table, spec):
    spec = _object(spec, "table format")
    _allowed_keys(spec, {"style", "alignment", "autofit", "column_widths_pt"}, "table format")
    if "style" in spec:
        table.style = None if spec["style"] is None else _style(doc, spec["style"], "table")
    if "alignment" in spec:
        table.alignment = _choice(spec["alignment"], TABLE_ALIGN, "alignment", nullable=True)
    if "autofit" in spec:
        table.autofit = _boolean(spec["autofit"], "autofit")
    if "column_widths_pt" in spec:
        widths = spec["column_widths_pt"]
        if not isinstance(widths, list) or len(widths) != len(table.columns):
            raise ValueError("Supply one width per table column.")
        sizes = [_points(width, "column width", 1) for width in widths]
        for column, width in zip(table.columns, sizes):
            column.width = width
        for row in table.rows:
            start = getattr(row, "grid_cols_before", 0)
            for cell in row._tr.tc_lst:
                span = cell.grid_span
                cell.width = sum(sizes[start:start + span])
                start += span


def _table_data(rows, columns):
    if not isinstance(rows, list) or len(rows) > 200:
        raise ValueError("Table data must be a list of up to 200 rows.")
    data = []
    for row in rows:
        if not isinstance(row, list) or len(row) > columns:
            raise ValueError("A value row is wider than the table.")
        data.append([_text(value) for value in row])
    if sum(len(value) for row in data for value in row) > 500_000:
        raise ValueError("The amount of table text is too large for one operation.")
    return data


def _insert_table(doc, container, op):
    matrix = op.get("values", [])
    if not isinstance(matrix, list):
        raise ValueError("Table values must be a row matrix.")
    inferred_columns = max((len(row) for row in matrix if isinstance(row, list)), default=1)
    row_count = _integer(op.get("rows", max(1, len(matrix))), "rows", 1, 200)
    columns = _integer(op.get("columns", inferred_columns), "columns", 1, 63)
    values = _table_data(matrix, columns)
    if len(values) > row_count:
        raise ValueError("Table contains fewer rows than the supplied values.")
    blocks = list(container.iter_inner_content())
    if hasattr(container, "sections") or hasattr(container, "_tc"):
        table = container.add_table(row_count, columns)
    else:
        table = container.add_table(row_count, columns, Pt(468))
    for row, row_values in zip(table.rows, values):
        for cell, value in zip(row.cells, row_values):
            cell.text = value
    if "format" in op:
        _format_table(doc, table, op["format"])
    if "block" in op:
        anchor = _indexed(blocks, op["block"], "block")
        if _boolean(op.get("after", False), "after"):
            anchor._element.addnext(table._tbl)
        else:
            anchor._element.addprevious(table._tbl)
    _keep_required_paragraph(container)


def _table_for_grid_changes(table):
    columns = len(table.columns)
    for row in table.rows:
        if (
            len(row._tr.tc_lst) != columns
            or any(cell.grid_span != 1 or cell.vMerge is not None for cell in row._tr.tc_lst)
        ):
            raise ValueError("Row and column changes require a rectangular table without merged or omitted cells.")


def _change_table_rows(table, op):
    action = op["action"]
    rows = table.rows
    size = len(rows)
    count = _integer(op.get("count", 1), "count", 1, 200)
    if action == "delete_table_rows":
        _table_for_grid_changes(table)
        start = _integer(op.get("row"), "row", 1, size)
        if start - 1 + count > size or count >= size:
            raise ValueError("The deletion must keep at least one row and fit within the table.")
        for row in list(rows)[start - 1:start - 1 + count]:
            table._tbl.remove(row._tr)
        return
    position = _integer(op.get("row", size + 1), "row", 1, size + 1)
    if position <= size:
        _table_for_grid_changes(table)
    matrix = _table_data(op.get("values", []), len(table.columns))
    if len(matrix) > count:
        raise ValueError("Supply no more value rows than inserted rows.")
    anchor = rows[position - 1]._tr if position <= size else None
    for offset in range(count):
        row = table.add_row()
        if offset < len(matrix):
            for cell, value in zip(row.cells, matrix[offset]):
                cell.text = value
        if anchor is not None:
            anchor.addprevious(row._tr)


def _change_table_columns(table, op):
    _table_for_grid_changes(table)
    count = _integer(op.get("count", 1), "count", 1, 63)
    size = len(table.columns)
    grid = table._tbl.tblGrid
    if op["action"] == "delete_table_columns":
        start = _integer(op.get("column"), "column", 1, size)
        if start - 1 + count > size or count >= size:
            raise ValueError("The deletion must keep at least one column and fit within the table.")
        region = slice(start - 1, start - 1 + count)
        for row in table.rows:
            for cell in row._tr.tc_lst[region]:
                row._tr.remove(cell)
        for column in grid.gridCol_lst[region]:
            grid.remove(column)
        return
    if size + count > 63:
        raise ValueError("A Word table may have no more than 63 columns.")
    position = _integer(op.get("column", size + 1), "column", 1, size + 1)
    width = _points(op.get("width_pt", 72), "width_pt", 1)
    grid_anchor = grid.gridCol_lst[position - 1] if position <= size else None
    row_anchors = [(row, row._tr.tc_lst[position - 1]) for row in table.rows] if grid_anchor is not None else []
    for _ in range(count):
        table.add_column(width)
        if grid_anchor is not None:
            grid_anchor.addprevious(grid.gridCol_lst[-1])
            for row, anchor in row_anchors:
                anchor.addprevious(row._tr.tc_lst[-1])


def _table_row_format(row, spec):
    spec = _object(spec, "row format")
    _allowed_keys(spec, {"height_pt", "height_rule", "repeat_as_header", "cant_split"}, "row format")
    if "height_pt" in spec:
        row.height = _points(spec["height_pt"], "height_pt", nullable=True)
    if "height_rule" in spec:
        choices = {"auto": WD_ROW_HEIGHT_RULE.AUTO, "at_least": WD_ROW_HEIGHT_RULE.AT_LEAST, "exactly": WD_ROW_HEIGHT_RULE.EXACTLY}
        row.height_rule = _choice(spec["height_rule"], choices, "row height rule", nullable=True)
    properties = row._tr.get_or_add_trPr()
    for key, tag in (("repeat_as_header", "w:tblHeader"), ("cant_split", "w:cantSplit")):
        if key in spec:
            flag = _boolean(spec[key], key)
            child = properties.find(qn(tag))
            if child is not None:
                properties.remove(child)
            if flag:
                properties.append(OxmlElement(tag))


def _table_cell_format(cell, spec):
    spec = _object(spec, "cell format")
    _allowed_keys(spec, {"background", "vertical_alignment", "width_pt", "margins_pt", "borders"}, "cell format")
    if "vertical_alignment" in spec:
        cell.vertical_alignment = _choice(spec["vertical_alignment"], CELL_ALIGN, "cell alignment", nullable=True)
    if "width_pt" in spec:
        cell.width = _points(spec["width_pt"], "width_pt", 1)
    properties = cell._tc.get_or_add_tcPr()
    if "background" in spec:
        child = properties.find(qn("w:shd"))
        if child is not None:
            properties.remove(child)
        if spec["background"] is not None:
            shading = OxmlElement("w:shd")
            shading.set(qn("w:val"), "clear")
            shading.set(qn("w:fill"), _color(spec["background"], "background"))
            properties.insert_element_before(shading, "w:noWrap", "w:tcMar", "w:textDirection", "w:vAlign")
    edges = {"top", "right", "bottom", "left"}
    for key, tag, successors in (
        ("margins_pt", "w:tcMar", ("w:textDirection", "w:tcFitText", "w:vAlign")),
        ("borders", "w:tcBorders", ("w:shd", "w:noWrap", "w:tcMar", "w:textDirection", "w:vAlign")),
    ):
        if key not in spec:
            continue
        group = _object(spec[key], key)
        _allowed_keys(group, edges, key)
        node = properties.find(qn(tag))
        if node is None:
            node = OxmlElement(tag)
            properties.insert_element_before(node, *successors)
        for edge, value in group.items():
            edge_tag = f"w:{edge}"
            child = node.find(qn(edge_tag))
            if child is not None:
                node.remove(child)
            if value is None:
                continue
            child = OxmlElement(edge_tag)
            if key == "margins_pt":
                length = _points(value, f"{edge} margin", 0, 200)
                child.set(qn("w:w"), str(length.twips))
                child.set(qn("w:type"), "dxa")
            else:
                border = _object(value, f"{edge} border")
                _allowed_keys(border, {"style", "size_pt", "color"}, "border")
                style = _choice(border.get("style", "single"), {s: s for s in ("single", "double", "dotted", "dashed", "none")}, "border style")
                child.set(qn("w:val"), style)
                if style != "none":
                    child.set(qn("w:sz"), str(round(_number(border.get("size_pt", 0.5), "border size", 0.25, 12) * 8)))
                    child.set(qn("w:color"), _color(border.get("color", "000000")))
            node.append(child)


def _table_operation(doc, container, op):
    action = op["action"]
    if action == "insert_table":
        _insert_table(doc, container, op)
        return
    table = _indexed(container.tables, op.get("table"), "table")
    if action == "delete_table":
        table._tbl.getparent().remove(table._tbl)
        _keep_required_paragraph(container)
    elif action == "format_table":
        _format_table(doc, table, op.get("format"))
    elif action in {"insert_table_rows", "delete_table_rows"}:
        _change_table_rows(table, op)
    elif action in {"insert_table_columns", "delete_table_columns"}:
        _change_table_columns(table, op)
    elif action == "format_table_row":
        _table_row_format(_indexed(table.rows, op.get("row"), "row"), op.get("format"))
    else:
        cell = _cell(table, op.get("row"), op.get("column"), legacy=action == "set_table_cell" and "scope" not in op)
        if action == "merge_table_cells":
            if (
                _integer(op.get("to_row"), "to_row", 1, len(table.rows)) < op["row"]
                or _integer(op.get("to_column"), "to_column", 1, len(table.columns)) < op["column"]
            ):
                raise ValueError("The merge must run from the top-left to the bottom-right cell.")
            other = _cell(table, op["to_row"], op["to_column"])
            if cell._tc is other._tc:
                raise ValueError("Select at least two cells to merge.")
            cell.merge(other)
        elif action == "format_table_cell":
            _table_cell_format(cell, op.get("format"))
        else:
            cell.text = _text(op.get("text"))
            if "format" in op:
                _table_cell_format(cell, op["format"])


SECTION_LENGTHS = {
    "page_width": "width_pt", "page_height": "height_pt",
    "top_margin": "top_margin_pt", "bottom_margin": "bottom_margin_pt",
    "left_margin": "left_margin_pt", "right_margin": "right_margin_pt",
    "header_distance": "header_distance_pt", "footer_distance": "footer_distance_pt",
    "gutter": "gutter_pt",
}


def _section_format(section, spec):
    spec = _object(spec, "section format")
    _allowed_keys(spec, {
        *SECTION_LENGTHS.values(), "orientation", "start_type", "different_first_page",
        "page_number_start", "column_count", "column_spacing_pt", "column_separator",
        "linked_to_previous",
    }, "section format")
    if "orientation" in spec:
        sizes = {"portrait": WD_ORIENT.PORTRAIT, "landscape": WD_ORIENT.LANDSCAPE}
        orientation = _choice(spec["orientation"], sizes, "orientation")
        if section.orientation != orientation and "width_pt" not in spec and "height_pt" not in spec:
            section.page_height, section.page_width = section.page_width, section.page_height
        section.orientation = orientation
    for property_name, key in SECTION_LENGTHS.items():
        if key in spec:
            minimum = 36 if key in {"width_pt", "height_pt"} else 0
            length = _points(spec[key], key, minimum, nullable=True)
            setattr(section, property_name, length)
    if "start_type" in spec:
        section.start_type = _choice(spec["start_type"], SECTION_STARTS, "section start type")
    if "different_first_page" in spec:
        section.different_first_page_header_footer = _boolean(spec["different_first_page"], "different_first_page")
    if "linked_to_previous" in spec:
        links = _object(spec["linked_to_previous"], "linked_to_previous")
        _allowed_keys(links, PARTS, "linked section part")
        for part, linked in links.items():
            getattr(section, part).is_linked_to_previous = _boolean(linked, part)
    sect_pr = section._sectPr
    if "page_number_start" in spec:
        page_nums = sect_pr.find(qn("w:pgNumType"))
        if spec["page_number_start"] is None:
            if page_nums is not None:
                page_nums.attrib.pop(qn("w:start"), None)
        else:
            value = _integer(spec["page_number_start"], "page_number_start", 1, 100_000)
            if page_nums is None:
                page_nums = OxmlElement("w:pgNumType")
                sect_pr.insert_element_before(page_nums, "w:cols", "w:formProt", "w:vAlign", "w:titlePg")
            page_nums.set(qn("w:start"), str(value))
    if {"column_count", "column_spacing_pt", "column_separator"} & spec.keys():
        columns = sect_pr.find(qn("w:cols"))
        if columns is None:
            columns = OxmlElement("w:cols")
            sect_pr.insert_element_before(columns, "w:formProt", "w:vAlign", "w:titlePg")
        if "column_count" in spec:
            count = _integer(spec["column_count"], "column_count", 1, 10)
            for column in list(columns):
                columns.remove(column)
            columns.set(qn("w:equalWidth"), "1")
            columns.set(qn("w:num"), str(count))
        if "column_spacing_pt" in spec:
            space = _points(spec["column_spacing_pt"], "column_spacing_pt", 0, 250)
            columns.set(qn("w:space"), str(space.twips))
        if "column_separator" in spec:
            separator = _boolean(spec["column_separator"], "column_separator")
            columns.set(qn("w:sep"), "1" if separator else "0")


def _document_properties(doc, op):
    properties = _object(op.get("properties"), "document properties")
    _allowed_keys(properties, PROPERTIES, "document")
    for key, value in properties.items():
        if key == "revision":
            setattr(doc.core_properties, key, _integer(value, key, 1, 1_000_000_000))
        else:
            setattr(doc.core_properties, key, _text(value, key, maximum=255))


def _upsert_style(doc, op):
    name = _text(op.get("style"), "style", maximum=255, nonempty=True)
    kind = op.get("style_kind", "paragraph")
    expected_type = _choice(kind, STYLE_TYPES, "style kind")
    try:
        style = doc.styles[name]
    except KeyError:
        style = doc.styles.add_style(name, expected_type)
    if style.type != expected_type:
        raise ValueError("The named style already exists with a different kind.")
    if "base_style" in op:
        base = None if op["base_style"] is None else _style(doc, op["base_style"], kind)
        ancestor = base
        visited = set()
        while ancestor is not None:
            ancestor_id = ancestor.style_id
            if ancestor_id == style.style_id or ancestor_id in visited:
                raise ValueError("The style cannot inherit from itself.")
            visited.add(ancestor_id)
            ancestor = ancestor.base_style
        style.base_style = base
    spec = _object(op.get("format", {}), "style format")
    _allowed_keys(spec, {"font", "paragraph", "quick_style", "next_style"}, "style format")
    if "font" in spec:
        _font(style.font, spec["font"])
    if "paragraph" in spec:
        if kind == "character":
            raise ValueError("Character styles cannot contain paragraph formatting.")
        _paragraph_format(style.paragraph_format, spec["paragraph"])
    if "quick_style" in spec:
        style.quick_style = _boolean(spec["quick_style"], "quick_style")
    if "next_style" in spec:
        if kind != "paragraph":
            raise ValueError("next_style applies to paragraph styles.")
        style.next_paragraph_style = None if spec["next_style"] is None else _style(doc, spec["next_style"], kind)


PARAGRAPH_ACTIONS = {"append_paragraph", "insert_paragraph", "set_paragraph", "delete_paragraph", "format_paragraph"}
RUN_ACTIONS = {"append_run", "insert_run", "set_run", "delete_run", "format_run"}
INLINE_ACTIONS = {"insert_break", "insert_hyperlink", "insert_field"}
IMAGE_ACTIONS = {"insert_image", "replace_image", "format_image", "delete_image"}
TABLE_ACTIONS = {
    "insert_table", "delete_table", "format_table", "insert_table_rows", "delete_table_rows",
    "insert_table_columns", "delete_table_columns", "merge_table_cells", "set_table_cell",
    "format_table_cell", "format_table_row",
}


def edit_word(source, dest, operations, image_sources=None):
    """Apply operations to an isolated output DOCX destined for an atomic replace."""
    doc = Document(str(source))
    images = {} if image_sources is None else _object(image_sources, "image sources")
    for ordinal, operation in enumerate(operations, 1):
        try:
            op = _object(operation, "operation")
            action = _text(op.get("action"), "action", maximum=80, nonempty=True)
            if action == "set_document_properties":
                _document_properties(doc, op)
            elif action == "set_document_settings":
                spec = _object(op.get("format"), "document settings")
                _allowed_keys(spec, {"odd_even_headers"}, "document settings")
                if "odd_even_headers" in spec:
                    doc.settings.odd_and_even_pages_header_footer = _boolean(spec["odd_even_headers"], "odd_even_headers")
            elif action == "add_section":
                start_type = _choice(op.get("start_type", "new_page"), SECTION_STARTS, "section start type")
                _section_format(doc.add_section(start_type), op.get("format", {}))
            elif action == "set_section":
                _section_format(_get_section(doc, op.get("section")), op.get("format"))
            elif action == "upsert_style":
                _upsert_style(doc, op)
            else:
                container = _container(doc, op.get("scope"), writing=True)
                if action in PARAGRAPH_ACTIONS:
                    _paragraph_operation(doc, container, op)
                elif action in RUN_ACTIONS:
                    _run_operation(doc, container, op)
                elif action in TABLE_ACTIONS:
                    _table_operation(doc, container, op)
                elif action in INLINE_ACTIONS:
                    _inline_operation(doc, container, op)
                elif action in IMAGE_ACTIONS:
                    _image_operation(container, op, images)
                elif action == "replace_text":
                    _replace_text(container, op)
                elif action == "move_block":
                    _move_block(container, op)
                else:
                    raise ValueError("Unknown Word operation.")
        except (ValueError, KeyError, TypeError, AttributeError) as error:
            raise ValueError(f"Word operation {ordinal}: {error}") from None
    doc.save(str(dest))


def _font_info(font):
    rgb = font.color.rgb
    rpr = font._element.rPr
    fonts = None if rpr is None else rpr.rFonts
    result = {
        "font": font.name, "sizePt": _pt(font.size), "color": str(rgb) if rgb is not None else None,
        "highlight": _enum_name(font.highlight_color),
        "eastAsiaFont": None if fonts is None else fonts.get(qn("w:eastAsia")),
    }
    result.update({
        key: getattr(font, key) for key in FONT_FLAGS
        if type(getattr(font, key)) is bool
    })
    return {key: value for key, value in result.items() if value is not None}


def _paragraph_info(paragraph, number, include_runs=False, detailed=False):
    cap = 3_000 if detailed else 600
    value = paragraph.text
    result = {
        "paragraph": number, "type": "paragraph", "text": value[:cap],
        "textTruncated": len(value) > cap, "style": paragraph.style.name,
        "alignment": _enum_name(paragraph.alignment),
        "numberOfRuns": len(paragraph.runs), "numberOfImages": len(_inline_images(paragraph)),
        "sectionBreak": _has_section_break(paragraph),
    }
    if include_runs:
        maximum = 40 if detailed else 10
        clip = 500 if detailed else 120
        result["runs"] = [
            {
                "run": index, "text": run.text[:clip], "style": run.style.name, "format": _font_info(run.font),
                "textOnly": _plain_run(run),
            }
            for index, run in enumerate(islice(paragraph.runs, maximum), 1)
        ]
        result["hyperlinks"] = [
            {"text": link.text[:clip], "internalBookmark": link.fragment if not link.address else ""}
            for link in islice(paragraph.hyperlinks, maximum)
        ]
    return result


def _table_info(table, number):
    return {
        "table": number, "type": "table", "rows": len(table.rows), "columns": len(table.columns),
        "style": table.style.name, "alignment": _enum_name(table.alignment), "autofit": table.autofit,
        "columnWidthsPt": [_pt(column.width) for column in table.columns],
    }


def _section_info(section, number):
    pr = section._sectPr
    page_nums = pr.find(qn("w:pgNumType"))
    columns = pr.find(qn("w:cols"))
    return {
        "section": number, "orientation": _enum_name(section.orientation), "startType": _enum_name(section.start_type),
        "differentFirstPage": section.different_first_page_header_footer,
        "pageNumberStart": page_nums.get(qn("w:start")) if page_nums is not None else None,
        "columnCount": columns.get(qn("w:num"), "1") if columns is not None else "1",
        "linkedToPrevious": {part: getattr(section, part).is_linked_to_previous for part in sorted(PARTS)},
        "dimensionsPt": {key: _pt(getattr(section, attr)) for attr, key in SECTION_LENGTHS.items()},
    }


def _style_info(style):
    base = getattr(style, "base_style", None)
    result = {
        "name": style.name, "id": style.style_id, "type": _enum_name(style.type),
        "builtIn": style.builtin, "baseStyle": base.name if base else None,
    }
    if hasattr(style, "font"):
        result["format"] = _font_info(style.font)
    return result


def _table_window(table, selector, limit, offset, include_runs):
    table_index = selector.get("table")
    result = _table_info(table, table_index)
    if "row" in selector and "column" in selector:
        cell = _cell(table, selector["row"], selector["column"])
        end = offset + min(limit, 5)
        result["cell"] = {
            "row": selector["row"], "column": selector["column"], "text": cell.text[:3_000],
            "paragraphs": [
                _paragraph_info(p, number, include_runs, detailed=True)
                for number, p in islice(enumerate(cell.paragraphs, 1), offset, end)
            ],
            "paragraphCount": len(cell.paragraphs), "nestedTableCount": len(cell.tables),
            "gridSpan": cell.grid_span, "verticalAlignment": _enum_name(cell.vertical_alignment),
        }
        result["next_offset"] = end if end < len(cell.paragraphs) else None
        return result
    if "column" in selector:
        raise ValueError("Specify both row and column to read a single cell.")
    start = _integer(selector["row"], "row", 1, len(table.rows)) - 1 if "row" in selector else offset
    maximum = 1 if "row" in selector else min(limit, 40)
    values = []
    for number, row in islice(enumerate(table.rows, 1), start, start + maximum):
        column_start = getattr(row, "grid_cols_before", 0) + 1
        values.append({
            "row": number,
            "cells": [
                {"column": column, "text": cell.text[:120], "gridSpan": cell.grid_span}
                for column, cell in enumerate(row.cells, column_start)
            ],
            "gridColumnsBefore": column_start - 1,
            "gridColumnsAfter": getattr(row, "grid_cols_after", 0),
        })
    result["offset"] = start
    result["items"] = values
    result["hasMore"] = start + len(values) < len(table.rows)
    result["next_offset"] = start + len(values) if "row" not in selector and result["hasMore"] else None
    return result


def _page(items, offset, limit):
    result = list(islice(items, offset, offset + limit + 1))
    has_more = len(result) > limit
    return {"offset": offset, "items": result[:limit], "hasMore": has_more,
            "next_offset": offset + limit if has_more else None}


def _blocks(container, include_runs):
    paragraph = 0
    table = 0
    for number, block in enumerate(container.iter_inner_content(), 1):
        if isinstance(block, Paragraph):
            paragraph += 1
            item = _paragraph_info(block, paragraph, include_runs)
        else:
            table += 1
            item = _table_info(block, table)
        yield {"block": number, **item}


def _images(container, scope, include_tables, requested_paragraph=None):
    if requested_paragraph is not None:
        locations = [(scope, requested_paragraph, _indexed(container.paragraphs, requested_paragraph, "paragraph"))]
    else:
        locations = _walk_paragraphs(container, scope, include_tables)
    for part, number, paragraph in locations:
        for image, inline in enumerate(_inline_images(paragraph), 1):
            yield {"scope": part, "paragraph": number, **_image_metadata(inline, image)}


def _search(container, scope, selector):
    pattern = _find_pattern(selector.get("query"), selector)
    include_tables = _boolean(selector.get("include_tables", True), "include_tables")
    for part, number, paragraph in _walk_paragraphs(container, scope, include_tables):
        text = paragraph.text
        match = pattern.search(text)
        if match is not None:
            start = max(0, match.start() - 120)
            stop = min(len(text), match.end() + 120)
            yield {
                "scope": part, "paragraph": number, "matchOffset": match.start(), "snippetOffset": start,
                "matchLength": match.end() - match.start(), "snippet": text[start:stop],
            }


def read_word(source, selector, limit):
    """Read a bounded document projection without a layout or filesystem dependency in the result."""
    doc = Document(str(source))
    spec = _object({} if selector is None else selector, "selector")
    kind = spec.get("kind", "overview")
    limit = _integer(20 if limit is None else limit, "limit", 1, 100)
    offset = _integer(spec.get("offset", 0), "offset", 0, 100_000)
    result = {"kind": kind}
    if kind == "overview":
        return {
            **result, "paragraphCount": len(doc.paragraphs), "tableCount": len(doc.tables),
            "sectionCount": len(doc.sections), "inlineImageCount": len(doc.inline_shapes),
            "styleCount": len(doc.styles),
            "oddEvenHeaders": doc.settings.odd_and_even_pages_header_footer,
            "properties": {key: getattr(doc.core_properties, key) for key in sorted(PROPERTIES)},
            **_page(_blocks(doc, False), offset, min(limit, 30)),
        }
    if kind == "sections":
        return {
            **result, "total": len(doc.sections),
            **_page((_section_info(section, number) for number, section in enumerate(doc.sections, 1)), offset, limit),
        }
    if kind == "styles":
        style_query = _text(spec.get("query", ""), "query", maximum=255).casefold()
        styles = (_style_info(style) for style in doc.styles if style_query in style.name.casefold())
        return {**result, **_page(styles, offset, limit)}

    scope = _object(spec.get("scope", {}), "scope")
    container = _container(doc, scope)
    include_runs = _boolean(spec.get("include_runs", False), "include_runs")
    result["scope"] = scope
    if kind == "blocks":
        return {**result, **_page(_blocks(container, include_runs), offset, min(limit, 40))}
    if kind == "paragraphs":
        if "paragraph" in spec:
            number = spec["paragraph"]
            paragraph = _indexed(container.paragraphs, number, "paragraph")
            return {**result, "items": [_paragraph_info(paragraph, number, include_runs, detailed=True)]}
        items = (
            _paragraph_info(paragraph, number, include_runs)
            for number, paragraph in enumerate(container.paragraphs, 1)
        )
        return {**result, "total": len(container.paragraphs), **_page(items, offset, min(limit, 40))}
    if kind == "tables":
        items = (_table_info(table, number) for number, table in enumerate(container.tables, 1))
        return {**result, "total": len(container.tables), **_page(items, offset, limit)}
    if kind == "table":
        table = _indexed(container.tables, spec.get("table"), "table")
        return {**result, **_table_window(table, spec, limit, offset, include_runs)}
    if kind == "images":
        include_tables = _boolean(spec.get("include_tables", True), "include_tables")
        return {**result, **_page(_images(container, scope, include_tables, spec.get("paragraph")), offset, limit)}
    if kind == "search":
        return {**result, **_page(_search(container, scope, spec), offset, limit)}
    raise ValueError("Unknown Word read selector kind.")
