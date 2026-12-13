"""Chat, streaming SSE, and conversation persistence endpoints."""

from __future__ import annotations

import base64
import html as html_lib
import json
import re
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional
from urllib.parse import quote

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
from app.models.entities import Conversation, Document, Message, Project, Setting, User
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
    r"(?:create|generate|make|draw|design|render|paint|produce|sketch)\s+(?:me\s+)?(?:an?\s+)?(?:image|picture|photo|illustration|artwork|logo|poster|banner|icon|wallpaper|sketch|cartoon|portrait)",
    re.IGNORECASE,
)
_VECTOR_DIAGRAM_RE = re.compile(
    r"\b(?:dfa|nfa|automata|state\s+diagram|state\s+machine|flowchart|sequence\s+diagram|class\s+diagram|er\s+diagram|entity\s+relationship|tree|graph|circuit|uml|svg|diagram|chart|plot|block\s+diagram|venn)\b",
    re.IGNORECASE,
)


def _is_image_generation_intent(prompt: str) -> bool:
    p = (prompt or "").strip()
    if _VECTOR_DIAGRAM_RE.search(p):
        return False
    return bool(_IMAGE_GEN_RE.search(p) or re.match(r"^(?:draw|imagine|paint)\s+", p, re.IGNORECASE))


_LIVE_WEB_RE = re.compile(
    r"(?:https?://|\b(?:today|tomorrow|tmr|yesterday|latest|current|currently|now|live|news|headline|headlines|politic\w*|election\w*|price|weather|forecast|temperature|score|stock|bitcoin|crypto|gold|silver|dollar|rupee|202[5-9]|recent|recently|who is|ceo|president|prime minister|release|version|update|match|cricket|football|winner|rate|exchange|search|internet|web)\b)",
    re.IGNORECASE,
)
_NEWS_QUERY_RE = re.compile(
    r"\b(?:news|headline|headlines|politic\w*|election\w*|breaking|yesterday|today|latest|match|cricket|football|market|budget|parliament|government)\b",
    re.IGNORECASE,
)
_URL_RE = re.compile(r"https?://[^\s<>'\"`]+", re.IGNORECASE)


def _strip_html_text(raw_html: str) -> str:
    cleaned = re.sub(r"<(?:script|style|noscript)[^>]*>.*?</(?:script|style|noscript)>", " ", raw_html, flags=re.DOTALL | re.IGNORECASE)
    cleaned = re.sub(r"<[^>]+>", " ", cleaned)
    cleaned = html_lib.unescape(cleaned)
    return re.sub(r"\s+", " ", cleaned).strip()


def _build_live_clock_context() -> str:
    now = datetime.now().astimezone()
    yesterday = now - timedelta(days=1)
    tomorrow = now + timedelta(days=1)
    tz_label = now.tzname() or "Local"
    return (
        "Live System Clock (use these exact dates/times whenever the user asks about today, tomorrow, yesterday, or current time):\n"
        f"- Today: {now.strftime('%A, %B %d, %Y')} ({now.strftime('%Y-%m-%d')})\n"
        f"- Current Local Time: {now.strftime('%I:%M %p')} {tz_label}\n"
        f"- Yesterday: {yesterday.strftime('%A, %B %d, %Y')} ({yesterday.strftime('%Y-%m-%d')})\n"
        f"- Tomorrow: {tomorrow.strftime('%A, %B %d, %Y')} ({tomorrow.strftime('%Y-%m-%d')})"
    )


async def _fetch_live_web_context(query: str) -> str:
    """Fetch live web results (URL reader, Google News RSS, DuckDuckGo HTML, Wikipedia) when current data is needed."""
    q = (query or "").strip()
    if not q or not _LIVE_WEB_RE.search(q):
        return ""

    blocks: List[str] = []
    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) PikachuAI/1.0"}
    encoded = quote(q[:240])

    try:
        async with httpx.AsyncClient(timeout=7.0, follow_redirects=True, headers=headers) as client:
            # 1. Read any URLs directly pasted by the user
            urls = _URL_RE.findall(q)[:2]
            for url in urls:
                try:
                    page = await client.get(url)
                    if page.status_code < 400 and page.text:
                        text = _strip_html_text(page.text)[:3500]
                        if text:
                            blocks.append(f"[Fetched Web Page: {url}]\n{text}")
                except Exception:
                    pass

            # 2. Live Google News RSS for news/political/current-events queries
            if _NEWS_QUERY_RE.search(q):
                try:
                    news_q = re.sub(
                        r"\b(?:what is|what's|tell me|give me|show me|yesterday's|yesterday|today's|today|tmr|tomorrow's|tomorrow|latest|recent|news|headline|headlines|in|of|for|the|about|on)\b",
                        " ",
                        q,
                        flags=re.IGNORECASE,
                    )
                    news_q = re.sub(r"['’]s\b", "", news_q)
                    news_q = re.sub(r"\s+", " ", news_q).strip(" ?!.,:")
                    rss_url = (
                        f"https://news.google.com/rss/search?q={quote((news_q + ' when:2d')[:160])}&hl=en-IN&gl=IN&ceid=IN:en"
                        if news_q
                        else "https://news.google.com/rss?hl=en-IN&gl=IN&ceid=IN:en"
                    )
                    rss = await client.get(rss_url)
                    if rss.status_code == 200 and rss.text:
                        root = ET.fromstring(rss.text)
                        news_lines: List[str] = []
                        for item in root.findall(".//item")[:8]:
                            title = (item.findtext("title") or "").strip()
                            pub = (item.findtext("pubDate") or "").strip()
                            src = (item.findtext("source") or "").strip()
                            if title:
                                meta = " | ".join(p for p in (src, pub) if p)
                                news_lines.append(f"- {title}" + (f" ({meta})" if meta else ""))
                        if news_lines:
                            blocks.append("Live News Headlines:\n" + "\n".join(news_lines))
                except Exception:
                    pass

            # 3. Live DuckDuckGo HTML web search
            try:
                ddg_html = await client.post("https://html.duckduckgo.com/html/", data={"q": q[:240]})
                if ddg_html.status_code == 200 and ddg_html.text:
                    titles = re.findall(r'class="result__a"[^>]*href="([^"]*)"[^>]*>(.*?)</a>', ddg_html.text, flags=re.DOTALL)
                    snips = re.findall(r'class="result__snippet"[^>]*>(.*?)</(?:a|div|span)>', ddg_html.text, flags=re.DOTALL)
                    web_lines: List[str] = []
                    for idx, (href, raw_t) in enumerate(titles[:6]):
                        t_clean = _strip_html_text(raw_t)
                        s_clean = _strip_html_text(snips[idx]) if idx < len(snips) else ""
                        if t_clean:
                            web_lines.append(f"- {t_clean}" + (f": {s_clean}" if s_clean else "") + (f" [{href}]" if href else ""))
                    if web_lines:
                        blocks.append("Live Web Search Results:\n" + "\n".join(web_lines))
            except Exception:
                pass

            # 4. Wikipedia quick search fallback/enrichment
            if not blocks:
                try:
                    wiki = await client.get(
                        f"https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch={encoded}&utf8=&format=json&srlimit=3"
                    )
                    if wiki.status_code == 200:
                        hits = (wiki.json().get("query") or {}).get("search") or []
                        wiki_lines: List[str] = []
                        for h in hits[:3]:
                            title = h.get("title", "")
                            raw_snip = _strip_html_text(str(h.get("snippet") or ""))
                            if title and raw_snip:
                                wiki_lines.append(f"- Wikipedia [{title}]: {raw_snip}")
                        if wiki_lines:
                            blocks.append("Wikipedia Search Results:\n" + "\n".join(wiki_lines))
                except Exception:
                    pass
    except Exception:
        return ""

    return "\n\n".join(blocks)


def _build_image_prompt(messages: List[Dict[str, Any]], user_prompt: str) -> str:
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


async def _generate_image_with_pollinations(prompt: str) -> str:
    """Generate an image via Pollinations.ai (no extra API key required) and embed as base64."""
    encoded = quote(prompt.strip()[:900])
    url = f"https://image.pollinations.ai/prompt/{encoded}?width=1024&height=1024&nologo=true&model=flux"
    async with httpx.AsyncClient(timeout=60.0, follow_redirects=True) as client:
        resp = await client.get(url)
    if resp.status_code >= 400 or not resp.content:
        raise RuntimeError(f"Pollinations image service returned HTTP {resp.status_code}")
    ctype = (resp.headers.get("content-type") or "image/jpeg").split(";")[0].strip()
    if not ctype.startswith("image/"):
        raise RuntimeError("Pollinations did not return an image payload.")
    b64 = base64.b64encode(resp.content).decode("ascii")
    return f"![Generated image](data:{ctype};base64,{b64})"


async def _generate_image_with_fallback(settings: Any, prompt: str) -> tuple[str, str, str]:
    """Generate image via NVIDIA NIM first, then fall back to Pollinations.ai."""
    nv_err: Optional[str] = None
    if settings.nvidia_api_key:
        try:
            content = await _generate_image_with_nvidia(
                settings.nvidia_api_key,
                settings.nvidia_base_url,
                prompt,
            )
            return content, "nvidia", "black-forest-labs/flux.1-schnell"
        except Exception as exc:
            nv_err = str(exc)

    try:
        content = await _generate_image_with_pollinations(prompt)
        return content, "pollinations", "flux"
    except Exception as pol_exc:
        if nv_err:
            raise RuntimeError(f"Image generation failed.\n- NVIDIA: {nv_err}\n- Pollinations: {pol_exc}") from pol_exc
        raise RuntimeError(f"Image generation failed: {pol_exc}") from pol_exc


async def _prepare_chat_turn(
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

    # Handle edit_message_id (truncate from edited message onward) or regenerate_last cleanly
    if payload.edit_message_id is not None:
        db.query(Message).filter(
            Message.conversation_id == conv.id,
            Message.id >= payload.edit_message_id,
        ).delete(synchronize_session=False)
        db.commit()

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
    live_clock = _build_live_clock_context()
    live_web = await _fetch_live_web_context(payload.message)
    pref_row = (
        db.query(Setting)
        .filter(Setting.user_id == user.id, Setting.key == "preferences")
        .first()
    )
    custom_instructions = ""
    if pref_row and pref_row.value_json:
        try:
            prefs = json.loads(pref_row.value_json)
            if isinstance(prefs, dict):
                custom_instructions = str(prefs.get("custom_instructions") or "").strip()
        except Exception:
            custom_instructions = ""

    system_prompt = f"{agent.system_prompt}\n\n{live_clock}"
    if custom_instructions:
        system_prompt += f"\n\nUser Custom Instructions (follow these preferences in your responses):\n{custom_instructions[:2000]}"
    if live_web:
        system_prompt += f"\n\n{live_web}"
    if project_ctx:
        system_prompt += f"\n\n{project_ctx}"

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
    if live_web:
        text_body += (
            "\n\n[Live Internet & News Context retrieved right now — use these real-time results directly in your answer with dates and sources:]\n"
            + live_web
        )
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
    conv, project, messages, provider, model = await _prepare_chat_turn(db, current_user, payload)

    if _is_image_generation_intent(payload.message) and isinstance(messages[-1].get("content"), str):
        settings = get_settings()
        t0 = time.perf_counter()
        try:
            img_prompt = _build_image_prompt(messages, payload.message)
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
    conv, project, messages, provider, model = await _prepare_chat_turn(db, current_user, payload)

    if _is_image_generation_intent(payload.message) and isinstance(messages[-1].get("content"), str):
        settings = get_settings()

        async def image_event_generator():
            t0 = time.perf_counter()
            try:
                img_prompt = _build_image_prompt(messages, payload.message)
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
            image_event_generator(),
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


def _get_pinned_ids(db: Session, user_id: int) -> set[int]:
    row = (
        db.query(Setting)
        .filter(Setting.user_id == user_id, Setting.key == "pinned_conversations")
        .first()
    )
    if not row or not row.value_json:
        return set()
    try:
        raw = json.loads(row.value_json)
        return {int(x) for x in raw} if isinstance(raw, list) else set()
    except Exception:
        return set()


def _set_pinned_id(db: Session, user_id: int, conv_id: int, pinned: bool) -> set[int]:
    ids = _get_pinned_ids(db, user_id)
    if pinned:
        ids.add(conv_id)
    else:
        ids.discard(conv_id)
    row = (
        db.query(Setting)
        .filter(Setting.user_id == user_id, Setting.key == "pinned_conversations")
        .first()
    )
    val = json.dumps(sorted(ids))
    if row:
        row.value_json = val
    else:
        db.add(Setting(user_id=user_id, key="pinned_conversations", value_json=val))
    db.commit()
    return ids


@router.get("/api/conversations", response_model=List[ConversationResponse])
def list_conversations(
    project_id: Optional[int] = None,
    q: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    query = db.query(Conversation).filter(Conversation.user_id == current_user.id)
    if project_id is not None:
        query = query.filter(Conversation.project_id == project_id)
    convs = query.order_by(Conversation.updated_at.desc()).all()
    needle = (q or "").strip().lower()
    if needle:
        convs = [
            c
            for c in convs
            if needle in (c.title or "").lower()
            or any(needle in (m.content or "").lower() for m in c.messages)
        ]
    pinned_ids = _get_pinned_ids(db, current_user.id)
    convs.sort(key=lambda c: (0 if c.id in pinned_ids else 1))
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
            is_pinned=c.id in pinned_ids,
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
    pinned_ids = _get_pinned_ids(db, current_user.id)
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
        is_pinned=conv.id in pinned_ids,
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
    if "title" in payload:
        new_title = str(payload.get("title") or "").strip()[:120]
        if not new_title:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Title cannot be empty.")
        conv.title = new_title
        db.commit()
        db.refresh(conv)
    pinned_ids = _get_pinned_ids(db, current_user.id)
    if "is_pinned" in payload:
        pinned_ids = _set_pinned_id(db, current_user.id, conv.id, bool(payload.get("is_pinned")))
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
        is_pinned=conv.id in pinned_ids,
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
