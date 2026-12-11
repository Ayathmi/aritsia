"""Bounded, addressable reads and edits for PPTX presentation objects."""

import math
import re
from contextlib import contextmanager
from itertools import islice

MAX_TEXT = 32_000
MAX_EXCERPT = 1_200
MAX_TABLE_CELLS = 800
EMU_PER_POINT = 12_700


def _text(operation, key):
    value = operation.get(key)
    if not isinstance(value, str) or len(value) > MAX_TEXT:
        raise ValueError(f"{key} must be text of up to {MAX_TEXT} characters.")
    return value


def _number(value, key, minimum, maximum):
    if type(value) not in (int, float) or not minimum <= value <= maximum:
        raise ValueError(f"{key} must be a number between {minimum} and {maximum}.")
    return value


def _integer(value, key, minimum, maximum):
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError(f"{key} must be an integer between {minimum} and {maximum}.")
    return value


def _index(operation, key, count):
    return _integer(operation.get(key), key, 1, count) - 1


def _points(value, key, minimum=1):
    return round(_number(value, key, minimum, 20_000) * EMU_PER_POINT)


def _to_points(value):
    return round(value / EMU_PER_POINT, 2) if value is not None else None


def _slide(document, selector):
    if "slide_id" in selector:
        if "slide" in selector:
            raise ValueError("Supply slide or slide_id, not both.")
        slide_id = _integer(selector["slide_id"], "slide_id", 256, 2_147_483_647)
        slide = document.slides.get(slide_id)
        if slide is None:
            raise ValueError("The requested slide_id does not exist.")
        return slide
    return document.slides[_index(selector, "slide", len(document.slides))]


def _iter_shapes(shapes, parent=()):
    for index, shape in enumerate(shapes, 1):
        address = (*parent, index)
        yield address, shape
        if hasattr(shape, "shapes"):
            yield from _iter_shapes(shape.shapes, address)


def _shape(slide, selector):
    if "shape_id" in selector:
        if "shape" in selector:
            raise ValueError("Supply shape or shape_id, not both.")
        shape_id = _integer(selector["shape_id"], "shape_id", 1, 4_294_967_295)
        for address, shape in _iter_shapes(slide.shapes):
            if shape.shape_id == shape_id:
                return address, shape
        raise ValueError("The requested shape_id does not exist on this slide.")
    index = _index(selector, "shape", len(slide.shapes))
    return (index + 1,), slide.shapes[index]


def _text_frame(shape):
    if not shape.has_text_frame:
        raise ValueError("The selected slide shape does not have a text frame.")
    return shape.text_frame


def _table(shape):
    if not shape.has_table:
        raise ValueError("The selected slide shape is not a table.")
    return shape.table


def _table_cell(table, operation, row_key="row", column_key="column"):
    row = _index(operation, row_key, len(table.rows))
    column = _index(operation, column_key, len(table.columns))
    return table.cell(row, column)


def _rgb(value):
    from pptx.dml.color import RGBColor

    if not isinstance(value, str) or not re.fullmatch(r"#?[0-9a-fA-F]{6}", value):
        raise ValueError("Color must be a six-digit RGB value such as #2962FF.")
    return RGBColor.from_string(value.removeprefix("#").upper())


def _fill(fill, value):
    if value == "none":
        fill.background()
    else:
        rgb = _rgb(value)
        fill.solid()
        fill.fore_color.rgb = rgb


def _style(operation, allowed):
    style = operation.get("style", {})
    if not isinstance(style, dict) or style.keys() - allowed:
        raise ValueError(f"style can contain only {', '.join(sorted(allowed))}.")
    return style


TEXT_STYLE = {"font_name", "font_size_pt", "color", "bold", "italic", "underline", "alignment"}
SHAPE_STYLE = {"fill_color", "line_color", "line_width_pt"}


def _style_font(font, style):
    from pptx.util import Pt

    for name in ("bold", "italic", "underline"):
        if name in style:
            if type(style[name]) is not bool:
                raise ValueError(f"{name} must be true or false.")
            setattr(font, name, style[name])
    if "font_name" in style:
        name = style["font_name"]
        if not isinstance(name, str) or not name.strip() or len(name) > 100:
            raise ValueError("font_name must be a nonempty name of up to 100 characters.")
        font.name = name
    if "font_size_pt" in style:
        font.size = Pt(_number(style["font_size_pt"], "font_size_pt", 1, 400))
    if "color" in style:
        font.color.rgb = _rgb(style["color"])


def _style_paragraph(paragraph, style, operation):
    from pptx.enum.text import PP_ALIGN

    if "alignment" in style:
        alignment = style["alignment"]
        if not isinstance(alignment, str) or alignment not in {"left", "center", "right", "justify"}:
            raise ValueError("alignment must be left, center, right or justify.")
        paragraph.alignment = PP_ALIGN[alignment.upper()]
    if "run" in operation:
        _style_font(paragraph.runs[_index(operation, "run", len(paragraph.runs))].font, style)
    elif style:
        _style_font(paragraph.font, style)
        for run in paragraph.runs:
            _style_font(run.font, style)


def _style_text(frame, style, operation=None):
    operation = operation or {}
    if "paragraph" in operation:
        paragraphs = [frame.paragraphs[_index(operation, "paragraph", len(frame.paragraphs))]]
    else:
        if "run" in operation:
            raise ValueError("A run must be addressed with its paragraph.")
        paragraphs = frame.paragraphs
    for paragraph in paragraphs:
        _style_paragraph(paragraph, style, operation)


def _style_shape(shape, style):
    if "fill_color" in style:
        if not hasattr(shape, "fill"):
            raise ValueError("The selected shape does not support a fill color.")
        _fill(shape.fill, style["fill_color"])
    if "line_color" in style or "line_width_pt" in style:
        if not hasattr(shape, "line"):
            raise ValueError("The selected shape does not support line styling.")
        if "line_color" in style:
            _fill(shape.line.fill, style["line_color"])
        if "line_width_pt" in style:
            shape.line.width = _points(style["line_width_pt"], "line_width_pt", 0)


def _geometry(operation, allow_missing_size=False):
    left = _points(operation.get("left_pt"), "left_pt", -20_000)
    top = _points(operation.get("top_pt"), "top_pt", -20_000)
    width = None if allow_missing_size and "width_pt" not in operation else _points(operation.get("width_pt"), "width_pt")
    height = None if allow_missing_size and "height_pt" not in operation else _points(operation.get("height_pt"), "height_pt")
    return left, top, width, height


def _title(slide, text, document):
    shape = slide.shapes.title
    if shape is None:
        shape = next((shape for shape in slide.shapes if shape.has_text_frame and shape.name == "Aritsia Slide Title"), None)
        if shape is None:
            shape = slide.shapes.add_textbox(
                round(document.slide_width * 0.05), round(document.slide_height * 0.04),
                round(document.slide_width * 0.9), round(document.slide_height * 0.12)
            )
            shape.name = "Aritsia Slide Title"
    shape.text_frame.text = text


def _insert_slide(document, operation, position, next_slide_id):
    from pptx.enum.shapes import PP_PLACEHOLDER

    layouts = document.slide_layouts
    layout = _index(operation, "layout", len(layouts)) if "layout" in operation else min(1, len(layouts) - 1)
    slide = document.slides.add_slide(layouts[layout])
    slide_ids = document.slides._sldIdLst
    new_id = slide_ids[-1]
    if new_id.id < next_slide_id <= 2_147_483_647:
        new_id.id = next_slide_id
    slide_ids.insert(position, new_id)
    if "title" in operation:
        _title(slide, _text(operation, "title"), document)
    if "text" in operation:
        body = next((shape for shape in slide.placeholders if shape.has_text_frame and
                     shape.placeholder_format.type in {PP_PLACEHOLDER.BODY, PP_PLACEHOLDER.OBJECT}), None)
        if body is None:
            body = slide.shapes.add_textbox(
                round(document.slide_width * 0.05), round(document.slide_height * 0.2),
                round(document.slide_width * 0.9), round(document.slide_height * 0.72)
            )
        body.text_frame.text = _text(operation, "text")
    return new_id.id


def _delete_slide(document, slide):
    from pptx.oxml.ns import qn

    if len(document.slides) == 1:
        raise ValueError("A presentation must keep at least one slide.")
    slide_ids = document.slides._sldIdLst
    entry = slide_ids[document.slides.index(slide)]
    # A section or custom show can reference the deleted slide independently of the main slide list.
    for element in document.element.iter():
        if element is entry:
            continue
        if element.get(qn("r:id")) == entry.rId or (
            element.tag.endswith("}sldId") and element.get("id") == str(entry.id)
        ):
            raise ValueError("Remove the slide from its section or custom show before deleting it.")
    own_notes = slide.notes_slide.part if slide.has_notes_slide else None
    for part in document.part.package.iter_parts():
        if part is document.part or part is slide.part or part is own_notes:
            continue
        if any(not rel.is_external and rel.target_part is slide.part for rel in part.rels.values()):
            raise ValueError("Remove links to this slide from other slides before deleting it.")
    slide_ids.remove(entry)
    document.part.drop_rel(entry.rId)
    # python-pptx allocates new slide part names by slide count.
    document.part.rename_slide_parts(entry.rId for entry in slide_ids)


def _add_image(slide, operation, image_sources):
    attachment_id = operation.get("image_attachment_id")
    source = image_sources.get(attachment_id) if isinstance(attachment_id, str) else None
    if source is None:
        raise ValueError("image_attachment_id must identify an image attached by the user.")
    geometry = _geometry(operation, allow_missing_size=True)
    try:
        return slide.shapes.add_picture(str(source), *geometry)
    except OSError:
        raise ValueError("The attached image could not be read by PowerPoint.") from None


def _add_table(slide, operation):
    rows = _integer(operation.get("rows"), "rows", 1, 100)
    columns = _integer(operation.get("columns"), "columns", 1, 100)
    if rows * columns > MAX_TABLE_CELLS:
        raise ValueError(f"A new table can contain at most {MAX_TABLE_CELLS} cells.")
    shape = slide.shapes.add_table(rows, columns, *_geometry(operation))
    if "values" in operation:
        values = operation["values"]
        if not isinstance(values, list) or len(values) != rows or any(
            not isinstance(row, list) or len(row) != columns for row in values
        ):
            raise ValueError("values must be a rectangular array matching rows and columns.")
        for row, entries in enumerate(values):
            for column, entry in enumerate(entries):
                shape.table.cell(row, column).text = _text({"value": entry}, "value")
    return shape


SHAPE_KINDS = {
    "rectangle": "RECTANGLE", "rounded_rectangle": "ROUNDED_RECTANGLE", "ellipse": "OVAL",
    "diamond": "DIAMOND", "triangle": "ISOSCELES_TRIANGLE", "hexagon": "HEXAGON",
    "chevron": "CHEVRON", "right_arrow": "RIGHT_ARROW", "left_arrow": "LEFT_ARROW", "star": "STAR_5_POINT"
}

CHART_TYPES = {
    "column": "COLUMN_CLUSTERED", "stacked_column": "COLUMN_STACKED",
    "bar": "BAR_CLUSTERED", "stacked_bar": "BAR_STACKED",
    "line": "LINE", "line_markers": "LINE_MARKERS", "area": "AREA", "pie": "PIE", "doughnut": "DOUGHNUT"
}


def _chart_data(operation, chart_type):
    from pptx.chart.data import CategoryChartData
    from pptx.chart.xlsx import CategoryWorkbookWriter
    from xlsxwriter import Workbook

    class LiteralChartWorkbookWriter(CategoryWorkbookWriter):
        @contextmanager
        def _open_worksheet(self, output):
            # The embedded workbook and chart cache must both contain literal labels.
            with Workbook(output, {"in_memory": True, "strings_to_formulas": False, "strings_to_urls": False}) as workbook:
                yield workbook, workbook.add_worksheet()

    class LiteralChartData(CategoryChartData):
        @property
        def _workbook_writer(self):
            return LiteralChartWorkbookWriter(self)

    categories = operation.get("categories")
    series = operation.get("series")
    if not isinstance(categories, list) or not 1 <= len(categories) <= 200:
        raise ValueError("categories must contain between 1 and 200 text labels.")
    if not isinstance(series, list) or not 1 <= len(series) <= 20:
        raise ValueError("series must contain between 1 and 20 data series.")
    if chart_type == "PIE" and len(series) != 1:
        raise ValueError("A pie chart requires exactly one data series.")

    data = LiteralChartData()
    data.categories = [_text({"category": label}, "category") for label in categories]
    for entry in series:
        if not isinstance(entry, dict) or not isinstance(entry.get("values"), list) or len(entry["values"]) != len(categories):
            raise ValueError("Each chart series must have one value per category.")
        values = [None if value is None else _number(value, "chart value", -1e300, 1e300) for value in entry["values"]]
        data.add_series(_text(entry, "name"), values)
    return data


def _chart_labels(chart, operation):
    if "title" in operation:
        title = _text(operation, "title")
        chart.has_title = bool(title)
        if title:
            chart.chart_title.text_frame.text = title
    if "legend" in operation:
        legend = operation["legend"]
        if type(legend) is not bool:
            raise ValueError("legend must be true or false.")
        chart.has_legend = legend


def _add_chart(slide, operation):
    from pptx.enum.chart import XL_CHART_TYPE

    kind = operation.get("chart_type")
    if not isinstance(kind, str) or kind not in CHART_TYPES:
        raise ValueError(f"chart_type must be one of {', '.join(CHART_TYPES)}.")
    chart_type = CHART_TYPES[kind]
    shape = slide.shapes.add_chart(XL_CHART_TYPE[chart_type], *_geometry(operation), _chart_data(operation, chart_type))
    _chart_labels(shape.chart, operation)
    return shape


def _chart_type(chart):
    try:
        return chart.chart_type.name
    except (NotImplementedError, ValueError):
        return "UNKNOWN"


def _can_replace_chart_data(chart, chart_type):
    return len(chart.plots) == 1 and chart_type in CHART_TYPES.values()


def _set_shape_z_order(shape, operation):
    element = shape.element
    siblings = list(element.getparent().iter_shape_elms())
    position = _index(operation, "position", len(siblings))
    previous = siblings.index(element)
    if position < previous:
        siblings[position].addprevious(element)
    elif position > previous:
        siblings[position].addnext(element)


def _add_shape(slide, operation, image_sources):
    from pptx.enum.shapes import MSO_SHAPE

    action = operation["action"]
    if action == "add_textbox":
        shape = slide.shapes.add_textbox(*_geometry(operation))
        shape.text_frame.text = _text(operation, "text")
    elif action == "add_shape":
        kind = operation.get("kind")
        if not isinstance(kind, str) or kind not in SHAPE_KINDS:
            raise ValueError(f"kind must be one of {', '.join(SHAPE_KINDS)}.")
        shape = slide.shapes.add_shape(MSO_SHAPE[SHAPE_KINDS[kind]], *_geometry(operation))
        if "text" in operation:
            shape.text_frame.text = _text(operation, "text")
    elif action == "add_image":
        shape = _add_image(slide, operation, image_sources)
    elif action == "add_chart":
        shape = _add_chart(slide, operation)
    else:
        shape = _add_table(slide, operation)
    if "name" in operation:
        shape.name = _text(operation, "name")
    allowed_style = SHAPE_STYLE | TEXT_STYLE if shape.has_text_frame else SHAPE_STYLE
    style = _style(operation, allowed_style)
    _style_shape(shape, {key: value for key, value in style.items() if key in SHAPE_STYLE})
    if shape.has_text_frame:
        _style_text(shape.text_frame, {key: value for key, value in style.items() if key in TEXT_STYLE})


def _edit_shape(slide, operation):
    _, shape = _shape(slide, operation)
    action = operation["action"]
    if action == "set_shape_text":
        frame = _text_frame(shape)
        frame.text = _text(operation, "text")
        _style_text(frame, _style(operation, TEXT_STYLE))
    elif action == "set_run_text":
        frame = _text_frame(shape)
        paragraph = frame.paragraphs[_index(operation, "paragraph", len(frame.paragraphs))]
        run = paragraph.runs[_index(operation, "run", len(paragraph.runs))]
        run.text = _text(operation, "text")
    elif action == "append_shape_paragraph":
        paragraph = _text_frame(shape).add_paragraph()
        paragraph.text = _text(operation, "text")
        _style_paragraph(paragraph, _style(operation, TEXT_STYLE), {})
    elif action == "set_text_style":
        _style_text(_text_frame(shape), _style(operation, TEXT_STYLE), operation)
    elif action == "set_shape_geometry":
        for key, minimum in (("left", -20_000), ("top", -20_000), ("width", 1), ("height", 1)):
            field = f"{key}_pt"
            if field in operation:
                setattr(shape, key, _points(operation[field], field, minimum))
        if "rotation" in operation:
            shape.rotation = _number(operation["rotation"], "rotation", -360, 360)
    elif action == "set_shape_style":
        _style_shape(shape, _style(operation, SHAPE_STYLE))
    elif action == "set_shape_z_order":
        _set_shape_z_order(shape, operation)
    elif action == "delete_shape":
        if not slide.shapes.turbo_add_enabled:
            slide.shapes.turbo_add_enabled = True
        shape.element.getparent().remove(shape.element)
    elif action == "set_table_cell":
        cell = _table_cell(_table(shape), operation)
        if cell.is_spanned:
            raise ValueError("Use the top-left cell of the merged area.")
        if "text" in operation:
            cell.text = _text(operation, "text")
        style = _style(operation, TEXT_STYLE | {"fill_color"})
        if "fill_color" in style:
            _fill(cell.fill, style["fill_color"])
        _style_text(cell.text_frame, style, operation)
    elif action == "merge_table_cells":
        table = _table(shape)
        _table_cell(table, operation).merge(_table_cell(table, operation, "end_row", "end_column"))
    elif action == "replace_chart_data":
        if not shape.has_chart:
            raise ValueError("The selected shape is not a chart.")
        chart_type = _chart_type(shape.chart)
        if not _can_replace_chart_data(shape.chart, chart_type):
            raise ValueError("Replace data on a supported single-plot category chart.")
        shape.chart.replace_data(_chart_data(operation, chart_type))
        _chart_labels(shape.chart, operation)
    else:
        raise ValueError("Unknown PowerPoint operation.")


SLIDE_EDIT_ACTIONS = {"move_slide", "delete_slide", "set_slide_title", "set_slide_background", "set_notes"}
SHAPE_EDIT_ACTIONS = {
    "set_shape_text", "set_run_text", "append_shape_paragraph", "set_text_style", "set_shape_geometry",
    "set_shape_style", "set_shape_z_order", "delete_shape", "set_table_cell", "merge_table_cells", "replace_chart_data"
}


def edit_powerpoint(source, dest, operations, image_sources):
    from pptx import Presentation

    document = Presentation(source)
    next_slide_id = max((slide.slide_id for slide in document.slides), default=255) + 1
    for operation in operations:
        action = operation.get("action")
        if not isinstance(action, str):
            raise ValueError("Unknown PowerPoint operation.")
        if action in {"append_slide", "insert_slide"}:
            slide_count = len(document.slides)
            position = slide_count if action == "append_slide" else _index(operation, "position", slide_count + 1)
            added_id = _insert_slide(document, operation, position, next_slide_id)
            next_slide_id = max(next_slide_id, added_id + 1)
            continue
        if action in SLIDE_EDIT_ACTIONS:
            slide = _slide(document, operation)
            if action == "move_slide":
                position = _index(operation, "position", len(document.slides))
                slide_ids = document.slides._sldIdLst
                entry = slide_ids[document.slides.index(slide)]
                slide_ids.remove(entry)
                slide_ids.insert(position, entry)
            elif action == "delete_slide":
                _delete_slide(document, slide)
            elif action == "set_slide_title":
                _title(slide, _text(operation, "title"), document)
            elif action == "set_notes":
                notes = slide.notes_slide.notes_text_frame
                if notes is None:
                    raise ValueError("The slide has no notes text frame.")
                notes.text = _text(operation, "text")
            elif operation.get("inherit") is True:
                slide.follow_master_background = True
            else:
                _fill(slide.background.fill, operation.get("fill_color"))
        elif action in {"add_textbox", "add_shape", "add_image", "add_table", "add_chart"}:
            _add_shape(_slide(document, operation), operation, image_sources)
        elif action in SHAPE_EDIT_ACTIONS:
            _edit_shape(_slide(document, operation), operation)
        else:
            raise ValueError("Unknown PowerPoint operation.")
    document.save(dest)


def _excerpt(value):
    return value[:MAX_EXCERPT]


def _page(items, selector, limit):
    offset = _integer(selector.get("offset", 0), "offset", 0, len(items))
    end = min(offset + limit, len(items))
    return items[offset:end], offset, end if end < len(items) else None


def _read_font(font):
    from pptx.enum.dml import MSO_COLOR_TYPE, MSO_FILL

    result = {
        "font_name": font.name, "font_size_pt": _to_points(font.size),
        "bold": font.bold, "italic": font.italic,
        "underline": font.underline if type(font.underline) is bool else None
    }
    if font.fill.type == MSO_FILL.SOLID and font.color.type == MSO_COLOR_TYPE.RGB:
        result["color"] = f"#{font.color.rgb}"
    return result


def _read_text(frame, selector, limit):
    def read_run(run, index):
        return {"run": index, "text": _excerpt(run.text), "style": _read_font(run.font)}

    if "paragraph" in selector:
        index = _index(selector, "paragraph", len(frame.paragraphs))
        paragraph = frame.paragraphs[index]
        if "run" in selector:
            run_index = _index(selector, "run", len(paragraph.runs))
            return {"paragraph": index + 1, **read_run(paragraph.runs[run_index], run_index + 1)}
        runs, offset, next_offset = _page(paragraph.runs, selector, limit)
        return {
            "paragraph": index + 1, "text": _excerpt(paragraph.text),
            "alignment": paragraph.alignment.name.lower() if paragraph.alignment is not None else None,
            "runs": [read_run(run, number) for number, run in enumerate(runs, offset + 1)],
            "run_count": len(paragraph.runs), "next_offset": next_offset
        }
    if "run" in selector:
        raise ValueError("A run must be addressed with its paragraph.")
    paragraphs, offset, next_offset = _page(frame.paragraphs, selector, limit)
    return {
        "paragraphs": [
            {
                "paragraph": number, "text": _excerpt(paragraph.text), "run_count": len(paragraph.runs),
                "alignment": paragraph.alignment.name.lower() if paragraph.alignment is not None else None
            }
            for number, paragraph in enumerate(paragraphs, offset + 1)
        ],
        "paragraph_count": len(frame.paragraphs), "next_offset": next_offset
    }


def _read_shape(address, shape):
    result = {
        "shape_id": shape.shape_id, "shape_path": list(address), "name": _excerpt(shape.name),
        "kind": shape.shape_type.name.lower() if shape.shape_type is not None else "unknown",
        "left_pt": _to_points(shape.left), "top_pt": _to_points(shape.top),
        "width_pt": _to_points(shape.width), "height_pt": _to_points(shape.height),
        "rotation": shape.rotation, "coordinate_space": "slide" if len(address) == 1 else "group"
    }
    if len(address) == 1:
        result["shape"] = address[0]
    if shape.has_text_frame:
        result["text"] = _excerpt(shape.text_frame.text)
    if shape.has_table:
        result["rows"] = len(shape.table.rows)
        result["columns"] = len(shape.table.columns)
    if shape.has_chart:
        result["chart_type"] = _chart_type(shape.chart).lower()
    return result


def _read_fill(fill):
    from pptx.enum.dml import MSO_COLOR_TYPE, MSO_FILL

    if fill.type == MSO_FILL.BACKGROUND:
        return "none"
    if fill.type == MSO_FILL.SOLID and fill.fore_color.type == MSO_COLOR_TYPE.RGB:
        return f"#{fill.fore_color.rgb}"
    return None


def _read_shape_style(shape):
    style = {}
    if hasattr(shape, "fill"):
        style["fill_color"] = _read_fill(shape.fill)
    if hasattr(shape, "line"):
        style["line_color"] = _read_fill(shape.line.fill)
        style["line_width_pt"] = _to_points(shape.line.width)
    return style


def _read_chart(chart, selector, limit):
    if {"row", "column", "paragraph", "run"}.intersection(selector):
        raise ValueError("Use offset and limit to page through chart categories.")
    chart_type = _chart_type(chart)
    replaceable = _can_replace_chart_data(chart, chart_type)
    result = {"chart_type": chart_type.lower(), "plot_count": len(chart.plots), "can_replace_data": replaceable}
    if chart.has_title and chart.chart_title.has_text_frame:
        result["title"] = _excerpt(chart.chart_title.text_frame.text)
    if not replaceable:
        return result
    categories = list(chart.plots[0].categories)
    # Keep each series aligned with the selected categories, including empty points.
    page, offset, next_offset = _page(categories, selector, limit)
    return {
        **result,
        "categories": [_excerpt(category.label) for category in page], "category_count": len(categories),
        "series_count": len(chart.series),
        "series": [
            {
                "name": _excerpt(series.name or ""),
                "values": [
                    value if value is not None and math.isfinite(value) else None
                    for value in series.values[offset:offset + len(page)]
                ]
            }
            for series in islice(chart.series, 20)
        ],
        "legend": chart.has_legend, "next_offset": next_offset
    }


def _read_table(table, selector, limit):
    if "row" in selector or "column" in selector:
        cell = _table_cell(table, selector)
        return {
            "row": selector["row"], "column": selector["column"], "spanned": cell.is_spanned,
            **_read_text(cell.text_frame, selector, limit)
        }
    if "paragraph" in selector or "run" in selector:
        raise ValueError("Select a table row and column to read its paragraphs or runs.")
    columns = len(table.columns)
    page, _, next_offset = _page(range(len(table.rows) * columns), selector, limit)
    cells = []
    for index in page:
        row, column = divmod(index, columns)
        cell = table.cell(row, column)
        cells.append({
            "row": row + 1, "column": column + 1, "text": _excerpt(cell.text), "spanned": cell.is_spanned,
            "row_span": cell.span_height, "column_span": cell.span_width
        })
    return {"cells": cells, "next_offset": next_offset}


def _slide_outline(document, slide):
    title = slide.shapes.title
    if title is None:
        title = next((shape for shape in slide.shapes if shape.has_text_frame and shape.name == "Aritsia Slide Title"), None)
    return {
        "slide": document.slides.index(slide) + 1, "slide_id": slide.slide_id,
        "title": _excerpt(title.text if title is not None else slide.name),
        "layout_name": _excerpt(slide.slide_layout.name), "top_level_shape_count": len(slide.shapes)
    }


def read_powerpoint(source, selector, limit):
    from pptx import Presentation

    document = Presentation(source)
    if not isinstance(selector, dict):
        raise ValueError("A PowerPoint selector must be an object.")
    limit = _integer(limit, "limit", 1, 100)
    has_shape = "shape" in selector or "shape_id" in selector
    if not {"slide", "slide_id"}.intersection(selector):
        if has_shape or {"row", "column", "paragraph", "run"}.intersection(selector):
            raise ValueError("A PowerPoint object must be addressed within a slide.")
        slides, _, next_offset = _page(list(document.slides), selector, limit)
        return {
            "slide_count": len(document.slides),
            "slide_width_pt": _to_points(document.slide_width), "slide_height_pt": _to_points(document.slide_height),
            "layouts": [{"layout": n, "name": _excerpt(layout.name)} for n, layout in enumerate(document.slide_layouts, 1)],
            "slides": [_slide_outline(document, slide) for slide in slides], "next_offset": next_offset
        }

    slide = _slide(document, selector)
    result = _slide_outline(document, slide)
    if has_shape:
        address, shape = _shape(slide, selector)
        if shape.has_table:
            detail = _read_table(shape.table, selector, limit)
        elif shape.has_chart:
            detail = {"chart": _read_chart(shape.chart, selector, limit)}
        elif "row" in selector or "column" in selector:
            raise ValueError("The selected slide shape is not a table.")
        elif shape.has_text_frame:
            detail = _read_text(shape.text_frame, selector, limit)
        else:
            detail = {}
        return {**result, "shape": {**_read_shape(address, shape), "style": _read_shape_style(shape), **detail}}

    if {"row", "column", "paragraph", "run"}.intersection(selector):
        raise ValueError("Select a slide shape to read text or table cells.")
    all_shapes = list(_iter_shapes(slide.shapes))
    shapes, _, next_offset = _page(all_shapes, selector, limit)
    notes = slide.notes_slide.notes_text_frame if slide.has_notes_slide else None
    return {
        **result,
        "background_color": None if slide.follow_master_background else _read_fill(slide.background.fill),
        "inherit_background": slide.follow_master_background,
        "notes": _excerpt(notes.text) if notes is not None else "",
        "shape_count": len(all_shapes), "shapes": [_read_shape(address, shape) for address, shape in shapes],
        "next_offset": next_offset
    }
