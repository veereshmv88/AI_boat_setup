"""Pydantic schemas for Multimodal Document Intelligence endpoints."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field


class DocumentSummaryOut(BaseModel):
    id: int
    project_id: int
    original_filename: str
    content_type: str
    file_size: int
    page_count: int
    processing_status: str
    ocr_confidence: Optional[float] = None
    processing_error: Optional[str] = None
    summary: str = ""
    chunk_count: int = 0
    image_count: int = 0
    table_count: int = 0
    created_at: datetime


class DocumentPageOut(BaseModel):
    id: int
    document_id: int
    page_number: int
    extracted_text: str
    ocr_text: str
    ocr_confidence: Optional[float] = None
    tables: List[List[List[str]]] = Field(default_factory=list)
    has_images: bool
    is_scanned: bool
    needs_vision: bool
    vision_description: str = ""


class DocumentImageOut(BaseModel):
    id: int
    document_id: int
    page_number: Optional[int] = None
    mime_type: str
    width: int
    height: int
    ocr_text: str = ""
    ocr_confidence: Optional[float] = None
    bounding_boxes: List[Dict[str, Any]] = Field(default_factory=list)
    vision_description: str = ""
    is_blurry: bool = False
    preview_url: str


class DocumentStatusOut(BaseModel):
    id: int
    project_id: int
    original_filename: str
    processing_status: str
    page_count: int
    ocr_confidence: Optional[float] = None
    processing_error: Optional[str] = None


class DocumentSearchRequest(BaseModel):
    project_id: int
    query: str = Field(..., min_length=1, max_length=500)
    document_ids: Optional[List[int]] = None
    limit: int = Field(default=8, ge=1, le=30)


class DocumentSearchHitOut(BaseModel):
    chunk_id: int
    document_id: int
    filename: str
    page_number: Optional[int] = None
    chunk_type: str
    content: str
    score: float
