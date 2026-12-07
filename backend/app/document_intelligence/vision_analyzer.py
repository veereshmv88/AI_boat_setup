"""Vision-capable NVIDIA model router for diagrams, flowcharts, charts, and screenshots."""

from __future__ import annotations

import base64
from pathlib import Path
from typing import Optional

from sqlalchemy.orm import Session

from app.core.config import VERIFIED_NVIDIA_MODELS, get_settings
from app.services.ai_gateway import ProviderRequestError, ai_gateway


def resolve_vision_model(requested_model: Optional[str] = None) -> Optional[str]:
    """Select a verified vision-capable NVIDIA model; never return a text-only model."""
    settings = get_settings()
    vision_ids = {
        m["id"] for m in VERIFIED_NVIDIA_MODELS if m.get("supports_vision")
    }
    if requested_model and requested_model in vision_ids:
        return requested_model
    if settings.nvidia_vision_model in vision_ids:
        return settings.nvidia_vision_model
    if settings.nvidia_model in vision_ids:
        return settings.nvidia_model
    # Fallback to first verified vision model
    for m in VERIFIED_NVIDIA_MODELS:
        if m.get("supports_vision"):
            return m["id"]
    return None


def _to_data_url(image_path: Path, mime_type: str) -> str:
    b64 = base64.b64encode(image_path.read_bytes()).decode("ascii")
    return f"data:{mime_type};base64,{b64}"


async def analyze_visual_asset(
    db: Session,
    user_id: int,
    project_id: int,
    image_path: Path,
    mime_type: str,
    ocr_text: str = "",
    context_label: str = "uploaded image",
    is_blurry: bool = False,
) -> tuple[str, Optional[str]]:
    """Run vision understanding combining OCR words and visual analysis. Returns (description, error)."""
    settings = get_settings()
    if is_blurry and not ocr_text.strip():
        return (
            "Visual analysis note: Image appears blurry or low-contrast; reliable text or structural extraction is limited.",
            None,
        )

    if not settings.nvidia_api_key:
        return "", "NVIDIA API key not configured; visual analysis skipped."

    vision_model = resolve_vision_model()
    if not vision_model:
        return "", "No vision-capable NVIDIA model is configured."

    prompt = (
        f"Analyze this {context_label}. Describe what it shows clearly and factually:\n"
        "- If it is a technical diagram or flowchart, explain the components, connections, and flow.\n"
        "- If it is a chart or graph, identify axes, series, trends, and key values.\n"
        "- If it is a screenshot or form, summarize the layout, UI elements, and key data.\n"
        "- If any part is blurry or unreadable, state that explicitly instead of guessing.\n"
    )
    if ocr_text.strip():
        prompt += f"\nVisible OCR text extracted from this image:\n{ocr_text[:2500]}"

    data_url = _to_data_url(image_path, mime_type)
    messages = [
        {
            "role": "system",
            "content": "You are Pikachu Vision Analyst. Describe visual content accurately without inventing unreadable details.",
        },
        {
            "role": "user",
            "content": [
                {"type": "text", "text": prompt},
                {"type": "image_url", "image_url": {"url": data_url}},
            ],
        },
    ]

    try:
        res = await ai_gateway.complete_chat(
            messages=messages,
            provider="nvidia",
            model=vision_model,
            temperature=0.2,
            max_tokens=900,
        )
        ai_gateway.record_usage(
            db=db,
            user_id=user_id,
            project_id=project_id,
            conversation_id=None,
            provider=res.provider,
            model=res.model,
            prompt_tokens=res.prompt_tokens,
            completion_tokens=res.completion_tokens,
            latency_ms=res.latency_ms,
            status="success",
            agent_mode="document_vision",
            reasoning_tokens=res.reasoning_tokens,
            usage_available=res.usage_available,
            retry_count=res.retry_count,
            http_status=res.http_status,
            total_tokens=res.total_tokens,
        )
        return res.content.strip(), None
    except Exception as exc:
        ai_gateway.record_usage(
            db=db,
            user_id=user_id,
            project_id=project_id,
            conversation_id=None,
            provider="nvidia",
            model=vision_model,
            prompt_tokens=0,
            completion_tokens=0,
            latency_ms=0,
            status="error",
            error_message=str(exc),
            agent_mode="document_vision",
            usage_available=False,
            retry_count=getattr(exc, "retry_count", 0) if isinstance(exc, ProviderRequestError) else 0,
            http_status=getattr(exc, "http_status", None) if isinstance(exc, ProviderRequestError) else None,
            is_rate_limit=getattr(exc, "is_rate_limit", False) if isinstance(exc, ProviderRequestError) else False,
        )
        return "", f"Vision analysis unavailable: {exc}"
