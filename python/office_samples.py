"""Create Office documents for offline worker diagnostics."""

from __future__ import annotations

import io
import os
from typing import Dict

from PIL import Image

try:
    import docx  # type: ignore
except ImportError:
    docx = None  # type: ignore

try:
    import openpyxl  # type: ignore
except ImportError:
    openpyxl = None  # type: ignore

try:
    from pptx import Presentation
    from pptx.enum.shapes import MSO_SHAPE
    from pptx.util import Inches
except ImportError:
    Presentation = None


def create_sample_office_docs(output_dir: str) -> Dict[str, str]:
    """Utility for automated testing: create styled sample .docx, .xlsx, and .pptx files."""
    os.makedirs(output_dir, exist_ok=True)
    out: Dict[str, str] = {}

    if docx is not None:
        d_path = os.path.join(output_dir, "sample_design.docx")
        d = docx.Document()
        d.add_heading("Aritsia 角色美术设定需求", level=1)
        d.add_paragraph("主色调采用冰蓝与深炭黑，确保移动端和桌面端均可清晰预览。")
        tbl = d.add_table(rows=2, cols=2)
        tbl.cell(0, 0).text = "模块"
        tbl.cell(0, 1).text = "规格"
        tbl.cell(1, 0).text = "立绘"
        tbl.cell(1, 1).text = "2048x2048 PNG"
        d.save(d_path)
        out["docx"] = d_path

    if openpyxl is not None:
        from openpyxl.styles import Alignment, Font, PatternFill  # type: ignore

        x_path = os.path.join(output_dir, "sample_assets.xlsx")
        wb = openpyxl.Workbook()
        ws = wb.active
        ws.title = "Assets"
        ws.merge_cells("A1:D1")
        ws["A1"] = "Aritsia Art Production Sheet"
        ws["A1"].font = Font(bold=True, size=14, color="FFFFFF")
        ws["A1"].fill = PatternFill("solid", fgColor="2563EB")
        ws["A1"].alignment = Alignment(horizontal="center", vertical="center")
        ws.row_dimensions[1].height = 30
        ws.append(["ID", "Asset Name", "Resolution", "Status"])
        for c in range(1, 5):
            ws.cell(row=2, column=c).font = Font(bold=True)
            ws.cell(row=2, column=c).fill = PatternFill("solid", fgColor="DBEAFE")
        ws.append(["A01", "Hero_Idle", "1024x1024", "Done"])
        ws.append(["A02", "Boss_Aura", "1536x1024", "WIP"])
        ws.column_dimensions["B"].width = 24
        wb.save(x_path)
        wb.close()
        out["xlsx"] = x_path

    if Presentation is not None:
        from pptx.dml.color import RGBColor  # type: ignore

        p_path = os.path.join(output_dir, "sample_pitch.pptx")
        prs = Presentation()
        prs.slide_width = Inches(13.333)
        prs.slide_height = Inches(7.5)
        blank = prs.slide_layouts[6] if len(prs.slide_layouts) > 6 else prs.slide_layouts[0]
        s1 = prs.slides.add_slide(blank)
        s1.background.fill.solid()
        s1.background.fill.fore_color.rgb = RGBColor(15, 23, 42)

        card = s1.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Inches(0.8), Inches(1.2), Inches(6.2), Inches(4.8))
        card.fill.solid()
        card.fill.fore_color.rgb = RGBColor(37, 99, 235)
        card.text_frame.text = "Aritsia 美术管线方案\n保留完整幻灯片真实坐标与视觉布局"

        # Add an embedded PNG right beside the card to test exact image placement
        img_buf = io.BytesIO()
        Image.new("RGBA", (120, 120), (56, 189, 248, 255)).save(img_buf, "PNG")
        img_buf.seek(0)
        s1.shapes.add_picture(img_buf, Inches(7.8), Inches(1.4), Inches(4.2), Inches(4.2))
        s1.notes_slide.notes_text_frame.text = "内部评审演示页"
        prs.save(p_path)
        out["pptx"] = p_path

    return out
