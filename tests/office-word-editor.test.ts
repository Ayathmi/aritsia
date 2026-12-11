import { spawnSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { describe, it } from 'vitest'

const root = path.resolve(__dirname, '..')
const python = process.platform === 'win32'
  ? path.join(root, 'python-runtime', 'python.exe')
  : path.join(root, 'python-runtime', 'bin', 'python3')

function runWordTest(script: string): void {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aritsia-word-controls-'))
  try {
    const result = spawnSync(python, [
      '-c',
      `import sys
from pathlib import Path
from docx import Document
from PIL import Image
sys.path.insert(0, str(Path.cwd()))
from office_edit_word import edit_word, read_word

root = Path(sys.argv[1])
original = root / "original.docx"
output = root / "result.docx"
${script}`,
      tmp
    ], {
      cwd: path.join(root, 'python'),
      env: { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' },
      encoding: 'utf8',
      timeout: 20_000
    })
    if (result.error) throw result.error
    if (result.status !== 0) throw new Error(result.stderr || `Python exited with status ${result.status}`)
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

describe('Offline structured Word editor', () => {
  it('preserves ordered Word blocks and formatting while editing paragraphs, styles, links, images, fields, and sections', () => {
    runWordTest(String.raw`
doc = Document()
from docx.shared import Pt
photo = root / "reference.png"
Image.new("RGB", (32, 16), "indigo").save(photo)
paragraph = doc.add_paragraph()
paragraph.add_run("Ice").bold = True
paragraph.add_run(" dragon").italic = True
paragraph.add_run(" on paper")
doc.add_paragraph()
doc.add_paragraph("End")
shared_header = doc.sections[0].header.paragraphs[0]
shared_header.text = "Shared heading"
shared_header.add_run().add_picture(str(photo), width=Pt(60))
doc.save(original)
before = original.read_bytes()

edit_word(original, output, [
    {"action": "set_document_properties", "properties": {"title": "Game art guide", "revision": 2}},
    {"action": "upsert_style", "style": "Aritsia Callout", "base_style": "Normal", "format": {
        "font": {"font": "Arial", "east_asia_font": "Noto Sans CJK SC", "bold": True, "color": "#403080"},
        "paragraph": {"alignment": "left", "space_after_pt": 12},
    }},
    {"action": "replace_text", "query": "ice dragon", "text": "Sky wyvern", "case_sensitive": False},
    {"action": "format_paragraph", "paragraph": 1, "format": {"style": "Aritsia Callout", "keep_with_next": True}},
    {"action": "set_paragraph", "paragraph": 2, "text": "Legacy indexes skip blank paragraphs."},
    {"action": "insert_paragraph", "paragraph": 3, "text": "Reference"},
    {"action": "append_run", "paragraph": 3, "text": " image", "format": {"color": "008864", "underline": True}},
    {"action": "insert_hyperlink", "paragraph": 3, "text": " Art guide", "url": "https://example.com/guide"},
    {"action": "insert_image", "paragraph": 3, "image_attachment_id": "image-1",
     "format": {"width_pt": 100, "alt_text": "Color reference"}},
    {"action": "format_image", "paragraph": 3, "image": 1, "format": {"width_pt": 160}},
    {"action": "replace_image", "paragraph": 3, "image": 1, "image_attachment_id": "image-1",
     "format": {"height_pt": 60}},
    {"action": "insert_break", "paragraph": 3, "break_type": "line"},
    {"action": "add_section", "format": {"orientation": "landscape", "column_count": 2, "different_first_page": True}},
    {"action": "set_document_settings", "format": {"odd_even_headers": True}},
    {"action": "append_run", "scope": {"part": "header", "section": 2}, "paragraph": 1, "text": " revised"},
    {"action": "set_paragraph", "scope": {"part": "first_page_header", "section": 2},
     "paragraph": 1, "text": "Artwork summary"},
    {"action": "insert_field", "scope": {"part": "first_page_header", "section": 2},
     "paragraph": 1, "field": "page"},
], {"image-1": photo})

assert original.read_bytes() == before
assert read_word(output, {"kind": "overview"}, 15)["properties"]["title"] == "Game art guide"
paragraphs = read_word(output, {"kind": "paragraphs", "include_runs": True}, 10)["items"]
assert paragraphs[0]["text"] == "Sky wyvern on paper", paragraphs[0]
assert paragraphs[0]["runs"][0]["format"]["bold"]
assert paragraphs[0]["style"] == "Aritsia Callout"
assert paragraphs[1]["text"] == ""
assert paragraphs[2]["hyperlinks"][0]["text"] == " Art guide"
assert paragraphs[3]["text"] == "Legacy indexes skip blank paragraphs."
image = read_word(output, {"kind": "images"}, 10)["items"][0]
assert image["paragraph"] == 3 and image["altText"] == "Color reference"
assert image["widthPt"] == 120 and image["heightPt"] == 60, image
section = read_word(output, {"kind": "sections", "offset": 1}, 1)["items"][0]
assert section["orientation"] == "landscape" and section["columnCount"] == "2"
assert section["linkedToPrevious"]["first_page_header"] is False
styles = read_word(output, {"kind": "styles", "query": "Aritsia Callout"}, 3)["items"]
assert styles[0]["format"]["eastAsiaFont"] == "Noto Sans CJK SC"
header = Document(output).sections[1].first_page_header.paragraphs[0]
assert header.text.startswith("Artwork summary")
assert header._p.xpath("./w:fldSimple")
updated = Document(output)
assert updated.sections[0].header.paragraphs[0].text == "Shared heading"
assert updated.sections[1].header.paragraphs[0].text == "Shared heading revised"
inherited_image = read_word(output, {"kind": "images", "scope": {"part": "header", "section": 2}}, 1)["items"][0]
assert inherited_image["widthPt"] == 60 and inherited_image["heightPt"] == 30
for index in (0, 1):
    part = updated.sections[index].header.part
    relationship = part.element.xpath(".//a:blip")[0].get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed")
    assert part.related_parts[relationship].blob == photo.read_bytes()
`)
  })

  it('inserts, restructures, styles, merges, searches, and reads Word tables and nested cell paragraphs', () => {
    runWordTest(String.raw`
doc = Document()
doc.add_paragraph("Opening")
doc.add_paragraph("Closing")
doc.save(original)
edit_word(original, output, [
    {"action": "insert_table", "block": 2, "rows": 3, "columns": 2, "values": [
        ["Title", "State"], ["Palette", "Ready"], ["Reference", "Draft"],
    ], "format": {"style": "Table Grid", "autofit": False, "column_widths_pt": [120, 160]}},
    {"action": "insert_table_rows", "table": 1, "row": 3, "values": [["Layout", "Ready"]]},
    {"action": "insert_table_columns", "table": 1, "column": 2, "count": 2, "width_pt": 100},
    {"action": "set_table_cell", "table": 1, "row": 2, "column": 3, "text": "New adjacent column"},
    {"action": "delete_table_columns", "table": 1, "column": 3},
    {"action": "set_table_cell", "table": 1, "row": 2, "column": 2, "text": "Owner"},
    {"action": "format_table_cell", "table": 1, "row": 2, "column": 2, "format": {
        "background": "F0EBFA", "vertical_alignment": "center", "margins_pt": {"left": 8},
        "borders": {"bottom": {"color": "9E85CA", "size_pt": 0.5}},
    }},
    {"action": "format_table_row", "table": 1, "row": 1, "format": {"repeat_as_header": True, "cant_split": True}},
    {"action": "delete_table_rows", "table": 1, "row": 4},
    {"action": "merge_table_cells", "table": 1, "row": 3, "column": 1, "to_row": 3, "to_column": 2},
    {"action": "append_paragraph", "scope": {"cells": [{"table": 1, "row": 2, "column": 2}]},
     "text": "Aritsia owner"},
    {"action": "move_block", "block": 3, "to_block": 1},
], {})
body = read_word(output, {"kind": "blocks"}, 3)["items"]
assert [item["type"] for item in body] == ["paragraph", "paragraph", "table"]
assert body[0]["text"] == "Closing"
table = read_word(output, {"kind": "table", "table": 1}, 10)
assert table["rows"] == 3 and table["columns"] == 3
assert table["items"][1]["cells"][2]["text"] == "Ready"
cell = read_word(output, {"kind": "table", "table": 1, "row": 2, "column": 2}, 10)["cell"]
assert cell["paragraphs"][1]["text"] == "Aritsia owner"
assert cell["verticalAlignment"] == "center"
matches = read_word(output, {"kind": "search", "query": "aritsia owner", "case_sensitive": False}, 10)["items"]
assert matches[0]["scope"]["cells"] == [{"table": 1, "row": 2, "column": 2}]
assert matches[0]["paragraph"] == 2
layout = read_word(output, {"kind": "table", "table": 1, "row": 3, "column": 1}, 10)["cell"]
assert layout["gridSpan"] == 2 and layout["text"] == "Layout"
`)
  })

  it('rejects non-attachment paths and unsafe hyperlinks without writing a partial Word document', () => {
    runWordTest(String.raw`
doc = Document()
doc.add_paragraph("Original")
doc.save(original)
for action in [
    {"action": "insert_image", "image_attachment_id": str(original)},
    {"action": "insert_hyperlink", "url": "file:///private/notes.docx", "text": "local file"},
    {"action": "append_run", "paragraph": 7, "text": "invalid index"},
]:
    try:
        edit_word(original, output, [{"action": "append_paragraph", "text": "Temporary"}, action], {})
    except ValueError as error:
        assert "Word operation 2:" in str(error), str(error)
    else:
        raise AssertionError("Expected an operation validation failure")
    assert not output.exists()
    assert Document(original).paragraphs[0].text == "Original"
`)
  })
})
