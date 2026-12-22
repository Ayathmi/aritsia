import json
import sys
import tempfile
import unittest
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

from PIL import Image
from openpyxl import load_workbook
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE
from pptx.util import Pt

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))

from aritsia_worker import handle_request_json
from office_edit_powerpoint import edit_powerpoint, read_powerpoint


class PowerPointEditTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.source = self.root / "source.pptx"
        self.output = self.root / "result.pptx"

    def test_in_process_preview_reads_bounded_tables_and_paints_grouped_shapes(self):
        deck = Presentation()
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        group = slide.shapes.add_group_shape()
        shape = group.shapes.add_shape(MSO_SHAPE.RECTANGLE, Pt(10), Pt(10), Pt(60), Pt(60))
        shape.fill.solid()
        shape.fill.fore_color.rgb = RGBColor(9, 105, 63)
        table = slide.shapes.add_table(31, 15, Pt(20), Pt(100), Pt(680), Pt(400)).table
        table.cell(0, 0).text = "Asset"
        table.cell(29, 13).text = "Visible"
        table.cell(30, 14).text = "Outside"
        deck.save(self.source)
        original = self.source.read_bytes()

        request = {"id": "slide", "method": "inspect_office_doc",
                   "params": {"file_path": str(self.source), "thumb_dir": str(self.root)}}
        response = json.loads(handle_request_json(json.dumps(request)))
        self.assertTrue(response["ok"], response.get("error"))
        info = response["result"]
        rows = info["powerpoint"]["slides"][0]["tables"][0]
        self.assertEqual((len(rows), len(rows[0])), (30, 14))
        self.assertEqual(rows[-1][-1], "Visible")
        self.assertIn("Asset", info["summaryText"])
        self.assertNotIn("Outside", info["summaryText"])
        with Image.open(info["previewPath"]) as preview:
            self.assertEqual(preview.width, 1080)
            self.assertEqual(preview.getpixel((60, 60)), (9, 105, 63))
        self.assertEqual(self.source.read_bytes(), original)

    def test_edit_text_runs_shapes_images_tables_and_notes(self):
        deck = Presentation()
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        textbox = slide.shapes.add_textbox(Pt(24), Pt(30), Pt(210), Pt(42))
        paragraph = textbox.text_frame.paragraphs[0]
        paragraph.add_run().text = "Original "
        untouched = paragraph.add_run()
        untouched.text = "emphasis"
        untouched.font.bold = True
        group = slide.shapes.add_group_shape()
        nested = group.shapes.add_shape(MSO_SHAPE.RECTANGLE, Pt(15), Pt(90), Pt(70), Pt(50))
        nested.text = "Nested"
        deck.save(self.source)
        original = self.source.read_bytes()

        self.assertEqual(read_powerpoint(self.source, {"slide": 1, "offset": 1}, 1)["next_offset"], 2)
        structure = read_powerpoint(self.source, {"slide_id": slide.slide_id}, 10)
        self.assertEqual(structure["notes"], "")
        self.assertEqual(structure["shapes"][2]["shape_path"], [2, 1])
        self.assertEqual(structure["shapes"][2]["shape_id"], nested.shape_id)

        image = self.root / "attached.png"
        Image.new("RGBA", (120, 60), (15, 35, 230, 120)).save(image)
        box = {"left_pt": 5, "top_pt": 45, "width_pt": 160, "height_pt": 60}
        edit_powerpoint(self.source, self.output, [
            {"action": "set_run_text", "slide": 1, "shape": 1, "paragraph": 1, "run": 1, "text": "Edited "},
            {"action": "set_text_style", "slide": 1, "shape": 1, "paragraph": 1, "run": 1,
             "style": {"font_size_pt": 20, "color": "#CC2244", "alignment": "center"}},
            {"action": "set_shape_text", "slide_id": slide.slide_id, "shape_id": nested.shape_id, "text": "Edited nested"},
            {"action": "add_shape", "slide": 1, "kind": "rounded_rectangle", **box, "text": "Badge", "name": "Banner",
             "style": {"fill_color": "#122334", "line_color": "none", "color": "#FFFFFF"}},
            {"action": "set_shape_geometry", "slide": 1, "shape": 3, "left_pt": 50, "rotation": 25},
            {"action": "add_image", "slide": 1, "image_attachment_id": "a", "left_pt": 25, "top_pt": 35, "width_pt": 90},
            {"action": "add_table", "slide": 1, "rows": 2, "columns": 2, **box, "values": [["A", "B"], ["C", "D"]]},
            {"action": "merge_table_cells", "slide": 1, "shape": 5, "row": 1, "column": 1, "end_row": 1, "end_column": 2},
            {"action": "set_table_cell", "slide": 1, "shape": 5, "row": 1, "column": 1, "text": "Header",
             "style": {"fill_color": "#112233", "bold": True}},
            {"action": "set_slide_background", "slide": 1, "fill_color": "#FFF0C0"},
            {"action": "set_notes", "slide": 1, "text": "Speaker note"}
        ], {"a": image})
        self.assertEqual(self.source.read_bytes(), original)

        edited = Presentation(self.output).slides[0]
        runs = edited.shapes[0].text_frame.paragraphs[0].runs
        self.assertEqual([run.text for run in runs], ["Edited ", "emphasis"])
        self.assertTrue(runs[1].font.bold)
        self.assertEqual(runs[0].font.size, Pt(20))
        self.assertEqual(str(runs[0].font.color.rgb), "CC2244")
        self.assertEqual(edited.shapes[2].name, "Banner")
        self.assertEqual(edited.shapes[2].left, Pt(50))
        self.assertEqual(edited.shapes[2].rotation, 25)
        self.assertEqual(edited.shapes[3].height, Pt(45))
        self.assertEqual(str(edited.background.fill.fore_color.rgb), "FFF0C0")
        self.assertEqual(edited.notes_slide.notes_text_frame.text, "Speaker note")

        shape = read_powerpoint(self.output, {"slide": 1, "shape": 5, "row": 1, "column": 1, "paragraph": 1}, 10)["shape"]
        self.assertEqual(shape["runs"][0]["text"], "Header")
        self.assertTrue(shape["runs"][0]["style"]["bold"])
        shape = read_powerpoint(self.output, {"slide": 1, "shape": 5}, 2)["shape"]
        self.assertEqual(shape["cells"][0]["column_span"], 2)
        self.assertTrue(shape["cells"][1]["spanned"])
        self.assertEqual(shape["next_offset"], 2)

    def test_slide_structure_keeps_identifiers_and_unique_package_members(self):
        deck = Presentation()
        for name in ("First", "Second", "Third"):
            slide = deck.slides.add_slide(deck.slide_layouts[1])
            slide.shapes.title.text = name
        first_id, second_id, third_id = [slide.slide_id for slide in deck.slides]
        deck.save(self.source)

        edit_powerpoint(self.source, self.output, [
            {"action": "move_slide", "slide_id": first_id, "position": 3},
            {"action": "delete_slide", "slide_id": second_id},
            {"action": "insert_slide", "position": 2, "layout": 7, "title": "Inserted", "text": "Custom body"},
            {"action": "append_slide", "title": "Appended", "text": "Normal body"},
            {"action": "set_slide_title", "slide_id": first_id, "title": "First renamed"}
        ], {})

        outline = read_powerpoint(self.output, {}, 10)["slides"]
        self.assertEqual([slide["title"] for slide in outline], ["Third", "Inserted", "First renamed", "Appended"])
        self.assertEqual(outline[0]["slide_id"], third_id)
        self.assertEqual(outline[2]["slide_id"], first_id)
        self.assertNotIn(second_id, [slide["slide_id"] for slide in outline])
        with ZipFile(self.output) as archive:
            self.assertEqual(len(archive.namelist()), len(set(archive.namelist())))

    def test_unknown_image_attachment_and_removal_of_referenced_slide_are_rejected(self):
        deck = Presentation()
        first = deck.slides.add_slide(deck.slide_layouts[6])
        second = deck.slides.add_slide(deck.slide_layouts[6])
        shape = first.shapes.add_shape(MSO_SHAPE.RECTANGLE, Pt(2), Pt(2), Pt(40), Pt(30))
        shape.click_action.target_slide = second
        deck.save(self.source)
        original = self.source.read_bytes()

        with self.assertRaisesRegex(ValueError, "image attached by the user"):
            edit_powerpoint(self.source, self.output, [
                {"action": "add_image", "slide": 1, "image_attachment_id": "unknown", "image_path": str(self.source),
                 "left_pt": 45, "top_pt": 5}
            ], {})
        with self.assertRaisesRegex(ValueError, "links to this slide"):
            edit_powerpoint(self.source, self.output, [{"action": "delete_slide", "slide_id": second.slide_id}], {})
        self.assertFalse(self.output.exists())
        self.assertEqual(self.source.read_bytes(), original)

    def test_chart_creation_replacement_and_z_order(self):
        deck = Presentation()
        slide = deck.slides.add_slide(deck.slide_layouts[6])
        banner = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Pt(4), Pt(4), Pt(90), Pt(20))
        banner.name = "Banner"
        overlay = slide.shapes.add_textbox(Pt(50), Pt(50), Pt(80), Pt(30))
        overlay.name = "Overlay"
        group = slide.shapes.add_group_shape()
        back = group.shapes.add_shape(MSO_SHAPE.RECTANGLE, Pt(0), Pt(0), Pt(10), Pt(10))
        back.name = "Nested Back"
        group.shapes.add_shape(MSO_SHAPE.OVAL, Pt(6), Pt(6), Pt(10), Pt(10)).name = "Nested Front"
        deck.save(self.source)

        edit_powerpoint(self.source, self.output, [
            {"action": "add_chart", "slide": 1, "chart_type": "column", "name": "Progress", "title": "Results",
             "legend": True, "left_pt": 25, "top_pt": 30, "width_pt": 320, "height_pt": 160,
             "categories": ["Q1", "Q2"], "series": [{"name": "Widgets", "values": [10, 13]}]},
            {"action": "set_shape_z_order", "slide": 1, "shape_id": banner.shape_id, "position": 4},
            {"action": "set_shape_z_order", "slide": 1, "shape_id": overlay.shape_id, "position": 2},
            {"action": "set_shape_z_order", "slide": 1, "shape_id": back.shape_id, "position": 2},
            {"action": "replace_chart_data", "slide": 1, "shape": 3,
             "categories": ["=Quarter", "Q2", "Q3"],
             "series": [{"name": "=New widgets", "values": [9, None, 19]},
                        {"name": "Other", "values": [3, 4, 5]}]}
        ], {})

        edited = Presentation(self.output)
        slide = edited.slides[0]
        self.assertEqual([shape.name for shape in slide.shapes], ["Group 3", "Overlay", "Progress", "Banner"])
        self.assertEqual([shape.name for shape in slide.shapes[0].shapes], ["Nested Front", "Nested Back"])
        chart = slide.shapes[2].chart
        self.assertEqual(chart.chart_title.text_frame.text, "Results")
        self.assertTrue(chart.has_legend)
        chart_read = read_powerpoint(self.output, {"slide": 1, "shape": 3, "offset": 1}, 2)["shape"]["chart"]
        self.assertEqual(chart_read["categories"], ["Q2", "Q3"])
        self.assertEqual(chart_read["series"][0]["values"], [None, 19])
        self.assertEqual(chart_read["series"][1]["values"], [4, 5])

        embedded = load_workbook(BytesIO(chart.part.chart_workbook.xlsx_part.blob))
        try:
            self.assertEqual(embedded.active["A2"].value, "=Quarter")
            self.assertEqual(embedded.active["A2"].data_type, "s")
            self.assertEqual(embedded.active["B1"].value, "=New widgets")
            self.assertEqual(embedded.active["B1"].data_type, "s")
        finally:
            embedded.close()


if __name__ == "__main__":
    unittest.main()
