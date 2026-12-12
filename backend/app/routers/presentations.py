from typing import Literal
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel, Field

from app.deps import require_editor
from app.routers.chat import LANGUAGES
from app.services.consensus import get_consensus_json
from app.services.presentation import PPTX_MEDIA_TYPE, render_presentation
from app.services.rate_limiter import rate_limit

router = APIRouter(prefix="/presentations", tags=["presentations"])


class PresentationRequest(BaseModel):
    topic: str = Field(min_length=1, max_length=120)
    notes: str = Field(min_length=1, max_length=8000)
    slide_count: int = Field(default=5, ge=3, le=10)
    language: Literal["en", "hi", "es"] = "en"


class SlideContent(BaseModel):
    heading: str = Field(min_length=1, max_length=100)
    bullets: list[str] = Field(min_length=1, max_length=4)


class PresentationContent(BaseModel):
    slides: list[SlideContent]


@router.post("/generate", dependencies=[Depends(rate_limit("generate_presentation", max_requests=5, window_seconds=60))])
def generate_presentation(payload: PresentationRequest, user=Depends(require_editor)):
    topic, notes = payload.topic.strip(), payload.notes.strip()
    if not topic or not notes:
        raise HTTPException(422, "Enter a topic and source notes.")
    count = payload.slide_count - 1
    prompt = f"""Write the {count} content slides of a PowerPoint on the supplied topic,
in {LANGUAGES[payload.language]}. The cover is generated separately.
Use only facts from the notes. Do not invent facts or figures. Give each slide
a short, specific title and up to four short points, each at most 120 characters.
Return only JSON of this shape:
{{"slides": [{{"heading": "Slide title", "bullets": ["A key point"]}}]}}

Topic: {topic}
Source notes:
{notes}"""
    try:
        content = PresentationContent.model_validate(
            get_consensus_json(prompt, temperature=0.3, max_tokens=3500, tier="fast")
        )
        if len(content.slides) != count or any(
            not bullet.strip() or len(bullet) > 120 for slide in content.slides for bullet in slide.bullets
        ):
            raise ValueError("The model returned an incomplete or oversized outline.")
    except (ValueError, RuntimeError) as error:
        raise HTTPException(502, "Could not generate a complete deck. Please try again.") from error

    filename = quote(f"{topic}.pptx", safe="")
    deck = render_presentation(
        {"title": topic, "sections": [slide.model_dump() for slide in content.slides]}, outline=True
    )
    return Response(
        deck, media_type=PPTX_MEDIA_TYPE,
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{filename}"},
    )
