"""Read and edit spreadsheet working copies using bounded ranges and native XLSX objects."""

from __future__ import annotations

import math
import re
from copy import copy, deepcopy
from datetime import date, datetime, time, timedelta
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4

from openpyxl import load_workbook
from openpyxl.cell.cell import MergedCell
from openpyxl.chart import AreaChart, BarChart, DoughnutChart, LineChart, PieChart, Reference, ScatterChart, Series
from openpyxl.comments import Comment
from openpyxl.drawing.image import Image
from openpyxl.formatting.rule import CellIsRule, ColorScaleRule, FormulaRule
from openpyxl.formula.tokenizer import Token, Tokenizer, TokenizerError
from openpyxl.formula.translate import Translator
from openpyxl.styles import PatternFill, Side
from openpyxl.utils.cell import column_index_from_string, get_column_letter, quote_sheetname, range_boundaries
from openpyxl.workbook.defined_name import DefinedName
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.table import Table, TableStyleInfo

MAX_ROW = 1048576
MAX_COLUMN = 16384
MAX_OPERATION_CELLS = 50_000
MAX_READ_CELLS = 400
HEX_COLOR = re.compile(r"#?([0-9a-fA-F]{6}|[0-9a-fA-F]{8})\Z")
A1 = re.compile(r"(\$?)([A-Z]{1,3})(\$?)([1-9][0-9]*)\Z", re.IGNORECASE)
EXTERNAL_FORMULA = re.compile(
    r"\||\[[^\]]+\][^!()+*/&=<>\r\n]{0,200}!|\b(?:WEBSERVICE|RTD|HYPERLINK|IMAGE|STOCKHISTORY|CALL|REGISTER(?:\.ID)?)\s*\(",
    re.IGNORECASE,
)


def _int(value, name, minimum=1, maximum=MAX_ROW):
    if type(value) is not int or not minimum <= value <= maximum:
        raise ValueError(f"{name} must be an integer between {minimum} and {maximum}.")
    return value


def _text(value, name, maximum=32767):
    if not isinstance(value, str) or not value or len(value) > maximum:
        raise ValueError(f"{name} must be a non-empty string of at most {maximum} characters.")
    return value


def _color(value):
    match = HEX_COLOR.fullmatch(value) if isinstance(value, str) else None
    if not match:
        raise ValueError("Use a hexadecimal RGB or ARGB color.")
    color = match[1].upper()
    return "FF" + color if len(color) == 6 else color


def _sheet(book, name):
    if not isinstance(name, str) or name not in book.sheetnames:
        raise ValueError("Select an existing sheet by its exact name.")
    sheet = book[name]
    if sheet not in book.worksheets:
        raise ValueError("Select a worksheet containing cells.")
    return sheet


def _sheet_name(book, value, except_title=None):
    name = _text(value, "sheet name", 31)
    if re.search(r"[\\/*?:\[\]]", name) or name[0] == "'" or name[-1] == "'":
        raise ValueError("The sheet name contains invalid characters.")
    if any(title != except_title and title.casefold() == name.casefold() for title in book.sheetnames):
        raise ValueError("A sheet with that name already exists.")
    return name


def _bounds(value, cell_limit=MAX_OPERATION_CELLS):
    if not isinstance(value, str) or len(value) > 40:
        raise ValueError("Supply a finite A1 cell or range on the selected sheet.")
    try:
        left, top, right, bottom = range_boundaries(value.upper())
    except ValueError:
        raise ValueError("Supply a finite A1 cell or range on the selected sheet.") from None
    if None in (left, top, right, bottom) or not (1 <= left <= right <= MAX_COLUMN and 1 <= top <= bottom <= MAX_ROW):
        raise ValueError("Supply a finite A1 range within worksheet bounds.")
    if cell_limit is not None and (right - left + 1) * (bottom - top + 1) > cell_limit:
        raise ValueError(f"This operation is limited to {cell_limit} cells.")
    return left, top, right, bottom


def _range_name(bounds):
    left, top, right, bottom = bounds
    first = f"{get_column_letter(left)}{top}"
    last = f"{get_column_letter(right)}{bottom}"
    return first if first == last else f"{first}:{last}"


def _single(value):
    left, top, right, bottom = _bounds(value, 1)
    return top, left


def _local_formula(value, require_equals=False):
    formula = _text(value, "formula", 8192)
    if EXTERNAL_FORMULA.search(formula) or (require_equals and (not formula.startswith("=") or len(formula) == 1)):
        raise ValueError("Formulas must use local workbook data and cell formulas must begin with '='.")
    return formula


def _rows(sheet, bounds):
    left, top, right, bottom = bounds
    return sheet.iter_rows(min_col=left, min_row=top, max_col=right, max_row=bottom)


def _cell_value(cell, value, formula=False):
    if isinstance(cell, MergedCell):
        if value is None and not formula:
            return
        raise ValueError(f"Cell {cell.coordinate} is inside a merged range. Write to its top-left cell.")
    if formula:
        value = _local_formula(value, require_equals=True)
    elif type(value) not in (str, int, float, bool, type(None)) or (
        isinstance(value, str) and len(value) > 32767
    ) or (isinstance(value, float) and not math.isfinite(value)):
        raise ValueError("Use finite numeric, boolean, plain text, or null cell values.")
    cell.value = value
    if isinstance(value, str) and not formula:
        cell.data_type = "s"


def _display(value):
    if isinstance(value, str):
        return value[:1200]
    if isinstance(value, (date, time)):
        return value.isoformat()
    if isinstance(value, timedelta):
        return str(value)
    if hasattr(value, "text"):
        return str(value.text)[:1200]
    if value is not None and not isinstance(value, (float, int, bool)):
        return str(value)[:1200]
    return value


def read_excel(source, selector, limit):
    book = load_workbook(source, read_only=False, keep_links=False, rich_text=True)
    try:
        kind = selector.get("kind", "cells" if selector.get("sheet") else "overview")
        offset = _int(selector.get("offset", 0), "offset", 0)
        if kind == "overview":
            sheets = book.worksheets[offset:offset + limit]
            return {
                "format": "xlsx",
                "active_sheet": book.active.title if book.active else None,
                "sheets": [{"name": sheet.title, "dimensions": sheet.dimensions, "state": sheet.sheet_state}
                           for sheet in sheets],
                "next_offset": offset + len(sheets) if offset + len(sheets) < len(book.worksheets) else None,
            }
        if kind == "names":
            names = list(_sheet(book, selector["sheet"]).defined_names.values()) if "sheet" in selector else list(book.defined_names.values())
            page = names[offset:offset + limit]
            return {
                "format": "xlsx",
                "names": [{"name": name.name, "reference": _display(name.attr_text)} for name in page],
                "next_offset": offset + len(page) if offset + len(page) < len(names) else None,
            }
        sheet = _sheet(book, selector.get("sheet"))
        if kind == "sheet":
            collections = [
                ("merged_range", str(item)) for item in sheet.merged_cells.ranges
            ] + [
                ("table", {"name": table.name, "range": table.ref}) for table in sheet.tables.values()
            ] + [
                ("validation", {"range": str(rule.sqref), "kind": rule.type, "operator": rule.operator})
                for rule in sheet.data_validations.dataValidation
            ] + [
                ("conditional_format", str(rule.sqref)) for rule in sheet.conditional_formatting
            ]
            page = collections[offset:offset + limit]
            return {
                "format": "xlsx", "sheet": sheet.title, "dimensions": sheet.dimensions,
                "freeze_panes": sheet.freeze_panes, "filter_range": sheet.auto_filter.ref,
                "charts": len(sheet._charts), "images": len(sheet._images),
                "features": [{"kind": feature, "value": value} for feature, value in page],
                "next_offset": offset + len(page) if offset + len(page) < len(collections) else None,
            }
        if kind != "cells":
            raise ValueError("XLSX selector kind must be overview, sheet, cells, or names.")
        target = selector.get("range", f"A1:{get_column_letter(min(12, sheet.max_column))}{sheet.max_row}")
        left, top, right, bottom = _bounds(target, None)
        width = right - left + 1
        if width > MAX_READ_CELLS:
            raise ValueError("Select a narrower range for a structured read (up to 400 columns).")
        start = min(top + offset, bottom + 1)
        end = min(bottom, start + min(limit, MAX_READ_CELLS // width) - 1)
        result = []
        for row in _rows(sheet, (left, start, right, end)) if start <= end else ():
            cells = []
            for cell in row:
                data = {"cell": cell.coordinate, "value": _display(cell.value), "type": cell.data_type}
                if selector.get("include_styles") is True:
                    data.update(number_format=cell.number_format, style=cell.style_id, bold=cell.font.bold)
                if selector.get("include_comments") is True and cell.comment:
                    data["comment"] = _display(cell.comment.text)
                cells.append(data)
            result.append(cells)
        return {
            "format": "xlsx", "sheet": sheet.title, "range": target,
            "offset": offset, "rows": result, "next_offset": end - top + 1 if end < bottom else None,
        }
    finally:
        book.close()


def _grid(sheet, bounds, values, formula=False):
    left, top, right, bottom = bounds
    height, width = bottom - top + 1, right - left + 1
    if not isinstance(values, list) or len(values) != height or any(
        not isinstance(row, list) or len(row) != width for row in values
    ):
        raise ValueError("Supply a rectangular grid matching the target range.")
    for row, row_values in zip(_rows(sheet, bounds), values):
        for cell, value in zip(row, row_values):
            _cell_value(cell, value, formula=formula and value is not None)


def _snapshot(cell):
    return copy(cell.value), cell.data_type, copy(cell._style), copy(cell.comment), copy(cell.hyperlink), cell.coordinate


def _paste(cell, data, translate):
    value, data_type, style, comment, hyperlink, origin = data
    if data_type == "f" and origin != cell.coordinate:
        if not isinstance(value, str):
            raise ValueError("Array and data-table formulas cannot be moved between cells.")
        if translate:
            value = Translator(value, origin=origin).translate_formula(cell.coordinate)
    cell.value = value
    cell.data_type = data_type
    cell._style = style
    cell.comment = comment
    cell._hyperlink = None
    if hyperlink:
        cell.hyperlink = hyperlink
        cell.value = value
        cell.data_type = data_type


def _movable_rows(sheet, bounds):
    rows = list(_rows(sheet, bounds))
    if any(isinstance(cell, MergedCell) for row in rows for cell in row):
        raise ValueError("Unmerge the affected cells before copying, moving, or sorting.")
    return rows


def _transfer(book, sheet, operation):
    source = _bounds(operation.get("range"))
    left, top, right, bottom = source
    target_sheet = _sheet(book, operation.get("target_sheet", sheet.title))
    target_top, target_left = _single(operation.get("target"))
    target = _bounds(_range_name((target_left, target_top, target_left + right - left, target_top + bottom - top)))
    rows = _movable_rows(sheet, source)
    target_rows = _movable_rows(target_sheet, target)
    moving = operation["action"] == "move_range"
    source_coordinates = {cell.coordinate for row in rows for cell in row} if target_sheet is sheet else set()
    if operation.get("overwrite") is not True and any(
        cell.value is not None and cell.coordinate not in source_coordinates for row in target_rows for cell in row
    ):
        raise ValueError("The destination contains data. Choose another range or explicitly set overwrite.")
    if target_sheet is not sheet and moving:
        raise ValueError("Use copy_range for transfers between sheets.")
    data = [[_snapshot(cell) for cell in row] for row in rows]
    if moving:
        for row in rows:
            for cell in row:
                _paste(cell, (None, "n", None, None, None, cell.coordinate), False)
    for row, snapshots in zip(target_rows, data):
        for cell, snapshot in zip(row, snapshots):
            _paste(cell, snapshot, operation.get("translate_formulas", True) is not False)


def _sort(sheet, operation):
    rows = _movable_rows(sheet, _bounds(operation.get("range")))
    if operation.get("header") is True:
        rows = rows[1:]
    if not rows:
        return
    key_specs = operation.get("keys") or [{"column": 1}]
    if not isinstance(key_specs, list) or len(key_specs) > 8:
        raise ValueError("Supply up to eight sort keys.")
    snapshots = [[_snapshot(cell) for cell in row] for row in rows]
    for key in reversed(key_specs):
        if not isinstance(key, dict):
            raise ValueError("Each sort key needs a relative column number.")
        column = _int(key.get("column"), "column", 1, len(rows[0])) - 1
        values = [row for row in snapshots if row[column][0] not in ("", None)]
        blanks = [row for row in snapshots if row[column][0] in ("", None)]

        def compare(row):
            value = row[column][0]
            if type(value) in (int, float):
                return 0, value
            return 1, str(_display(value)).casefold()

        snapshots = sorted(values, key=compare, reverse=key.get("descending") is True) + blanks
    for row, data in zip(rows, snapshots):
        for cell, snapshot in zip(row, data):
            _paste(cell, snapshot, True)


def _patch_style(old, changes, fields):
    if not isinstance(changes, dict) or not changes or set(changes) - fields.keys():
        raise ValueError(f"Supported style fields: {', '.join(fields)}.")
    result = copy(old)
    for key, value in changes.items():
        attribute, transform = fields[key]
        setattr(result, attribute, transform(value))
    return result


def _identity(value):
    return value


def _apply_style(cell, style):
    if not isinstance(style, dict) or not style or set(style) - {"font", "fill", "border", "alignment", "number_format"}:
        raise ValueError("Styles use font, fill, border, alignment, and number_format.")
    if "font" in style:
        cell.font = _patch_style(cell.font, style["font"], {
            "name": ("name", _identity), "size": ("sz", _identity),
            "bold": ("b", _identity), "italic": ("i", _identity), "strike": ("strike", _identity),
            "underline": ("u", lambda value: "single" if value is True else None if value is False else value),
            "color": ("color", _color),
        })
    if "fill" in style:
        cell.fill = PatternFill("solid", fgColor=_color(style["fill"])) if style["fill"] else PatternFill()
    if "alignment" in style:
        cell.alignment = _patch_style(cell.alignment, style["alignment"], {
            "horizontal": ("horizontal", _identity), "vertical": ("vertical", _identity),
            "wrap": ("wrapText", _identity), "shrink": ("shrinkToFit", _identity),
            "rotation": ("textRotation", _identity), "indent": ("indent", _identity),
        })
    if "border" in style:
        def side(value):
            if value is None:
                return Side()
            if isinstance(value, str):
                return Side(style=value)
            if not isinstance(value, dict) or set(value) - {"style", "color"}:
                raise ValueError("Use a line style or a style/color object for each border side.")
            return Side(style=value.get("style", "thin"), color=_color(value["color"]) if "color" in value else None)

        cell.border = _patch_style(cell.border, style["border"], {
            name: (name, side) for name in ("left", "right", "top", "bottom", "diagonal")
        })
    if "number_format" in style:
        cell.number_format = _text(style["number_format"], "number_format", 255)


def _column_index(value):
    if isinstance(value, str) and re.fullmatch("[A-Za-z]{1,3}", value):
        value = column_index_from_string(value.upper())
    return _int(value, "column", 1, MAX_COLUMN)


def _formula_references(value, worksheet, rewrite):
    if not isinstance(value, str):
        raise ValueError("Structural edits cannot safely rewrite array/data-table formulas.")
    prefixed = value.startswith("=")
    try:
        parsed = Tokenizer(value if prefixed else "=" + value)
    except TokenizerError:
        raise ValueError("A formula could not be resolved safely for this structural edit.") from None
    for token in parsed.items:
        if token.type != Token.OPERAND or token.subtype != Token.RANGE:
            continue
        qualifier, delimiter, address = token.value.rpartition("!")
        referenced_sheet = worksheet
        if delimiter:
            referenced_sheet = qualifier[1:-1].replace("''", "'") if qualifier.startswith("'") else qualifier
            if "[" in referenced_sheet:
                continue  # External workbook links are left intact.
            if ":" in referenced_sheet:
                raise ValueError("Structural edits on workbooks with 3-D sheet references are unsupported.")
        replaced = rewrite(referenced_sheet, address, bool(delimiter))
        if replaced is not None:
            name, address = replaced
            token.value = address if name is None or address == "#REF!" else quote_sheetname(name) + "!" + address
    rendered = parsed.render()
    return rendered if prefixed else rendered[1:]


def _rewrite_workbook_refs(book, rewrite):
    for sheet in book.worksheets:
        for cell in sheet._cells.values():
            if cell.data_type == "f":
                cell.value = _formula_references(cell.value, sheet.title, rewrite)
        for name in sheet.defined_names.values():
            if name.attr_text:
                name.attr_text = _formula_references(name.attr_text, sheet.title, rewrite)
    for name in book.defined_names.values():
        if name.attr_text:
            name.attr_text = _formula_references(name.attr_text, None, rewrite)


def _advanced_ranges(sheet):
    return bool(sheet.tables or sheet.merged_cells.ranges or sheet._charts or sheet._images or sheet._pivots or
                sheet.data_validations.dataValidation or len(sheet.conditional_formatting) or
                sheet.auto_filter.ref or sheet.print_area or sheet.print_title_rows or sheet.print_title_cols)


def _axis_interval(low, high, start, amount, insert):
    if insert:
        return low + (amount if low >= start else 0), high + (amount if high >= start else 0)
    end = start + amount - 1
    if high < start:
        return low, high
    if low > end:
        return low - amount, high - amount
    if low >= start and high <= end:
        return None
    return min(low, start), (high - amount if high > end else start - 1)


def _rewrite_axis_address(address, rows, start, amount, insert):
    expressions = address.split(":")
    matches = [A1.fullmatch(part) for part in expressions]
    if len(matches) > 2 or not all(matches):
        if any(re.fullmatch(r"\$?[A-Za-z]{1,3}|\$?[0-9]+", part) for part in expressions) and len(expressions) == 2:
            raise ValueError("Use bounded A1 references before inserting or deleting rows or columns.")
        return address  # Named ranges and structured references are separate objects.
    values = [int(match[4]) if rows else column_index_from_string(match[2]) for match in matches]
    if values != sorted(values):
        raise ValueError("Use forward A1 ranges before inserting or deleting rows or columns.")
    interval = _axis_interval(values[0], values[-1], start, amount, insert)
    if interval is None:
        return "#REF!"
    if interval[-1] > (MAX_ROW if rows else MAX_COLUMN):
        raise ValueError("The structural edit would move a reference outside the worksheet.")
    output = []
    for match, value in zip(matches, interval):
        col_absolute, column, row_absolute, row = match.groups()
        output.append(f"{col_absolute}{column if rows else get_column_letter(value)}{row_absolute}{value if rows else row}")
    return ":".join(output)


def _dimension_update(sheet, rows, start, amount, insert):
    dims = sheet.row_dimensions if rows else sheet.column_dimensions
    ordered = sorted(dims.items(), key=lambda item: item[0] if rows else _column_index(item[0]), reverse=insert)
    for key, dim in ordered:
        index = key if rows else _column_index(key)
        if not rows and dim.min is not None and dim.max != dim.min:
            raise ValueError("Ungroup columns before inserting or deleting around grouped dimensions.")
        if index < start:
            continue
        del dims[key]
        interval = _axis_interval(index, index, start, amount, insert)
        if interval is None:
            continue
        new_index = interval[0]
        dim.index = new_index if rows else get_column_letter(new_index)
        if not rows:
            dim.min = dim.max = new_index
        dims[dim.index] = dim


def _change_axis(book, sheet, operation):
    action = operation["action"]
    rows, insert = action.endswith("_rows"), action.startswith("insert_")
    end = MAX_ROW if rows else MAX_COLUMN
    start = _int(operation.get("index"), "index", 1, end)
    amount = _int(operation.get("count", 1), "count", 1, min(1000, end - start + 1))
    if any(_advanced_ranges(other) for other in book.worksheets):
        raise ValueError("Row and column insertion/deletion requires a workbook without charts, tables, merges, filters, validation, or print ranges.")
    dimension = sheet.max_row if rows else sheet.max_column
    orthogonal = sheet.max_column if rows else sheet.max_row
    if insert and dimension >= start and dimension + amount > end:
        raise ValueError("The insertion would move existing data outside the worksheet.")
    if (max(0, dimension - start + 1) * orthogonal) > 250_000:
        raise ValueError("The structural edit would shift too many cells at once.")

    def rewrite(target, address, explicit):
        if target and target.casefold() == sheet.title.casefold():
            translated = _rewrite_axis_address(address, rows, start, amount, insert)
            if translated != address:
                return target if explicit else None, translated

    _rewrite_workbook_refs(book, rewrite)
    _dimension_update(sheet, rows, start, amount, insert)
    methods = {"insert_rows": sheet.insert_rows, "delete_rows": sheet.delete_rows,
               "insert_columns": sheet.insert_cols, "delete_columns": sheet.delete_cols}
    methods[action](start, amount)


def _change_sheet_reference(book, title, replacement):
    if any(sheet._charts or sheet._pivots or sheet.data_validations.dataValidation or
           len(sheet.conditional_formatting) for sheet in book.worksheets):
        raise ValueError("Sheet rename/delete cannot safely update the workbook's chart, pivot, validation, or conditional-format references.")

    def rewrite(target, address, explicit):
        if explicit and target.casefold() == title.casefold():
            return (replacement, address) if replacement is not None else (None, "#REF!")

    _rewrite_workbook_refs(book, rewrite)


def _add_table(book, sheet, operation):
    name = _text(operation.get("name"), "table name", 255)
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.]*", name) or A1.fullmatch(name) or book._duplicate_name(name):
        raise ValueError("Use a unique table name that is not a cell reference.")
    bounds = _bounds(operation.get("range"))
    rows = list(_rows(sheet, bounds))
    headers = [cell.value for cell in rows[0]]
    if len(rows) < 2 or any(not isinstance(h, str) or not h.strip() for h in headers):
        raise ValueError("A table requires a row of text headers and at least one data row.")
    if len({header.casefold().strip() for header in headers}) != len(headers):
        raise ValueError("Table headers must be unique.")
    table = Table(displayName=name, ref=_range_name(bounds))
    table.tableStyleInfo = TableStyleInfo(
        name=_text(operation.get("style", "TableStyleMedium2"), "table style", 100),
        showFirstColumn=False, showLastColumn=False, showRowStripes=True, showColumnStripes=False
    )
    sheet.add_table(table)


def _reference(sheet, bounds):
    left, top, right, bottom = bounds
    return Reference(sheet, min_col=left, min_row=top, max_col=right, max_row=bottom)


def _add_chart(sheet, operation):
    chart_types = {
        "column": BarChart, "bar": BarChart, "line": LineChart, "area": AreaChart,
        "pie": PieChart, "doughnut": DoughnutChart, "scatter": ScatterChart,
    }
    kind = operation.get("kind", "column")
    if kind not in chart_types:
        raise ValueError("Use a column, bar, line, area, pie, doughnut, or scatter chart.")
    chart = chart_types[kind]()
    if kind == "bar":
        chart.type = "bar"
    if "title" in operation:
        chart.title = _text(operation["title"], "chart title", 512)
    if "legend" in operation and operation["legend"] is False:
        chart.legend = None
    for axis in ("x", "y"):
        if operation.get(f"{axis}_title") and hasattr(chart, f"{axis}_axis"):
            getattr(chart, f"{axis}_axis").title = _text(operation[f"{axis}_title"], "axis title", 512)
    bounds = _bounds(operation.get("range"))
    left, top, right, bottom = bounds
    titles = operation.get("header") is True
    categories = _bounds(operation["categories"]) if "categories" in operation else None
    if kind == "scatter":
        if categories is None or categories[0] != categories[2] or categories[3] - categories[1] != bottom - top:
            raise ValueError("A scatter chart requires a one-column categories range matching the data height.")
        x_values = _reference(sheet, (categories[0], categories[1] + int(titles), categories[2], categories[3]))
        if bottom <= top and titles:
            raise ValueError("A chart with headers requires at least one data row.")
        for column in range(left, right + 1):
            y_values = _reference(sheet, (column, top, column, bottom))
            chart.series.append(Series(y_values, x_values, title_from_data=titles))
    else:
        chart.add_data(_reference(sheet, bounds), titles_from_data=titles)
        if categories:
            chart.set_categories(_reference(sheet, categories))
    row, column = _single(operation.get("target"))
    sheet.add_chart(chart, f"{get_column_letter(column)}{row}")


def _add_validation(sheet, operation):
    validation_type = operation.get("kind")
    if validation_type not in {"list", "whole", "decimal", "date", "time", "textLength", "custom"}:
        raise ValueError("Unsupported data validation kind.")
    formula1 = operation.get("formula1")
    if "choices" in operation:
        choices = operation["choices"]
        if validation_type != "list" or not isinstance(choices, list) or not choices or any(
            not isinstance(value, str) or any(char in value for char in ',"\r\n') for value in choices
        ):
            raise ValueError("Use plain list choices without commas or use formula1 to reference a range.")
        formula1 = '"' + ",".join(choices) + '"'
        if len(formula1) > 255:
            raise ValueError("Inline dropdown lists are limited to 255 characters. Use a cell range instead.")
    if formula1 is None:
        raise ValueError("Supply formula1 or list choices for validation.")
    validator = DataValidation(
        type=validation_type, operator=operation.get("operator"),
        formula1=_local_formula(str(formula1)), formula2=_local_formula(str(operation["formula2"])) if "formula2" in operation else None,
        allowBlank=operation.get("allow_blank") is True, showErrorMessage=True
    )
    validator.add(_range_name(_bounds(operation.get("range"), None)))
    sheet.add_data_validation(validator)


def _add_conditional_format(sheet, operation):
    target = _range_name(_bounds(operation.get("range"), None))
    kind = operation.get("kind")
    if kind == "color_scale":
        rule = ColorScaleRule(
            start_type="min", start_color=_color(operation.get("low_color", "F8696B")),
            end_type="max", end_color=_color(operation.get("high_color", "63BE7B"))
        )
    else:
        formula = _local_formula(operation.get("formula"))
        fill = PatternFill("solid", fgColor=_color(operation.get("color", "FFEB9C")))
        if kind == "formula":
            rule = FormulaRule(formula=[formula.lstrip("=")], fill=fill)
        elif kind == "cell":
            formulas = [formula] + ([_local_formula(operation["formula2"])] if "formula2" in operation else [])
            rule = CellIsRule(operator=operation.get("operator", "equal"), formula=formulas, fill=fill)
        else:
            raise ValueError("Conditional formatting kind must be formula, cell, or color_scale.")
    sheet.conditional_formatting.add(target, rule)


def _resize_image(image, operation):
    for attribute in ("width", "height"):
        option = operation.get(f"{attribute}_px")
        if option is not None:
            setattr(image, attribute, _int(option, attribute, 1, 10000))


def _set_name(book, operation):
    name = _text(operation.get("name"), "range name", 255)
    if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_.]*", name) or A1.fullmatch(name):
        raise ValueError("Use an identifier that is not a cell reference.")
    defines = _sheet(book, operation["scope_sheet"]).defined_names if "scope_sheet" in operation else book.defined_names
    if operation["action"] == "delete_name":
        if name not in defines:
            raise ValueError("That defined name does not exist in the selected scope.")
        del defines[name]
    else:
        sheet = _sheet(book, operation.get("sheet"))
        left, top, right, bottom = _bounds(operation.get("range"), None)
        address = f"${get_column_letter(left)}${top}:${get_column_letter(right)}${bottom}"
        defines.add(DefinedName(name, attr_text=f"{quote_sheetname(sheet.title)}!{address}"))


def _sheet_operation(book, operation):
    action = operation["action"]
    if action == "add_sheet":
        position = _int(operation.get("position", len(book.sheetnames) + 1), "position", 1, len(book.sheetnames) + 1)
        book.create_sheet(_sheet_name(book, operation.get("sheet")), position - 1)
        return
    sheet = _sheet(book, operation.get("sheet"))
    if action == "rename_sheet":
        title = _sheet_name(book, operation.get("name"), sheet.title)
        if title != sheet.title:
            _change_sheet_reference(book, sheet.title, title)
            if title.casefold() == sheet.title.casefold():
                # openpyxl otherwise treats a case-only change as a duplicate.
                sheet.title = _sheet_name(book, "AritsiaRename_" + uuid4().hex[:12])
            sheet.title = title
    elif action == "delete_sheet":
        if sheet.sheet_state == "visible" and sum(s.sheet_state == "visible" for s in book.worksheets) <= 1:
            raise ValueError("Keep at least one visible worksheet.")
        _change_sheet_reference(book, sheet.title, None)
        book.remove(sheet)
    elif action == "move_sheet":
        position = _int(operation.get("position"), "position", 1, len(book.sheetnames))
        book.move_sheet(sheet, offset=position - 1 - book.index(sheet))
    elif action == "duplicate_sheet":
        if sheet.tables or sheet._charts or sheet._images or sheet._pivots:
            raise ValueError("Direct duplication of a sheet with tables, drawings, or pivot tables is unsupported. Use copy_range for cell data.")
        title = _sheet_name(book, operation.get("name"))
        duplicate = book.copy_worksheet(sheet)
        duplicate.title = title
        duplicate.data_validations = deepcopy(sheet.data_validations)
        duplicate.conditional_formatting = deepcopy(sheet.conditional_formatting)
        duplicate.auto_filter = deepcopy(sheet.auto_filter)
        duplicate.freeze_panes = sheet.freeze_panes
    elif action == "set_sheet_state":
        state = operation.get("state")
        if state not in {"visible", "hidden", "veryHidden"}:
            raise ValueError("Sheet state must be visible, hidden, or veryHidden.")
        if state != "visible" and sheet.sheet_state == "visible" and sum(s.sheet_state == "visible" for s in book.worksheets) <= 1:
            raise ValueError("Keep at least one visible worksheet.")
        sheet.sheet_state = state
    else:
        if sheet.sheet_state != "visible":
            raise ValueError("Activate a visible worksheet.")
        book.active = sheet


def _edit_cells(book, sheet, operation):
    action = operation["action"]
    if action in {"set_cell", "set_formula", "clear_cell", "set_cell_comment", "set_cell_link", "set_cell_date"}:
        cell = sheet.cell(*_single(operation.get("cell")))
        if action == "clear_cell":
            _cell_value(cell, None)
        elif action == "set_formula":
            _cell_value(cell, operation.get("formula"), formula=True)
        elif action == "set_cell_date":
            value = _text(operation.get("value"), "ISO date or timestamp", 32)
            parsed = datetime.fromisoformat(value) if "T" in value else date.fromisoformat(value)
            if isinstance(parsed, datetime) and parsed.tzinfo is not None:
                raise ValueError("Use a date or local timestamp without a timezone.")
            cell.value = parsed
        elif action == "set_cell_comment":
            text = operation.get("text")
            cell.comment = None if text is None else Comment(_text(text, "comment", 4000), _text(operation.get("author", "Aritsia"), "author", 255))
        elif action == "set_cell_link":
            url = operation.get("url")
            if url is None:
                cell._hyperlink = None
            else:
                url = _text(url, "link", 2000)
                parsed = urlsplit(url)
                if parsed.scheme not in {"https", "http"} or not parsed.hostname or parsed.username or parsed.password:
                    raise ValueError("Use an HTTP(S) link without embedded credentials.")
                cell.hyperlink = url
                if "text" in operation:
                    _cell_value(cell, operation["text"])
        else:
            _cell_value(cell, operation.get("value"))
    elif action in {"set_range", "set_range_formulas"}:
        _grid(sheet, _bounds(operation.get("range")), operation.get("values"), action == "set_range_formulas")
    elif action == "fill_formula":
        rows = list(_rows(sheet, _bounds(operation.get("range"))))
        formula = _local_formula(operation.get("formula"), require_equals=True)
        translator = Translator(formula, origin=rows[0][0].coordinate)
        for row in rows:
            for cell in row:
                _cell_value(cell, translator.translate_formula(cell.coordinate), formula=True)
    elif action in {"clear_range", "format_range"}:
        mode = operation.get("mode", "content")
        if mode not in {"content", "format", "all"}:
            raise ValueError("Clear mode must be content, format, or all.")
        for row in _rows(sheet, _bounds(operation.get("range"))):
            for cell in row:
                if isinstance(cell, MergedCell):
                    continue
                if action == "format_range":
                    _apply_style(cell, operation.get("style"))
                else:
                    if mode in {"content", "all"}:
                        _cell_value(cell, None)
                        cell.comment = None
                        cell._hyperlink = None
                    if mode in {"format", "all"}:
                        cell._style = None
    elif action in {"copy_range", "move_range"}:
        _transfer(book, sheet, operation)
    elif action == "sort_range":
        _sort(sheet, operation)
    elif action == "replace_text":
        search = _text(operation.get("query"), "query")
        replacement = operation.get("text", "")
        if not isinstance(replacement, str):
            raise ValueError("Replacement must be text.")
        find = re.compile(re.escape(search), 0 if operation.get("case_sensitive") else re.IGNORECASE)
        for row in _rows(sheet, _bounds(operation.get("range"))):
            for cell in row:
                if cell.data_type == "s" and isinstance(cell.value, str):
                    _cell_value(cell, find.sub(lambda _: replacement, cell.value))
    else:
        target = _bounds(operation.get("range"))
        if action == "merge_cells":
            cells = list(_rows(sheet, target))
            if operation.get("overwrite") is not True and any(
                cell.value is not None and cell is not cells[0][0] for row in cells for cell in row
            ):
                raise ValueError("Merging would discard values. Explicitly set overwrite to proceed.")
            sheet.merge_cells(_range_name(target))
        else:
            sheet.unmerge_cells(_range_name(target))


def _edit_sheet_features(book, sheet, operation, image_sources):
    action = operation["action"]
    if action == "set_row":
        row = sheet.row_dimensions[_int(operation.get("row"), "row")]
        if "height" in operation:
            row.height = _int(operation["height"], "height", 1, 409)
        if "hidden" in operation:
            row.hidden = operation["hidden"] is True
    elif action == "set_column":
        column = sheet.column_dimensions[get_column_letter(_column_index(operation.get("column")))]
        if "width" in operation:
            column.width = _int(operation["width"], "width", 1, 255)
        if "hidden" in operation:
            column.hidden = operation["hidden"] is True
    elif action == "set_view":
        if "freeze_panes" in operation:
            sheet.freeze_panes = _range_name(_bounds(operation["freeze_panes"], 1)) if operation["freeze_panes"] else None
        if "show_grid_lines" in operation:
            sheet.sheet_view.showGridLines = operation["show_grid_lines"] is True
        if "zoom" in operation:
            sheet.sheet_view.zoomScale = _int(operation["zoom"], "zoom", 10, 400)
    elif action == "set_print":
        if "range" in operation:
            sheet.print_area = _range_name(_bounds(operation["range"], None)) if operation["range"] else None
        if "orientation" in operation:
            sheet.page_setup.orientation = operation["orientation"]
    elif action == "set_filter":
        bounds = _bounds(operation["range"], None) if operation.get("range") else None
        sheet.auto_filter.ref = _range_name(bounds) if bounds else None
        sheet.auto_filter.filterColumn = []
        criteria = operation.get("criteria", [])
        if criteria and not bounds:
            raise ValueError("Define a filter range before applying filter criteria.")
        for rule in criteria:
            index = _int(rule.get("column"), "relative filter column", 1, bounds[2] - bounds[0] + 1)
            sheet.auto_filter.add_filter_column(index - 1, [str(value) for value in rule["values"]])
    elif action == "add_table":
        _add_table(book, sheet, operation)
    elif action == "remove_table":
        del sheet.tables[_text(operation.get("name"), "table name")]
    elif action == "add_validation":
        _add_validation(sheet, operation)
    elif action in {"remove_validation", "remove_conditional_format"}:
        target = _range_name(_bounds(operation.get("range"), None))
        if action == "remove_validation":
            rules = sheet.data_validations.dataValidation
            sheet.data_validations.dataValidation = [rule for rule in rules if str(rule.sqref) != target]
            if len(rules) == len(sheet.data_validations.dataValidation):
                raise ValueError("No data validation rule has exactly that range.")
        else:
            del sheet.conditional_formatting[target]
    elif action == "add_conditional_format":
        _add_conditional_format(sheet, operation)
    elif action == "add_chart":
        _add_chart(sheet, operation)
    elif action == "remove_chart":
        sheet._charts.pop(_int(operation.get("index"), "chart index", 1, len(sheet._charts)) - 1)
    elif action == "add_image":
        key = _text(operation.get("image_attachment_id"), "image_attachment_id", 160)
        image_path = image_sources.get(key)
        if not image_path:
            raise ValueError("Select an image attachment from a user message.")
        image = Image(image_path)
        _resize_image(image, operation)
        sheet.add_image(image, _range_name(_bounds(operation.get("target"), 1)))
    elif action == "remove_image":
        sheet._images.pop(_int(operation.get("index"), "image index", 1, len(sheet._images)) - 1)
    else:
        raise ValueError(f"Unknown XLSX operation: {action}.")


def edit_excel(source: Path, dest: Path, operations, image_sources):
    book = load_workbook(source, keep_links=False, rich_text=True)
    sheet_actions = {"add_sheet", "rename_sheet", "delete_sheet", "move_sheet", "duplicate_sheet", "set_sheet_state", "activate_sheet"}
    cell_actions = {
        "set_cell", "set_formula", "clear_cell", "set_range", "set_range_formulas", "fill_formula", "clear_range",
        "format_range", "copy_range", "move_range", "sort_range", "merge_cells", "unmerge_cells",
        "replace_text", "set_cell_date", "set_cell_comment", "set_cell_link",
    }
    axis_actions = {"insert_rows", "delete_rows", "insert_columns", "delete_columns"}
    feature_actions = {
        "set_row", "set_column", "set_view", "set_print", "set_filter", "add_table", "remove_table",
        "add_validation", "remove_validation", "add_conditional_format", "remove_conditional_format",
        "add_chart", "remove_chart", "add_image", "remove_image",
    }
    try:
        for operation in operations:
            action = operation["action"]
            if action in sheet_actions:
                _sheet_operation(book, operation)
            elif action in {"define_name", "delete_name"}:
                _set_name(book, operation)
            else:
                if action not in cell_actions and action not in axis_actions and action not in feature_actions:
                    raise ValueError(f"Unknown XLSX operation: {action}.")
                sheet = _sheet(book, operation.get("sheet"))
                if action in cell_actions:
                    _edit_cells(book, sheet, operation)
                elif action in axis_actions:
                    _change_axis(book, sheet, operation)
                else:
                    _edit_sheet_features(book, sheet, operation, image_sources)
        book.calculation.fullCalcOnLoad = True
        book.save(dest)
    finally:
        book.close()
