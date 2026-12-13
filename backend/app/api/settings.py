"""Settings, AI provider configuration, connection test, and token usage endpoints."""

from __future__ import annotations

import json
from typing import Optional

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.core.config import (
    VERIFIED_NVIDIA_MODELS,
    get_settings,
    mask_secret,
    update_env_values,
)
from app.core.security import get_current_user
from app.database.session import get_db
from app.models.entities import Setting, User
from app.schemas.schemas import ProviderSettingsUpdateRequest, ProviderTestRequest
from app.services.ai_gateway import ai_gateway

router = APIRouter(tags=["settings"])


@router.get("/api/settings")
async def get_app_settings(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    settings = get_settings()
    prefs_row = (
        db.query(Setting)
        .filter(Setting.user_id == current_user.id, Setting.key == "preferences")
        .first()
    )
    preferences = json.loads(prefs_row.value_json) if prefs_row else {"theme": "swiss-light", "stream": True}

    return {
        "nvidia_base_url": settings.nvidia_base_url,
        "has_nvidia_api_key": bool(settings.nvidia_api_key),
        "nvidia_api_key_masked": mask_secret(settings.nvidia_api_key),
        "nvidia_model": settings.nvidia_model,
        "has_gemini_api_key": bool(settings.gemini_api_key),
        "gemini_api_key_masked": mask_secret(settings.gemini_api_key),
        "ollama_base_url": settings.ollama_base_url,
        "ollama_model": settings.ollama_model,
        "ollama_enabled": settings.ollama_enabled,
        "max_context_tokens": settings.max_context_tokens,
        "max_response_tokens": settings.max_response_tokens,
        "verified_models": VERIFIED_NVIDIA_MODELS,
        "preferences": preferences,
    }


@router.get("/api/settings/models")
async def get_models(
    provider: str = "nvidia",
    _current_user: User = Depends(get_current_user),
):
    models = await ai_gateway.list_models(provider=provider)
    return {"provider": provider, "models": models}


@router.put("/api/settings/provider")
def update_provider_settings(
    payload: ProviderSettingsUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    env_updates: dict[str, str] = {}
    if payload.nvidia_base_url is not None:
        env_updates["NVIDIA_BASE_URL"] = payload.nvidia_base_url.strip()
    if payload.nvidia_api_key is not None and payload.nvidia_api_key.strip():
        # Stored strictly in .env, never in the settings table or returned in responses
        env_updates["NVIDIA_API_KEY"] = payload.nvidia_api_key.strip()
    if payload.nvidia_model is not None:
        env_updates["NVIDIA_MODEL"] = payload.nvidia_model.strip()
    if payload.gemini_api_key is not None and payload.gemini_api_key.strip():
        env_updates["GEMINI_API_KEY"] = payload.gemini_api_key.strip()
    if payload.ollama_base_url is not None:
        env_updates["OLLAMA_BASE_URL"] = payload.ollama_base_url.strip()
    if payload.ollama_model is not None:
        env_updates["OLLAMA_MODEL"] = payload.ollama_model.strip()
    if payload.ollama_enabled is not None:
        env_updates["OLLAMA_ENABLED"] = "true" if payload.ollama_enabled else "false"
    if payload.max_context_tokens is not None:
        env_updates["MAX_CONTEXT_TOKENS"] = str(payload.max_context_tokens)
    if payload.max_response_tokens is not None:
        env_updates["MAX_RESPONSE_TOKENS"] = str(payload.max_response_tokens)

    settings = update_env_values(env_updates) if env_updates else get_settings()

    if payload.preferences is not None:
        row = (
            db.query(Setting)
            .filter(Setting.user_id == current_user.id, Setting.key == "preferences")
            .first()
        )
        if row:
            row.value_json = json.dumps(payload.preferences)
        else:
            db.add(
                Setting(
                    user_id=current_user.id,
                    key="preferences",
                    value_json=json.dumps(payload.preferences),
                )
            )
        db.commit()

    return {
        "updated": True,
        "nvidia_base_url": settings.nvidia_base_url,
        "has_nvidia_api_key": bool(settings.nvidia_api_key),
        "nvidia_api_key_masked": mask_secret(settings.nvidia_api_key),
        "nvidia_model": settings.nvidia_model,
        "has_gemini_api_key": bool(settings.gemini_api_key),
        "gemini_api_key_masked": mask_secret(settings.gemini_api_key),
        "ollama_base_url": settings.ollama_base_url,
        "ollama_model": settings.ollama_model,
        "ollama_enabled": settings.ollama_enabled,
    }


@router.post("/api/settings/test-provider")
async def test_provider(
    payload: ProviderTestRequest,
    _current_user: User = Depends(get_current_user),
):
    if payload.provider == "gemini":
        import httpx

        s = get_settings()
        if not s.gemini_api_key:
            return {"ok": False, "message": "Please enter and save your Gemini API key first."}
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
                headers={"Content-Type": "application/json", "x-goog-api-key": s.gemini_api_key},
                json={"contents": [{"parts": [{"text": "Reply with: Connected"}]}]},
            )
        if resp.status_code in (401, 403):
            return {"ok": False, "message": "Gemini authentication failed (401/403). Please verify your Gemini API key."}
        if resp.status_code == 429:
            return {"ok": False, "message": "Gemini API key is valid, but quota/rate limit (429) was exceeded."}
        if resp.status_code >= 400:
            return {"ok": False, "message": f"Gemini returned HTTP {resp.status_code}: {resp.text[:160]}"}
        data = resp.json()
        txt = (
            ((data.get("candidates") or [{}])[0].get("content") or {}).get("parts") or [{}]
        )[0].get("text", "Connected")
        return {"ok": True, "message": "Gemini API key connected!", "sample_reply": str(txt).strip()[:80]}

    return await ai_gateway.test_connection(provider=payload.provider, model=payload.model)
