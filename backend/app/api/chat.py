"""Chat, streaming SSE, and conversation persistence endpoints."""

from __future__ import annotations

import json
import re
import time
from typing import Any, Dict, List, Optional

import httpx

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.agents.registry import (
    build_project_context_prompt,
    extract_and_queue_autonomous_plan,
    get_agent_definition,
)
from app.api.deps import get_owned_project
from app.core.config import VERIFIED_NVIDIA_MODELS, get_settings
from app.core.security import get_current_user
from app.database.session import get_db
from app.document_intelligence.vision_analyzer import resolve_vision_model
from app.models.entities import Conversation, Document, Message, Project, User
from app.schemas.schemas import (
    ChatRequest,
    ConversationDetailResponse,
    ConversationResponse,
    MessageResponse,
)
from app.services.ai_gateway import ProviderRequestError, ai_gateway, trim_history_to_budget
from app.services.documents import encode_image_document_data_url

router = APIRouter(tags=["chat"])


def _to_message_response(m: Message) -> MessageResponse:
    return MessageResponse(
        id=m.id,
        conversation_id=m.conversation_id,
        role=m.role,
        content=m.content,
        reasoning_content=m.reasoning_content,
        mode=m.mode,
        model=m.model,
        tokens_prompt=m.tokens_prompt,
        tokens_completion=m.tokens_completion,
        latency_ms=m.latency_ms,
        attachments=json.loads(m.attachments_json or "[]"),
        metadata=json.loads(m.metadata_json or "{}"),
        created_at=m.created_at,
    )


_TITLE_FILLER_RE = re.compile(
    r"^(?:for me|please|pls|kindly|hey|hi|hello|pikachu|can you|could you|would you|will you|"
    r"give me|give one|give me a|give me an|tell me|show me|explain|describe|help me(?: with)?|"
    r"i need|i want|how do i|how to|what is|what are|write a|write an|create a|create an|"
    r"make a|make an|generate a|generate an|find me|suggest a|suggest)\b[\s:,-]*",
    re.IGNORECASE,
)


def _generate_clean_title(raw_message: str) -> str:
    """Distill a user's first prompt into a concise, readable sidebar chat title."""
    line = (raw_message or "").strip().splitlines()[0].strip()
    line = line.strip("\"'`“”‘’")
    if not line:
        return "New Chat"

    cleaned = line
    for _ in range(5):
        updated = _TITLE_FILLER_RE.sub("", cleaned).strip(" \t\r\n\"'`“”‘’:-,")
        if updated == cleaned or not updated:
            break
        cleaned = updated

    cleaned = re.sub(r"\s+", " ", cleaned).strip(" .?!,:;")
    if not cleaned:
        cleaned = re.sub(r"\s+", " ", line).strip(" .?!,:;")

    # Capitalize first character while preserving existing acronyms/proper nouns
    if cleaned and cleaned[0].islower():
        cleaned = cleaned[0].upper() + cleaned[1:]

    if len(cleaned) > 52:
        cut = cleaned[:52].rsplit(" ", 1)[0].strip()
        cleaned = cut if len(cut) >= 16 else cleaned[:52].strip()
    return cleaned or "New Chat"


_IMAGE_GEN_RE = re.compile(
    r"(?:create|generate|make|draw|design|render|paint|produce|sketch)\s+(?:me\s+)?(?:an?\s+)?(?:image|picture|photo|illustration|artwork|logo|poster|banner|diagram|icon|wallpaper|sketch|cartoon|portrait)",
    re.IGNORECASE,
)


def _is_image_generation_intent(prompt: str) -> bool:
    p = (prompt or "").strip()
    return bool(_IMAGE_GEN_RE.search(p) or re.match(r"^(?:draw|imagine|paint)\s+", p, re.IGNORECASE))


def _build_gemini_image_prompt(messages: List[Dict[str, Any]], user_prompt: str) -> str:
    """Include recent assistant/user context if the prompt refers to earlier content (e.g. 'this letter')."""
    if len(messages) >= 3 and re.search(r"\b(?:this|that|above|previous|letter|content|text)\b", user_prompt, re.IGNORECASE):
        prev_txt = str(messages[-2].get("content") or "").strip()
        if prev_txt:
            return f"{user_prompt}\n\nReference content to include:\n{prev_txt[:2500]}"
    return user_prompt


async def _generate_image_with_nvidia(api_key: str, base_url: str, prompt: str) -> str:
    """Generate an image via NVIDIA NIM using the user's configured NVIDIA API key."""
    clean_base = base_url.rstrip("/")
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Accept": "application/json",
        "Content-Type": "application/json",
    }
    openai_models = [
        "black-forest-labs/flux.1-schnell",
        "black-forest-labs/flux.1-dev",
        "stabilityai/stable-diffusion-3.5-large",
    ]
    genai_models = [
        "black-forest-labs/flux.1-schnell",
        "black-forest-labs/flux.1-dev",
        "stabilityai/stable-diffusion-3.5-large",
    ]
    last_err = ""
    async with httpx.AsyncClient(timeout=90.0) as client:
        for model_name in openai_models:
            resp = await client.post(
                f"{clean_base}/images/generations",
                headers=headers,
                json={
                    "model": model_name,
                    "prompt": prompt[:1000],
                    "size": "1024x1024",
                    "response_format": "b64_json",
                },
            )
            if resp.status_code in (404, 405, 422):
                last_err = f"{model_name}: HTTP {resp.status_code}"
                continue
            if resp.status_code >= 400:
                last_err = f"NVIDIA image API error ({resp.status_code}): {resp.text[:200]}"
                continue
            data = resp.json()
            item = (data.get("data") or [{}])[0]
            if item.get("b64_json"):
                return f"![Generated image](data:image/png;base64,{item['b64_json']})"
            if item.get("url"):
                return f"![Generated image]({item['url']})"

        for model_name in genai_models:
            resp = await client.post(
                f"https://ai.api.nvidia.com/v1/genai/{model_name}",
                headers=headers,
                json={
                    "prompt": prompt[:1000],
                    "width": 1024,
                    "height": 1024,
                    "steps": 4 if "schnell" in model_name else 25,
                },
            )
            if resp.status_code in (404, 405, 422):
                last_err = f"{model_name}: HTTP {resp.status_code}"
                continue
            if resp.status_code >= 400:
                last_err = f"NVIDIA genai API error ({resp.status_code}): {resp.text[:200]}"
                continue
            data = resp.json()
            art = (data.get("artifacts") or [{}])[0]
            b64 = art.get("base64") or data.get("image")
            if b64:
                return f"![Generated image](data:image/png;base64,{b64})"

    raise RuntimeError(last_err or "NVIDIA image generation did not return an image.")


async def _generate_image_with_fallback(settings: Any, prompt: str) -> tuple[str, str, str]:
    """Try Gemini image generation first; fall back to NVIDIA NIM if Gemini is unset, 404, or 429."""
    gemini_err: Optional[str] = None
    if settings.gemini_api_key:
        try:
            content = await _generate_image_with_gemini(settings.gemini_api_key, prompt)
            return content, "gemini", "gemini-3.1-flash-image-preview"
        except Exception as exc:
            gemini_err = str(exc)

    if settings.nvidia_api_key:
        try:
            content = await _generate_image_with_nvidia(
                settings.nvidia_api_key,
                settings.nvidia_base_url,
                prompt,
            )
            return content, "nvidia", "black-forest-labs/flux.1-schnell"
        except Exception as nv_exc:
            if gemini_err:
                raise RuntimeError(f"{gemini_err}\n\nNVIDIA fallback also failed: {nv_exc}") from nv_exc
            raise RuntimeError(str(nv_exc)) from nv_exc

    if gemini_err:
        raise RuntimeError(gemini_err)
    raise RuntimeError(
        "To generate images, please add your **NVIDIA API Key** or **Gemini API Key** in **Settings → API Keys**."
    )


async def _generate_image_with_gemini(api_key: str, prompt: str) -> str:
    candidate_models = [
        "gemini-3.1-flash-image-preview",
        "gemini-3-pro-image-preview",
        "gemini-2.5-flash-image",
    ]
    last_error = ""
    data: Dict[str, Any] = {}
    async with httpx.AsyncClient(timeout=60.0) as client:
        for model_name in candidate_models:
            resp = await client.post(
                f"https://generativelanguage.googleapis.com/v1beta/models/{model_name}:generateContent",
                headers={
                    "Content-Type": "application/json",
                    "x-goog-api-key": api_key,
                },
                json={
                    "contents": [{"parts": [{"text": prompt}]}],
                    "generationConfig": {"responseModalities": ["TEXT", "IMAGE"]},
                },
            )
            if resp.status_code == 404:
                last_error = resp.text[:220]
                continue
            if resp.status_code == 429:
                raise RuntimeError(
                    "Gemini image generation quota exceeded (429). Google AI Studio's Free Tier has 0 quota for image generation — enable billing in Google AI Studio or use a paid-tier Gemini key."
                )
            if resp.status_code >= 400:
                raise RuntimeError(f"Gemini API error ({resp.status_code}): {resp.text[:220]}")
            data = resp.json()
            break
        else:
            raise RuntimeError(f"No supported Gemini image model was available (404): {last_error}")
    parts = (data.get("candidates") or [{}])[0].get("content", {}).get("parts") or []
    blocks: List[str] = []
    for part in parts:
        if isinstance(part, dict):
            if part.get("text"):
                blocks.append(str(part["text"]).strip())
            inline = part.get("inlineData")
            if isinstance(inline, dict) and inline.get("data"):
                mime = inline.get("mimeType") or "image/png"
                blocks.append(f"![Generated image](data:{mime};base64,{inline['data']})")
    if not blocks:
        raise RuntimeError("Gemini did not return an image. Try describing the image more clearly.")
    return "\n\n".join(blocks)


def _prepare_chat_turn(
    db: Session,
    user: User,
    payload: ChatRequest,
) -> tuple[Conversation, Optional[Project], List[Dict[str, Any]], str, str]:
    settings = get_settings()
    project: Optional[Project] = None
    if payload.project_id is not None:
        project = get_owned_project(db, payload.project_id, user.id)
    elif payload.document_ids:
        first_doc = (
            db.query(Document)
            .join(Project)
            .filter(Document.id.in_(payload.document_ids), Project.owner_id == user.id)
            .first()
        )
        if first_doc:
            project = get_owned_project(db, first_doc.project_id, user.id)

    conv: Optional[Conversation] = None
    if payload.conversation_id is not None:
        conv = (
            db.query(Conversation)
            .filter(Conversation.id == payload.conversation_id, Conversation.user_id == user.id)
            .first()
        )
        if not conv:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found.")
        if conv.project_id and project is None:
            project = get_owned_project(db, conv.project_id, user.id)

    chosen_model = payload.model or (conv.model if conv else settings.nvidia_model)
    chosen_provider = payload.provider or "nvidia"
    agent = get_agent_definition(payload.mode)

    if conv is None:
        title = _generate_clean_title(payload.message)
        conv = Conversation(
            project_id=project.id if project else None,
            user_id=user.id,
            title=title,
            mode=agent.id,
            model=chosen_model,
        )
        db.add(conv)
        db.commit()
        db.refresh(conv)
    else:
        conv.mode = agent.id
        conv.model = chosen_model
        db.commit()

    # Handle regenerate_last cleanly
    if payload.regenerate_last:
        last_msg = (
            db.query(Message)
            .filter(Message.conversation_id == conv.id)
            .order_by(Message.id.desc())
            .first()
        )
        if last_msg and last_msg.role == "assistant":
            db.delete(last_msg)
            db.commit()
    else:
        att_meta = [
            {"filename": a.filename, "content_type": a.content_type, "document_id": a.document_id}
            for a in payload.attachments
        ]
        user_msg = Message(
            conversation_id=conv.id,
            role="user",
            content=payload.message,
            mode=agent.id,
            model=chosen_model,
            attachments_json=json.dumps(att_meta),
        )
        db.add(user_msg)
        db.commit()

    # Load prior history (excluding the just-added user turn if not regenerating)
    all_msgs = (
        db.query(Message)
        .filter(Message.conversation_id == conv.id)
        .order_by(Message.created_at.asc(), Message.id.asc())
        .all()
    )
    prior = all_msgs[:-1] if all_msgs and all_msgs[-1].role == "user" else all_msgs
    history = [{"role": m.role, "content": m.content} for m in prior]

    # Build project-isolated system prompt
    project_ctx = build_project_context_prompt(
        db=db,
        project=project,
        user_id=user.id,
        query=payload.message,
        document_ids=payload.document_ids or None,
    )
    system_prompt = f"{agent.system_prompt}\n\n{project_ctx}"

    # Combine text attachments and optional multimodal images (never send images to a text-only model)
    vision_ids = {m["id"] for m in VERIFIED_NVIDIA_MODELS if m.get("supports_vision")}
    has_raw_images = any(att.image_base64 for att in payload.attachments)
    if payload.document_ids and project:
        docs_for_vision = (
            db.query(Document)
            .filter(Document.project_id == project.id, Document.id.in_(payload.document_ids))
            .all()
        )
        if any(encode_image_document_data_url(d) is not None for d in docs_for_vision):
            has_raw_images = True
    else:
        docs_for_vision = []

    if has_raw_images and chosen_provider == "nvidia" and chosen_model not in vision_ids:
        vm = resolve_vision_model()
        if vm:
            chosen_model = vm

    is_vision_capable = chosen_model in vision_ids or "vl" in chosen_model.lower() or "omni" in chosen_model.lower()
    user_content: Any = payload.message
    extra_text_blocks: List[str] = []
    image_parts: List[Dict[str, Any]] = []

    for att in payload.attachments:
        if att.text_excerpt:
            extra_text_blocks.append(f"[Attached file: {att.filename}]\n{att.text_excerpt[:6000]}")
        if att.image_base64 and is_vision_capable:
            image_parts.append({"type": "image_url", "image_url": {"url": att.image_base64}})

    for doc in docs_for_vision:
        data_url = encode_image_document_data_url(doc)
        if data_url and is_vision_capable:
            image_parts.append({"type": "image_url", "image_url": {"url": data_url}})

    text_body = payload.message
    if extra_text_blocks:
        text_body += "\n\n" + "\n\n".join(extra_text_blocks)

    if image_parts:
        user_content = [{"type": "text", "text": text_body}, *image_parts]
    else:
        user_content = text_body

    messages = trim_history_to_budget(
        system_prompt=system_prompt,
        history=history,
        user_message=user_content,
        max_context_tokens=settings.max_context_tokens,
        max_response_tokens=settings.max_response_tokens,
    )
    return conv, project, messages, chosen_provider, chosen_model


@router.post("/api/chat")
async def chat_completion(
    payload: ChatRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ai_gateway.check_budget_guard(db, current_user.id)
    conv, project, messages, provider, model = _prepare_chat_turn(db, current_user, payload)

    if _is_image_generation_intent(payload.message) and isinstance(messages[-1].get("content"), str):
        settings = get_settings()
        t0 = time.perf_counter()
        img_model = "gemini-3.1-flash-image-preview"
        try:
            img_prompt = _build_gemini_image_prompt(messages, payload.message)
            img_content, _img_provider, img_model = await _generate_image_with_fallback(settings, img_prompt)
        except Exception as exc:
            raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
        latency_ms = int((time.perf_counter() - t0) * 1000)
        assistant_msg = Message(
            conversation_id=conv.id,
            role="assistant",
            content=img_content,
            mode=payload.mode,
            model=img_model,
            tokens_prompt=0,
            tokens_completion=0,
            latency_ms=latency_ms,
            metadata_json="{}",
        )
        db.add(assistant_msg)
        db.commit()
        db.refresh(assistant_msg)
        return {
            "conversation_id": conv.id,
            "message": _to_message_response(assistant_msg),
            "approvals_created": [],
        }

    try:
        res = await ai_gateway.complete_chat(messages=messages, provider=provider, model=model)
    except Exception as exc:
        ai_gateway.record_usage(
            db,
            current_user.id,
            project.id if project else None,
            conv.id,
            provider,
            model,
            0,
            0,
            0,
            status="error",
            error_message=str(exc),
            agent_mode=payload.mode,
            usage_available=False,
            retry_count=getattr(exc, "retry_count", 0) if isinstance(exc, ProviderRequestError) else 0,
            http_status=getattr(exc, "http_status", None) if isinstance(exc, ProviderRequestError) else None,
            is_rate_limit=getattr(exc, "is_rate_limit", False) if isinstance(exc, ProviderRequestError) else False,
        )
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc

    approvals = []
    if payload.mode == "autonomous" and project:
        approvals = extract_and_queue_autonomous_plan(
            db, res.content, current_user.id, project.id, conv.id
        )

    assistant_msg = Message(
        conversation_id=conv.id,
        role="assistant",
        content=res.content,
        reasoning_content=res.reasoning_content or None,
        mode=payload.mode,
        model=res.model,
        tokens_prompt=res.prompt_tokens,
        tokens_completion=res.completion_tokens,
        latency_ms=res.latency_ms,
        metadata_json=json.dumps({"approval_ids": [a.id for a in approvals]}),
    )
    db.add(assistant_msg)
    db.commit()
    db.refresh(assistant_msg)

    ai_gateway.record_usage(
        db,
        current_user.id,
        project.id if project else None,
        conv.id,
        res.provider,
        res.model,
        res.prompt_tokens,
        res.completion_tokens,
        res.latency_ms,
        status="success",
        agent_mode=payload.mode,
        reasoning_tokens=getattr(res, "reasoning_tokens", 0),
        usage_available=getattr(res, "usage_available", True),
        retry_count=getattr(res, "retry_count", 0),
        http_status=getattr(res, "http_status", 200),
        total_tokens=res.total_tokens,
    )

    return {
        "conversation_id": conv.id,
        "message": _to_message_response(assistant_msg),
        "approvals_created": [
            {
                "id": a.id,
                "title": a.title,
                "risk_level": a.risk_level,
                "status": a.status,
                "files_affected": json.loads(a.files_affected_json or "[]"),
                "command_preview": a.command_preview,
            }
            for a in approvals
        ],
    }


@router.post("/api/chat/stream")
async def chat_stream(
    payload: ChatRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    ai_gateway.check_budget_guard(db, current_user.id)
    conv, project, messages, provider, model = _prepare_chat_turn(db, current_user, payload)

    if _is_image_generation_intent(payload.message) and isinstance(messages[-1].get("content"), str):
        settings = get_settings()

        async def gemini_event_generator():
            t0 = time.perf_counter()
            try:
                img_prompt = _build_gemini_image_prompt(messages, payload.message)
                img_content, img_provider, img_model = await _generate_image_with_fallback(settings, img_prompt)
            except Exception as exc:
                yield f"data: {json.dumps({'type': 'error', 'message': str(exc)})}\n\n"
                return
            yield f"data: {json.dumps({'type': 'meta', 'conversation_id': conv.id, 'provider': img_provider, 'model': img_model})}\n\n"
            latency_ms = int((time.perf_counter() - t0) * 1000)
            assistant_msg = Message(
                conversation_id=conv.id,
                role="assistant",
                content=img_content,
                mode=payload.mode,
                model=img_model,
                tokens_prompt=0,
                tokens_completion=0,
                latency_ms=latency_ms,
                metadata_json="{}",
            )
            db.add(assistant_msg)
            db.commit()
            db.refresh(assistant_msg)
            yield f"data: {json.dumps({'type': 'delta', 'text': img_content})}\n\n"
            yield f"data: {json.dumps({'type': 'done', 'message_id': assistant_msg.id, 'prompt_tokens': 0, 'completion_tokens': 0, 'latency_ms': latency_ms, 'approvals_created': []})}\n\n"

        return StreamingResponse(
            gemini_event_generator(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    async def event_generator():
        yield f"data: {json.dumps({'type': 'meta', 'conversation_id': conv.id, 'provider': provider, 'model': model})}\n\n"
        async for chunk in ai_gateway.stream_chat(messages=messages, provider=provider, model=model):
            if chunk["type"] == "done":
                approvals = []
                if payload.mode == "autonomous" and project:
                    approvals = extract_and_queue_autonomous_plan(
                        db, chunk["content"], current_user.id, project.id, conv.id
                    )

                assistant_msg = Message(
                    conversation_id=conv.id,
                    role="assistant",
                    content=chunk["content"],
                    reasoning_content=chunk.get("reasoning_content") or None,
                    mode=payload.mode,
                    model=chunk["model"],
                    tokens_prompt=chunk["prompt_tokens"],
                    tokens_completion=chunk["completion_tokens"],
                    latency_ms=chunk["latency_ms"],
                    metadata_json=json.dumps({"approval_ids": [a.id for a in approvals]}),
                )
                db.add(assistant_msg)
                db.commit()
                db.refresh(assistant_msg)

                ai_gateway.record_usage(
                    db,
                    current_user.id,
                    project.id if project else None,
                    conv.id,
                    chunk["provider"],
                    chunk["model"],
                    chunk["prompt_tokens"],
                    chunk["completion_tokens"],
                    chunk["latency_ms"],
                    status="success",
                    agent_mode=payload.mode,
                    reasoning_tokens=chunk.get("reasoning_tokens", 0),
                    usage_available=chunk.get("usage_available", True),
                    retry_count=chunk.get("retry_count", 0),
                    http_status=chunk.get("http_status", 200),
                    total_tokens=chunk.get("total_tokens"),
                )

                payload_done = {
                    "type": "done",
                    "conversation_id": conv.id,
                    "message_id": assistant_msg.id,
                    "prompt_tokens": chunk["prompt_tokens"],
                    "completion_tokens": chunk["completion_tokens"],
                    "reasoning_tokens": chunk.get("reasoning_tokens", 0),
                    "usage_available": chunk.get("usage_available", True),
                    "latency_ms": chunk["latency_ms"],
                    "approvals_created": [
                        {
                            "id": a.id,
                            "title": a.title,
                            "description": a.description,
                            "risk_level": a.risk_level,
                            "status": a.status,
                            "files_affected": json.loads(a.files_affected_json or "[]"),
                            "command_preview": a.command_preview,
                            "expected_result": a.expected_result,
                        }
                        for a in approvals
                    ],
                }
                yield f"data: {json.dumps(payload_done)}\n\n"
            elif chunk["type"] == "error":
                ai_gateway.record_usage(
                    db,
                    current_user.id,
                    project.id if project else None,
                    conv.id,
                    provider,
                    model,
                    0,
                    0,
                    0,
                    status="error",
                    error_message=chunk["message"],
                    agent_mode=payload.mode,
                    usage_available=False,
                    retry_count=chunk.get("retry_count", 0),
                    http_status=chunk.get("http_status"),
                    is_rate_limit=chunk.get("is_rate_limit", False),
                )
                yield f"data: {json.dumps(chunk)}\n\n"
            else:
                yield f"data: {json.dumps(chunk)}\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/api/conversations", response_model=List[ConversationResponse])
def list_conversations(
    project_id: Optional[int] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    q = db.query(Conversation).filter(Conversation.user_id == current_user.id)
    if project_id is not None:
        q = q.filter(Conversation.project_id == project_id)
    convs = q.order_by(Conversation.updated_at.desc()).all()
    return [
        ConversationResponse(
            id=c.id,
            project_id=c.project_id,
            user_id=c.user_id,
            title=c.title,
            mode=c.mode,
            model=c.model,
            created_at=c.created_at,
            updated_at=c.updated_at,
            message_count=len(c.messages),
        )
        for c in convs
    ]


@router.get("/api/conversations/{conversation_id}", response_model=ConversationDetailResponse)
def get_conversation(
    conversation_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    conv = (
        db.query(Conversation)
        .filter(Conversation.id == conversation_id, Conversation.user_id == current_user.id)
        .first()
    )
    if not conv:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found.")
    return ConversationDetailResponse(
        id=conv.id,
        project_id=conv.project_id,
        user_id=conv.user_id,
        title=conv.title,
        mode=conv.mode,
        model=conv.model,
        created_at=conv.created_at,
        updated_at=conv.updated_at,
        message_count=len(conv.messages),
        messages=[_to_message_response(m) for m in conv.messages],
    )


@router.patch("/api/conversations/{conversation_id}", response_model=ConversationResponse)
def rename_conversation(
    conversation_id: int,
    payload: Dict[str, Any],
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    conv = (
        db.query(Conversation)
        .filter(Conversation.id == conversation_id, Conversation.user_id == current_user.id)
        .first()
    )
    if not conv:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found.")
    new_title = str(payload.get("title") or "").strip()[:120]
    if not new_title:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Title cannot be empty.")
    conv.title = new_title
    db.commit()
    db.refresh(conv)
    return ConversationResponse(
        id=conv.id,
        project_id=conv.project_id,
        user_id=conv.user_id,
        title=conv.title,
        mode=conv.mode,
        model=conv.model,
        created_at=conv.created_at,
        updated_at=conv.updated_at,
        message_count=len(conv.messages),
    )


@router.delete("/api/conversations/{conversation_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_conversation(
    conversation_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    conv = (
        db.query(Conversation)
        .filter(Conversation.id == conversation_id, Conversation.user_id == current_user.id)
        .first()
    )
    if not conv:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Conversation not found.")
    db.delete(conv)
    db.commit()
    return None
