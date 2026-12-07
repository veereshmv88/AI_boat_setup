"""Strict file extension, MIME type, magic-byte signature, and filename validation."""

from __future__ import annotations

import hashlib
import re
from pathlib import Path
from typing import Tuple

from fastapi import HTTPException, status

from app.core.config import get_settings

ALLOWED_DOC_EXTENSIONS = {
    ".pdf",
    ".png",
    ".jpg",
    ".jpeg",
    ".docx",
    ".pptx",
    ".xlsx",
    ".xlsm",
    ".txt",
    ".md",
    ".markdown",
    ".json",
    ".yaml",
    ".yml",
    ".csv",
    ".py",
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".sql",
}

IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg"}

EXPECTED_MIME_MAP = {
    ".pdf": {"application/pdf", "application/x-pdf", "application/octet-stream"},
    ".png": {"image/png", "application/octet-stream"},
    ".jpg": {"image/jpeg", "image/jpg", "application/octet-stream"},
    ".jpeg": {"image/jpeg", "image/jpg", "application/octet-stream"},
}


def sanitize_filename(filename: str) -> str:
    """Prevent path traversal and unsafe characters in uploaded filenames."""
    base = Path(filename or "upload").name
    cleaned = re.sub(r"[^A-Za-z0-9._ -]", "_", base).strip(" .")
    return cleaned or "document"


def compute_sha256(raw_bytes: bytes) -> str:
    return hashlib.sha256(raw_bytes).hexdigest()


def validate_upload_bytes(
    filename: str,
    content_type: str,
    raw_bytes: bytes,
) -> Tuple[str, str, str]:
    """Validate size, extension, MIME type, and magic-byte signature. Returns (safe_name, ext, mime)."""
    settings = get_settings()
    max_bytes = settings.max_upload_mb * 1024 * 1024

    if not raw_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file is empty.",
        )

    if len(raw_bytes) > max_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"File exceeds {settings.max_upload_mb} MB upload limit.",
        )

    safe_name = sanitize_filename(filename)
    ext = Path(safe_name).suffix.lower()
    if ext not in ALLOWED_DOC_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail=f"Unsupported file format '{ext or '(none)'}'. Supported: PDF, PNG, JPG, JPEG, DOCX, PPTX, XLSX, TXT, MD, and source files.",
        )

    norm_mime = (content_type or "application/octet-stream").split(";")[0].strip().lower()
    if ext in EXPECTED_MIME_MAP and norm_mime not in EXPECTED_MIME_MAP[ext]:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail=f"MIME type '{norm_mime}' does not match extension '{ext}'.",
        )

    # Magic-byte signature checks for binary formats
    if ext == ".pdf":
        if not raw_bytes[:1024].lstrip().startswith(b"%PDF-"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid PDF file: missing %PDF- header signature.",
            )
        norm_mime = "application/pdf"
    elif ext == ".png":
        if not raw_bytes.startswith(b"\x89PNG\r\n\x1a\n"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid PNG image signature.",
            )
        norm_mime = "image/png"
    elif ext in (".jpg", ".jpeg"):
        if not raw_bytes.startswith(b"\xff\xd8\xff"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid JPEG image signature.",
            )
        norm_mime = "image/jpeg"

    return safe_name, ext, norm_mime
