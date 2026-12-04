"""Chat, streaming SSE, and conversation persistence endpoints."""

from __future__ import annotations

import json
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.agents.registry import (
    build_project_context_prompt,
    extract_and_queue_autonomous_plan,
    get_agent_definition,
)
from app.api.deps import get_owned_project
from app.core.config import get_settings
from app.core.security import get_current_user
from app.database.session import get_db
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


def _prepare_chat_turn(
    db: Session,
    user: User,
    payload: ChatRequest,
) -> tuple[Conversation, Optional[Project], List[Dict[str, Any]], str, str]:
    settings = get_settings()
    project: Optional[Project] = None
    if payload.project_id is not None:
        project = get_owned_project(db, payload.project_id, user.id)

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
        title = payload.message.strip().splitlines()[0][:80] or "New Conversation"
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

    # Combine text attachments and optional multimodal images
    user_content: Any = payload.message
    extra_text_blocks: List[str] = []
    image_parts: List[Dict[str, Any]] = []

    for att in payload.attachments:
        if att.text_excerpt:
            extra_text_blocks.append(f"[Attached file: {att.filename}]\n{att.text_excerpt[:6000]}")
        if att.image_base64 and ("vl" in chosen_model.lower() or "omni" in chosen_model.lower()):
            image_parts.append({"type": "image_url", "image_url": {"url": att.image_base64}})

    if payload.document_ids and project:
        docs = (
            db.query(Document)
            .filter(Document.project_id == project.id, Document.id.in_(payload.document_ids))
            .all()
        )
        for doc in docs:
            data_url = encode_image_document_data_url(doc)
            if data_url and ("vl" in chosen_model.lower() or "omni" in chosen_model.lower()):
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
