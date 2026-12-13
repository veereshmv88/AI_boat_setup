"""Unified AI Gateway for NVIDIA Nemotron (primary) and Ollama (optional fallback)."""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass
from typing import Any, AsyncIterator, Dict, List, Optional

import httpx
from openai import (
    APIConnectionError,
    APIStatusError,
    APITimeoutError,
    AsyncOpenAI,
    AuthenticationError,
    RateLimitError,
)
from datetime import datetime, timezone
from fastapi import HTTPException, status
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core.config import VERIFIED_NVIDIA_MODELS, get_settings, scrub_secrets
from app.core.logging import logger
from app.models.entities import AIUsage, TokenBudget


class ProviderRequestError(RuntimeError):
    """Structured error carrying HTTP status, rate-limit flag, and retry attempts."""

    def __init__(
        self,
        message: str,
        http_status: Optional[int] = None,
        is_rate_limit: bool = False,
        retry_count: int = 0,
    ):
        super().__init__(message)
        self.http_status = http_status
        self.is_rate_limit = is_rate_limit
        self.retry_count = retry_count


@dataclass
class GatewayResult:
    content: str
    reasoning_content: str
    provider: str
    model: str
    prompt_tokens: int
    completion_tokens: int
    total_tokens: int
    latency_ms: int
    reasoning_tokens: int = 0
    usage_available: bool = True
    retry_count: int = 0
    http_status: int = 200
    fallback_notice: Optional[str] = None


def estimate_tokens(text: str) -> int:
    """Fast heuristic token estimator (~4 chars per token)."""
    if not text:
        return 0
    return max(1, len(text) // 4)


def _estimate_message_tokens(content: Any) -> int:
    if isinstance(content, str):
        return estimate_tokens(content)
    if isinstance(content, list):
        total = 0
        for part in content:
            if isinstance(part, dict):
                if part.get("type") == "text":
                    total += estimate_tokens(str(part.get("text", "")))
                elif part.get("type") == "image_url":
                    # Fixed visual token budget; never count raw base64 string length
                    total += 1024
        return total
    return estimate_tokens(str(content))


def trim_history_to_budget(
    system_prompt: str,
    history: List[Dict[str, Any]],
    user_message: Any,
    max_context_tokens: int,
    max_response_tokens: int,
) -> List[Dict[str, Any]]:
    """Keep system prompt, latest user message, and as much recent history as fits the budget."""
    budget = max(1000, max_context_tokens - max_response_tokens)
    used = estimate_tokens(system_prompt) + _estimate_message_tokens(user_message)

    kept_reversed: List[Dict[str, Any]] = []
    for msg in reversed(history):
        content_str = msg.get("content", "")
        if not isinstance(content_str, str):
            content_str = str(content_str)
        cost = estimate_tokens(content_str) + 12
        if used + cost > budget:
            break
        kept_reversed.append(msg)
        used += cost

    messages: List[Dict[str, Any]] = [{"role": "system", "content": system_prompt}]
    messages.extend(reversed(kept_reversed))
    messages.append({"role": "user", "content": user_message})
    return messages


class AIGateway:
    """Shared gateway with retries, rate-limit handling, streaming, and usage tracking."""

    def _build_client(self, provider: str) -> tuple[AsyncOpenAI, str, str]:
        settings = get_settings()
        if provider == "ollama":
            if not settings.ollama_enabled:
                raise RuntimeError("Ollama fallback is disabled in Settings.")
            client = AsyncOpenAI(
                base_url=settings.ollama_base_url,
                api_key="ollama",
                timeout=float(settings.nvidia_timeout_seconds),
                max_retries=0,
            )
            return client, settings.ollama_model, "ollama"

        if not settings.nvidia_api_key:
            raise ValueError(
                "NVIDIA API key is not configured. Open Settings to configure your NVIDIA Nemotron API key."
            )
        client = AsyncOpenAI(
            base_url=settings.nvidia_base_url,
            api_key=settings.nvidia_api_key,
            timeout=float(settings.nvidia_timeout_seconds),
            max_retries=0,
        )
        return client, settings.nvidia_model, "nvidia"

    async def list_models(self, provider: str = "nvidia") -> List[Dict[str, Any]]:
        """Query live models from NVIDIA Build or Ollama, falling back to verified catalog."""
        settings = get_settings()
        if provider == "ollama":
            if not settings.ollama_enabled:
                return []
            try:
                async with httpx.AsyncClient(timeout=8.0) as client:
                    base = settings.ollama_base_url.rstrip("/")
                    if base.endswith("/v1"):
                        base = base[:-3]
                    resp = await client.get(f"{base}/api/tags")
                    resp.raise_for_status()
                    data = resp.json()
                    return [
                        {"id": m["name"], "name": m["name"], "provider": "ollama"}
                        for m in data.get("models", [])
                    ]
            except Exception as exc:
                logger.warning("Failed to list Ollama models: %s", scrub_secrets(str(exc)))
                return [{"id": settings.ollama_model, "name": settings.ollama_model, "provider": "ollama"}]

        if not settings.nvidia_api_key:
            return VERIFIED_NVIDIA_MODELS

        try:
            async with httpx.AsyncClient(timeout=12.0) as client:
                resp = await client.get(
                    f"{settings.nvidia_base_url.rstrip('/')}/models",
                    headers={"Authorization": f"Bearer {settings.nvidia_api_key}"},
                )
                resp.raise_for_status()
                items = resp.json().get("data", [])
                nemotron_ids = sorted({m["id"] for m in items if "nemotron" in m.get("id", "").lower()})
                known = {m["id"]: m for m in VERIFIED_NVIDIA_MODELS}
                result: List[Dict[str, Any]] = []
                for mid in nemotron_ids:
                    if mid in known:
                        result.append(known[mid])
                    else:
                        result.append(
                            {
                                "id": mid,
                                "name": mid,
                                "supports_vision": "vl" in mid.lower() or "omni" in mid.lower(),
                                "supports_reasoning": "reasoning" in mid.lower() or "super" in mid.lower() or "ultra" in mid.lower(),
                                "recommended": False,
                            }
                        )
                return result or VERIFIED_NVIDIA_MODELS
        except Exception as exc:
            logger.warning("Failed to refresh NVIDIA model catalog: %s", scrub_secrets(str(exc)))
            return VERIFIED_NVIDIA_MODELS

    async def test_connection(self, provider: str = "nvidia", model: Optional[str] = None) -> Dict[str, Any]:
        """Verify provider connectivity and model availability without exposing secrets."""
        settings = get_settings()
        start = time.perf_counter()
        try:
            client, default_model, resolved_provider = self._build_client(provider)
            chosen_model = model or default_model
            resp = await client.chat.completions.create(
                model=chosen_model,
                messages=[{"role": "user", "content": "Reply with OK."}],
                max_tokens=128,
                temperature=0.0,
            )
            latency_ms = int((time.perf_counter() - start) * 1000)
            msg = resp.choices[0].message if resp.choices else None
            reply = ((msg.content if msg else "") or getattr(msg, "reasoning_content", "") or "OK").strip()
            return {
                "ok": True,
                "provider": resolved_provider,
                "model": chosen_model,
                "latency_ms": latency_ms,
                "message": f"Connected to {resolved_provider.upper()} ({chosen_model}) in {latency_ms}ms.",
                "sample_reply": reply[:120],
            }
        except AuthenticationError:
            return {
                "ok": False,
                "provider": provider,
                "model": model or settings.nvidia_model,
                "latency_ms": int((time.perf_counter() - start) * 1000),
                "message": "Authentication failed (401/403). Please verify your NVIDIA API key.",
            }
        except RateLimitError:
            return {
                "ok": False,
                "provider": provider,
                "model": model or settings.nvidia_model,
                "latency_ms": int((time.perf_counter() - start) * 1000),
                "message": "Provider rate limit reached (429). Wait briefly before retrying.",
            }
        except (APIConnectionError, APITimeoutError) as exc:
            return {
                "ok": False,
                "provider": provider,
                "model": model or settings.nvidia_model,
                "latency_ms": int((time.perf_counter() - start) * 1000),
                "message": f"Endpoint unreachable or timed out: {scrub_secrets(str(exc))}",
            }
        except Exception as exc:
            return {
                "ok": False,
                "provider": provider,
                "model": model or settings.nvidia_model,
                "latency_ms": int((time.perf_counter() - start) * 1000),
                "message": scrub_secrets(str(exc)),
            }

    def check_budget_guard(self, db: Session, user_id: int) -> None:
        """Block requests only if the user explicitly enabled the local budget guard."""
        budget = db.query(TokenBudget).filter(TokenBudget.user_id == user_id).first()
        if not budget or not budget.enforce_guard:
            return
        now = datetime.now(timezone.utc)
        month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
        consumed = (
            db.query(func.coalesce(func.sum(AIUsage.total_tokens), 0))
            .filter(
                AIUsage.user_id == user_id,
                AIUsage.usage_available.is_(True),
                AIUsage.created_at >= month_start,
            )
            .scalar()
            or 0
        )
        if int(consumed) >= budget.monthly_token_budget:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=(
                    f"User-defined local monthly token budget ({budget.monthly_token_budget:,} tokens) "
                    f"has been reached ({int(consumed):,} consumed) and the spending guard is enabled. "
                    "Increase or disable the guard in AI Usage."
                ),
            )

    def record_usage(
        self,
        db: Session,
        user_id: int,
        project_id: Optional[int],
        conversation_id: Optional[int],
        provider: str,
        model: str,
        prompt_tokens: int,
        completion_tokens: int,
        latency_ms: int,
        status: str = "success",
        error_message: Optional[str] = None,
        agent_mode: str = "general",
        reasoning_tokens: int = 0,
        usage_available: bool = True,
        retry_count: int = 0,
        http_status: Optional[int] = None,
        is_rate_limit: bool = False,
        total_tokens: Optional[int] = None,
    ) -> None:
        """Persist token usage, retry counts, rate-limit signals, and latency metrics."""
        computed_total = (
            total_tokens if total_tokens is not None else (prompt_tokens + completion_tokens)
        )
        usage = AIUsage(
            user_id=user_id,
            project_id=project_id,
            conversation_id=conversation_id,
            provider=provider,
            model=model,
            agent_mode=agent_mode or "general",
            prompt_tokens=prompt_tokens if usage_available else 0,
            completion_tokens=completion_tokens if usage_available else 0,
            reasoning_tokens=reasoning_tokens if usage_available else 0,
            total_tokens=computed_total if usage_available else 0,
            usage_available=usage_available,
            latency_ms=latency_ms,
            retry_count=retry_count,
            http_status=http_status,
            is_rate_limit=is_rate_limit,
            status=status,
            error_message=scrub_secrets(error_message) if error_message else None,
        )
        db.add(usage)
        db.commit()

    def _extract_reasoning_tokens(self, usage: Any) -> int:
        if not usage:
            return 0
        details = getattr(usage, "completion_tokens_details", None)
        if details is None and isinstance(usage, dict):
            details = usage.get("completion_tokens_details")
        if details is None:
            return 0
        val = (
            details.get("reasoning_tokens")
            if isinstance(details, dict)
            else getattr(details, "reasoning_tokens", 0)
        )
        return int(val or 0)

    def _extract_from_reasoning(self, reasoning_text: str) -> str:
        """If a reasoning model exhausts tokens before emitting content, recover any SVG/Mermaid/final answer."""
        txt = (reasoning_text or "").strip()
        if not txt:
            return ""
        import re as _re

        block = _re.search(r"```(?:svg|mermaid|html)\b[\s\S]*?```", txt, _re.IGNORECASE)
        if block:
            return block.group(0).strip()
        svg_match = _re.search(r"<svg[\s>][\s\S]*?</svg>", txt, _re.IGNORECASE)
        if svg_match:
            return f"```svg\n{svg_match.group(0).strip()}\n```"
        return ""

    def _effective_max_tokens(self, chosen_model: str, requested_max: int) -> int:
        low = (chosen_model or "").lower()
        if "super" in low or "reasoning" in low or "ultra" in low:
            return max(requested_max, 16384)
        return requested_max

    async def complete_chat(
        self,
        messages: List[Dict[str, Any]],
        provider: str = "nvidia",
        model: Optional[str] = None,
        temperature: float = 0.25,
        max_tokens: Optional[int] = None,
    ) -> GatewayResult:
        """Execute a non-streaming completion with exponential backoff retries."""
        settings = get_settings()
        client, default_model, resolved_provider = self._build_client(provider)
        chosen_model = model or default_model
        max_out = self._effective_max_tokens(chosen_model, max_tokens or settings.max_response_tokens)

        last_exc: Optional[Exception] = None
        retries_used = 0
        for attempt in range(settings.nvidia_max_retries):
            start = time.perf_counter()
            try:
                resp = await client.chat.completions.create(
                    model=chosen_model,
                    messages=messages,
                    temperature=temperature,
                    max_tokens=max_out,
                )
                latency_ms = int((time.perf_counter() - start) * 1000)
                choice = resp.choices[0]
                content = choice.message.content or ""
                reasoning = getattr(choice.message, "reasoning_content", None) or ""
                if not content.strip() and reasoning:
                    recovered = self._extract_from_reasoning(reasoning)
                    if recovered:
                        content = recovered
                    else:
                        try:
                            retry_resp = await client.chat.completions.create(
                                model=chosen_model,
                                messages=messages,
                                temperature=temperature,
                                max_tokens=max_out,
                                extra_body={"chat_template_kwargs": {"enable_thinking": False}},
                            )
                            content = retry_resp.choices[0].message.content or ""
                        except Exception:
                            pass
                    if not content.strip():
                        content = reasoning[-2000:].strip()
                usage = getattr(resp, "usage", None)
                usage_avail = usage is not None
                p_tok = int(getattr(usage, "prompt_tokens", 0) or 0) if usage_avail else 0
                c_tok = int(getattr(usage, "completion_tokens", 0) or 0) if usage_avail else 0
                r_tok = self._extract_reasoning_tokens(usage) if usage_avail else 0
                t_tok = (
                    int(getattr(usage, "total_tokens", p_tok + c_tok) or (p_tok + c_tok))
                    if usage_avail
                    else 0
                )
                return GatewayResult(
                    content=content,
                    reasoning_content=reasoning,
                    provider=resolved_provider,
                    model=chosen_model,
                    prompt_tokens=p_tok,
                    completion_tokens=c_tok,
                    reasoning_tokens=r_tok,
                    total_tokens=t_tok,
                    usage_available=usage_avail,
                    latency_ms=latency_ms,
                    retry_count=retries_used,
                    http_status=200,
                )
            except AuthenticationError as exc:
                raise ProviderRequestError(
                    "NVIDIA API authentication failed. Check your API key in Settings.",
                    http_status=401,
                    is_rate_limit=False,
                    retry_count=retries_used,
                ) from exc
            except RateLimitError as exc:
                last_exc = exc
                if attempt < settings.nvidia_max_retries - 1:
                    retries_used += 1
                    await asyncio.sleep(1.5 * (2**attempt))
                    continue
                break
            except (APITimeoutError, APIConnectionError) as exc:
                last_exc = exc
                if attempt < settings.nvidia_max_retries - 1:
                    retries_used += 1
                    await asyncio.sleep(1.5 * (2**attempt))
                    continue
                break
            except APIStatusError as exc:
                last_exc = exc
                if exc.status_code in (429, 500, 502, 503, 504) and attempt < settings.nvidia_max_retries - 1:
                    retries_used += 1
                    await asyncio.sleep(1.5 * (2**attempt))
                    continue
                break

        status_code = getattr(last_exc, "status_code", None)
        is_rl = isinstance(last_exc, RateLimitError) or status_code == 429
        if is_rl and status_code is None:
            status_code = 429
        raise ProviderRequestError(
            self._format_provider_error(resolved_provider, last_exc),
            http_status=status_code,
            is_rate_limit=is_rl,
            retry_count=retries_used,
        )

    async def stream_chat(
        self,
        messages: List[Dict[str, Any]],
        provider: str = "nvidia",
        model: Optional[str] = None,
        temperature: float = 0.25,
        max_tokens: Optional[int] = None,
    ) -> AsyncIterator[Dict[str, Any]]:
        """Stream token deltas and capture actual provider usage metadata without fabricating counts."""
        settings = get_settings()
        client, default_model, resolved_provider = self._build_client(provider)
        chosen_model = model or default_model
        max_out = self._effective_max_tokens(chosen_model, max_tokens or settings.max_response_tokens)

        last_exc: Optional[Exception] = None
        retries_used = 0
        for attempt in range(settings.nvidia_max_retries):
            start = time.perf_counter()
            full_content: List[str] = []
            full_reasoning: List[str] = []
            prompt_tokens = 0
            completion_tokens = 0
            reasoning_tokens = 0
            total_tokens = 0
            usage_available = False

            try:
                try:
                    stream = await client.chat.completions.create(
                        model=chosen_model,
                        messages=messages,
                        temperature=temperature,
                        max_tokens=max_out,
                        stream=True,
                        stream_options={"include_usage": True},
                    )
                except TypeError:
                    stream = await client.chat.completions.create(
                        model=chosen_model,
                        messages=messages,
                        temperature=temperature,
                        max_tokens=max_out,
                        stream=True,
                    )

                async for chunk in stream:
                    usage = getattr(chunk, "usage", None)
                    if usage:
                        usage_available = True
                        prompt_tokens = int(getattr(usage, "prompt_tokens", 0) or 0)
                        completion_tokens = int(getattr(usage, "completion_tokens", 0) or 0)
                        reasoning_tokens = self._extract_reasoning_tokens(usage)
                        total_tokens = int(
                            getattr(usage, "total_tokens", prompt_tokens + completion_tokens)
                            or (prompt_tokens + completion_tokens)
                        )

                    if not chunk.choices:
                        continue
                    delta = chunk.choices[0].delta
                    r_chunk = getattr(delta, "reasoning_content", None)
                    if r_chunk:
                        full_reasoning.append(r_chunk)
                        yield {"type": "reasoning", "text": r_chunk}
                    c_chunk = getattr(delta, "content", None)
                    if c_chunk:
                        full_content.append(c_chunk)
                        yield {"type": "delta", "text": c_chunk}

                latency_ms = int((time.perf_counter() - start) * 1000)
                joined = "".join(full_content)
                reasoning_joined = "".join(full_reasoning)
                if not joined.strip():
                    recovered = self._extract_from_reasoning(reasoning_joined)
                    if recovered:
                        joined = recovered
                        yield {"type": "delta", "text": joined}
                    else:
                        try:
                            retry_resp = await client.chat.completions.create(
                                model=chosen_model,
                                messages=messages,
                                temperature=temperature,
                                max_tokens=max_out,
                                extra_body={"chat_template_kwargs": {"enable_thinking": False}},
                            )
                            retry_txt = (retry_resp.choices[0].message.content or "").strip()
                            if retry_txt:
                                joined = retry_txt
                                yield {"type": "delta", "text": joined}
                        except Exception:
                            pass
                    if not joined.strip() and reasoning_joined.strip():
                        joined = reasoning_joined[-2000:].strip()
                        yield {"type": "delta", "text": joined}

                yield {
                    "type": "done",
                    "content": joined,
                    "reasoning_content": reasoning_joined,
                    "provider": resolved_provider,
                    "model": chosen_model,
                    "prompt_tokens": prompt_tokens if usage_available else 0,
                    "completion_tokens": completion_tokens if usage_available else 0,
                    "reasoning_tokens": reasoning_tokens if usage_available else 0,
                    "total_tokens": total_tokens if usage_available else 0,
                    "usage_available": usage_available,
                    "retry_count": retries_used,
                    "http_status": 200,
                    "latency_ms": latency_ms,
                }
                return
            except AuthenticationError:
                yield {
                    "type": "error",
                    "message": "NVIDIA API authentication failed (401/403). Please verify your API key in Settings.",
                    "http_status": 401,
                    "is_rate_limit": False,
                    "retry_count": retries_used,
                }
                return
            except RateLimitError as exc:
                last_exc = exc
                if not full_content and attempt < settings.nvidia_max_retries - 1:
                    retries_used += 1
                    await asyncio.sleep(1.5 * (2**attempt))
                    continue
                break
            except (APITimeoutError, APIConnectionError) as exc:
                last_exc = exc
                if not full_content and attempt < settings.nvidia_max_retries - 1:
                    retries_used += 1
                    await asyncio.sleep(1.5 * (2**attempt))
                    continue
                break
            except APIStatusError as exc:
                last_exc = exc
                if (
                    not full_content
                    and exc.status_code in (429, 500, 502, 503, 504)
                    and attempt < settings.nvidia_max_retries - 1
                ):
                    retries_used += 1
                    await asyncio.sleep(1.5 * (2**attempt))
                    continue
                break
            except Exception as exc:
                last_exc = exc
                break

        status_code = getattr(last_exc, "status_code", None)
        is_rl = isinstance(last_exc, RateLimitError) or status_code == 429
        if is_rl and status_code is None:
            status_code = 429
        yield {
            "type": "error",
            "message": self._format_provider_error(resolved_provider, last_exc),
            "http_status": status_code,
            "is_rate_limit": is_rl,
            "retry_count": retries_used,
        }

    def _format_provider_error(self, provider: str, exc: Optional[Exception]) -> str:
        settings = get_settings()
        detail = scrub_secrets(str(exc)) if exc else "Unknown error"
        if isinstance(exc, RateLimitError):
            base_msg = f"{provider.upper()} rate limit reached (HTTP 429). Please wait and try again."
        elif isinstance(exc, (APIConnectionError, APITimeoutError)):
            base_msg = f"{provider.upper()} endpoint is currently unavailable or timed out ({detail})."
        else:
            base_msg = f"{provider.upper()} request failed: {detail}"

        if provider == "nvidia" and settings.ollama_enabled:
            base_msg += (
                f" Local Ollama fallback ({settings.ollama_model}) is configured — "
                "switch provider to Ollama if you want to continue locally."
            )
        elif provider == "nvidia":
            base_msg += " You can enable local Ollama fallback in Settings if needed."
        return base_msg


ai_gateway = AIGateway()
