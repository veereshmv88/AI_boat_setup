"""Application configuration and secure environment management."""

from __future__ import annotations

import os
import re
import sys
from functools import lru_cache
from pathlib import Path
from typing import List, Optional

from dotenv import dotenv_values, set_key
from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

IS_FROZEN = bool(getattr(sys, "frozen", False))
BUNDLE_ROOT = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[3]))
REPO_ROOT = (
    Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "Pikachu"
    if IS_FROZEN
    else Path(__file__).resolve().parents[3]
)
ENV_FILE = REPO_ROOT / ".env"
DATA_DIR = REPO_ROOT / "data"
DB_DIR = DATA_DIR / "database"
DOCUMENTS_DIR = DATA_DIR / "documents"
PROJECTS_DIR = DATA_DIR / "projects"
LOGS_DIR = DATA_DIR / "logs"

# Verified against https://integrate.api.nvidia.com/v1/models
VERIFIED_NVIDIA_MODELS: List[dict] = [
    {
        "id": "nvidia/nemotron-3.5-super-vl-120b-a12b",
        "name": "NVIDIA Nemotron 3.5 Super VL 120B A12B",
        "supports_vision": True,
        "supports_reasoning": True,
        "recommended": True,
    },
    {
        "id": "nvidia/nemotron-3-ultra-550b-a55b",
        "name": "NVIDIA Nemotron 3 Ultra 550B A55B",
        "supports_vision": False,
        "supports_reasoning": True,
        "recommended": False,
    },
    {
        "id": "nvidia/nemotron-3.5-lightning-30b-a3b",
        "name": "NVIDIA Nemotron 3.5 Lightning 30B A3B",
        "supports_vision": False,
        "supports_reasoning": True,
        "recommended": False,
    },
    {
        "id": "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
        "name": "NVIDIA Nemotron 3 Nano Omni 30B A3B Reasoning",
        "supports_vision": True,
        "supports_reasoning": True,
        "recommended": False,
    },
    {
        "id": "nvidia/nemotron-3.5-bolt-e4b",
        "name": "NVIDIA Nemotron 3.5 Bolt E4B",
        "supports_vision": False,
        "supports_reasoning": False,
        "recommended": False,
    },
]


class Settings(BaseSettings):
    """Runtime settings loaded from environment and .env."""

    model_config = SettingsConfigDict(
        env_file=str(ENV_FILE) if ENV_FILE.exists() else None,
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = Field(default="Pikachu")
    app_env: str = Field(default="development")
    host: str = Field(default="127.0.0.1")
    port: int = Field(default=8000)
    frontend_url: str = Field(default="http://localhost:3000")

    secret_key: str = Field(default="hackathon-ai-change-me-in-production-env")
    access_token_expire_minutes: int = Field(default=525600)

    database_url: str = Field(default=f"sqlite:///{(DB_DIR / 'hackathon_ai.db').as_posix()}")

    nvidia_base_url: str = Field(default="https://integrate.api.nvidia.com/v1")
    nvidia_api_key: str = Field(default="")
    nvidia_model: str = Field(default="nvidia/nemotron-3.5-super-vl-120b-a12b")
    nvidia_timeout_seconds: int = Field(default=90)
    nvidia_max_retries: int = Field(default=3)
    gemini_api_key: str = Field(default="")

    ollama_base_url: str = Field(default="http://localhost:11434/v1")
    ollama_model: str = Field(default="llama3.2")
    ollama_enabled: bool = Field(default=False)

    max_context_tokens: int = Field(default=64000)
    max_response_tokens: int = Field(default=8192)
    command_timeout_seconds: int = Field(default=45)
    max_output_bytes: int = Field(default=65536)

    max_upload_mb: int = Field(default=25)
    max_pdf_pages: int = Field(default=100)
    nvidia_vision_model: str = Field(default="nvidia/nemotron-3.5-super-vl-120b-a12b")
    tesseract_cmd: str = Field(default="")

    def resolved_database_url(self) -> str:
        """Return a stable SQLAlchemy URL independent of cwd."""
        url = self.database_url
        if url.startswith("sqlite:///") and not url.startswith("sqlite:///:memory:"):
            raw_path = url.replace("sqlite:///", "", 1)
            p = Path(raw_path)
            if not p.is_absolute():
                # Resolve relative to backend/ directory if '../data/...' style
                backend_dir = REPO_ROOT / "backend"
                resolved = (backend_dir / p).resolve()
                return f"sqlite:///{resolved.as_posix()}"
        return url


def ensure_data_directories() -> None:
    """Create local data directories if missing."""
    for d in (DATA_DIR, DB_DIR, DOCUMENTS_DIR, PROJECTS_DIR, LOGS_DIR):
        d.mkdir(parents=True, exist_ok=True)


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached settings instance."""
    ensure_data_directories()
    return Settings()


def reload_settings() -> Settings:
    """Clear settings cache and reload from environment/.env."""
    if ENV_FILE.exists():
        values = dotenv_values(ENV_FILE)
        for k, v in values.items():
            if v is not None:
                os.environ[k] = v
    get_settings.cache_clear()
    return get_settings()


def update_env_values(updates: dict[str, str]) -> Settings:
    """Safely persist selected configuration keys to .env and reload settings."""
    ENV_FILE.parent.mkdir(parents=True, exist_ok=True)
    if not ENV_FILE.exists():
        example = BUNDLE_ROOT / ".env.example"
        if example.exists():
            ENV_FILE.write_text(example.read_text(encoding="utf-8"), encoding="utf-8")
        else:
            ENV_FILE.write_text("", encoding="utf-8")

    for key, value in updates.items():
        set_key(str(ENV_FILE), key, value, quote_mode="never")
        os.environ[key] = value
    return reload_settings()


def mask_secret(secret: Optional[str]) -> str:
    """Return a non-reversible masked representation of an API key."""
    if not secret:
        return ""
    if len(secret) <= 10:
        return "*" * len(secret)
    return f"{secret[:6]}{'*' * 8}{secret[-4:]}"


def scrub_secrets(text: str) -> str:
    """Redact API keys and bearer tokens from logs or tool output."""
    if not text:
        return text
    settings = get_settings()
    cleaned = text
    if settings.nvidia_api_key:
        cleaned = cleaned.replace(settings.nvidia_api_key, "[REDACTED_NVIDIA_KEY]")
    cleaned = re.sub(r"nvapi-[A-Za-z0-9_-]{12,}", "[REDACTED_NVIDIA_KEY]", cleaned)
    cleaned = re.sub(r"(Bearer\s+)[A-Za-z0-9._-]{16,}", r"\1[REDACTED_TOKEN]", cleaned, flags=re.IGNORECASE)
    return cleaned
