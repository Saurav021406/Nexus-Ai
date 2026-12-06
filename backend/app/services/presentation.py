import base64
from io import BytesIO
from textwrap import wrap

from PIL import Image
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.util import Inches, Pt

PPTX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
INK = RGBColor.from_string("14283E")
NAVY = RGBColor.from_string("10243B")
PAPER = RGBColor.from_string("F5F8FA")
TEAL = RGBColor.from_string("117F78")


def _text(slide, text, x, y, width, height, size, color=INK, bold=False):
    frame = slide.shapes.add_textbox(Inches(x), Inches(y), Inches(width), Inches(height)).text_frame
    frame.word_wrap = True
    frame.margin_left = 0
    frame.margin_right = 0
    frame.text = text
    for paragraph in frame.paragraphs:
        paragraph.font.name = "Aptos"
        paragraph.font.size = Pt(size)
        paragraph.font.bold = bold
        paragraph.font.color.rgb = color


def _slide(presentation, color=PAPER):
    slide = presentation.slides.add_slide(presentation.slide_layouts[6])
    slide.background.fill.solid()
    slide.background.fill.fore_color.rgb = color
    return slide


def render_presentation(report: dict, *, outline: bool = False) -> bytes:
    presentation = Presentation()
    presentation.slide_width = Inches(13.333)
    presentation.slide_height = Inches(7.5)
    title = str(report.get("title") or "Nexus AI Analysis Report")
    presentation.core_properties.title = title
    presentation.core_properties.author = "Nexus AI"

    cover = _slide(presentation, NAVY)
    _text(cover, "Nexus AI", 0.9, 0.8, 11.5, 0.5, 20, RGBColor.from_string("69D4C0"), True)
    _text(cover, title, 0.9, 2.3, 11.5, 2.2, 43, PAPER, True)
    if report.get("subtitle"):
        _text(cover, str(report["subtitle"]), 0.9, 5, 11.5, 1.0, 19, PAPER)

    sections = [("Executive summary", report.get("executive_summary") or "", None)]
    for section in report.get("sections") or []:
        if outline:
            slide = _slide(presentation)
            _text(slide, section["heading"], 0.9, 0.65, 11.5, 1.45, 33, TEAL, True)
            for index, bullet in enumerate(section["bullets"]):
                _text(slide, f"• {bullet}", 0.9, 2.05 + 1.1 * index, 11.5, 1.05, 21)
            continue
        paragraphs = [
            section.get("body") or "",
            *[f"• {bullet}" for bullet in section.get("bullets") or []],
            section.get("recommendation") or "",
        ]
        sections.append((section.get("heading") or "Findings", "\n".join(filter(None, paragraphs)), section.get("image_base64")))
    if report.get("key_metrics"):
        sections.append(("Key metrics", "\n".join(f"• {metric}" for metric in report["key_metrics"]), None))
    sections.append(("Recommendation", report.get("recommendation") or "", None))

    for heading, body, image in sections:
        lines = [line for paragraph in str(body).splitlines() for line in wrap(paragraph, width=75)]
        for offset in range(0, len(lines), 8):
            slide = _slide(presentation)
            _text(slide, str(heading), 0.9, 0.65, 11.5, 1.45, 33, TEAL, True)
            _text(slide, "\n".join(lines[offset:offset + 8]), 0.9, 2.2, 11.5, 4.55, 21)
        if image:
            _chart_slide(presentation, heading, image)

    for chart in report.get("charts") or []:
        image_data = chart.get("image_base64")
        if not image_data:
            continue
        _chart_slide(presentation, chart.get("title") or "Dataset chart", image_data)
    output = BytesIO()
    presentation.save(output)
    return output.getvalue()


def _chart_slide(presentation, title, image_data):
    source = BytesIO(base64.b64decode(image_data))
    with Image.open(source) as image:
        width, height = image.size
    source.seek(0)
    scale = min(11.5 / width, 4.95 / height)
    slide = _slide(presentation)
    _text(slide, str(title), 0.9, 0.65, 11.5, 1.2, 33, TEAL, True)
    slide.shapes.add_picture(
        source, Inches((13.333 - width * scale) / 2), Inches(1.95),
        width=Inches(width * scale), height=Inches(height * scale),
    )
