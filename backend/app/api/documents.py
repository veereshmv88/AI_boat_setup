"""Multimodal Document Intelligence REST endpoints."""

from __future__ import annotations

import json
from pathlib import Path
from typing import List, Optional

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    Form,
    HTTPException,
    UploadFile,
    status,
)
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from app.api.deps import get_owned_project
from app.core.security import get_current_user
from app.database.session import get_db
from app.document_intelligence.document_processor import (
    create_pending_document,
    process_document_pipeline,
    run_background_document_processing,
)
from app.document_intelligence.document_repository import delete_document_and_assets
from app.document_intelligence.document_search import search_project_documents
from app.document_intelligence.schemas import (
    DocumentImageOut,
    DocumentPageOut,
    DocumentSearchHitOut,
    DocumentSearchRequest,
    DocumentStatusOut,
    DocumentSummaryOut,
)
from app.models.entities import Document, DocumentImage, DocumentPage, Project, User

router = APIRouter(prefix="/api/documents", tags=["documents"])


def _get_owned_document(db: Session, document_id: int, user_id: int) -> Document:
    doc = (
        db.query(Document)
        .join(Project)
        .filter(Document.id == document_id, Project.owner_id == user_id)
        .first()
    )
    if not doc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Document not found.")
    return doc


def _to_summary(doc: Document) -> DocumentSummaryOut:
    table_count = 0
    for p in doc.pages:
        try:
            table_count += len(json.loads(p.tables_json or "[]"))
        except Exception:
            pass
    return DocumentSummaryOut(
        id=doc.id,
        project_id=doc.project_id,
        original_filename=doc.original_filename,
        content_type=doc.content_type,
        file_size=doc.file_size,
        page_count=doc.page_count,
        processing_status=doc.processing_status,
        ocr_confidence=doc.ocr_confidence,
        processing_error=doc.processing_error,
        summary=doc.summary,
        chunk_count=len(doc.chunks),
        image_count=len(doc.images),
        table_count=table_count,
        created_at=doc.created_at,
    )


@router.post("/upload", response_model=List[DocumentSummaryOut], status_code=status.HTTP_201_CREATED)
async def upload_documents(
    background_tasks: BackgroundTasks,
    project_id: Optional[int] = Form(default=None),
    background: bool = Form(default=False),
    files: List[UploadFile] = File(...),
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if project_id is not None:
        project = get_owned_project(db, project_id, current_user.id)
    else:
        # Auto-select or create default workspace project for general chat uploads
        project = (
            db.query(Project)
            .filter(Project.owner_id == current_user.id)
            .order_by(Project.updated_at.desc())
            .first()
        )
        if not project:
            project = Project(
                owner_id=current_user.id,
                name="General Documents",
                description="Default project for uploaded documents and images",
            )
            db.add(project)
            db.commit()
            db.refresh(project)

    results: List[DocumentSummaryOut] = []
    for f in files:
        raw = await f.read()
        doc = create_pending_document(
            db=db,
            project_id=project.id,
            original_filename=f.filename or "upload",
            content_type=f.content_type or "application/octet-stream",
            raw_bytes=raw,
        )
        # Use background processing when requested or for large PDFs (> 2 MB)
        if background or (doc.content_type == "application/pdf" and doc.file_size > 2_000_000):
            background_tasks.add_task(run_background_document_processing, doc.id, current_user.id, False)
        else:
            await process_document_pipeline(db, doc, current_user.id, force_reprocess=False)
        results.append(_to_summary(doc))

    return results


@router.get("", response_model=List[DocumentSummaryOut])
def list_documents(
    project_id: Optional[int] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    q = db.query(Document).join(Project).filter(Project.owner_id == current_user.id)
    if project_id is not None:
        q = q.filter(Document.project_id == project_id)
    docs = q.order_by(Document.created_at.desc()).all()
    return [_to_summary(d) for d in docs]


@router.get("/{document_id}", response_model=DocumentSummaryOut)
def get_document(
    document_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = _get_owned_document(db, document_id, current_user.id)
    return _to_summary(doc)


@router.get("/{document_id}/status", response_model=DocumentStatusOut)
def get_document_status(
    document_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = _get_owned_document(db, document_id, current_user.id)
    return DocumentStatusOut(
        id=doc.id,
        project_id=doc.project_id,
        original_filename=doc.original_filename,
        processing_status=doc.processing_status,
        page_count=doc.page_count,
        ocr_confidence=doc.ocr_confidence,
        processing_error=doc.processing_error,
    )


@router.get("/{document_id}/pages", response_model=List[DocumentPageOut])
def get_document_pages(
    document_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = _get_owned_document(db, document_id, current_user.id)
    pages = (
        db.query(DocumentPage)
        .filter(DocumentPage.document_id == doc.id)
        .order_by(DocumentPage.page_number.asc())
        .all()
    )
    return [
        DocumentPageOut(
            id=p.id,
            document_id=p.document_id,
            page_number=p.page_number,
            extracted_text=p.extracted_text,
            ocr_text=p.ocr_text,
            ocr_confidence=p.ocr_confidence,
            tables=json.loads(p.tables_json or "[]"),
            has_images=p.has_images,
            is_scanned=p.is_scanned,
            needs_vision=p.needs_vision,
            vision_description=p.vision_description,
        )
        for p in pages
    ]


@router.get("/{document_id}/images", response_model=List[DocumentImageOut])
def get_document_images(
    document_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = _get_owned_document(db, document_id, current_user.id)
    imgs = (
        db.query(DocumentImage)
        .filter(DocumentImage.document_id == doc.id)
        .order_by(DocumentImage.page_number.asc(), DocumentImage.id.asc())
        .all()
    )
    return [
        DocumentImageOut(
            id=im.id,
            document_id=im.document_id,
            page_number=im.page_number,
            mime_type=im.mime_type,
            width=im.width,
            height=im.height,
            ocr_text=im.ocr_text,
            ocr_confidence=im.ocr_confidence,
            bounding_boxes=json.loads(im.bounding_boxes_json or "[]"),
            vision_description=im.vision_description,
            is_blurry=im.is_blurry,
            preview_url=f"/api/documents/{doc.id}/images/{im.id}/file",
        )
        for im in imgs
    ]


@router.get("/{document_id}/images/{image_id}/file")
def get_document_image_file(
    document_id: int,
    image_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = _get_owned_document(db, document_id, current_user.id)
    im = (
        db.query(DocumentImage)
        .filter(DocumentImage.id == image_id, DocumentImage.document_id == doc.id)
        .first()
    )
    if not im or not Path(im.image_path).exists():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Image asset not found.")
    return FileResponse(path=im.image_path, media_type=im.mime_type)


@router.post("/{document_id}/reprocess", response_model=DocumentSummaryOut)
async def reprocess_document(
    document_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = _get_owned_document(db, document_id, current_user.id)
    await process_document_pipeline(db, doc, current_user.id, force_reprocess=True)
    return _to_summary(doc)


@router.delete("/{document_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_document(
    document_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    doc = _get_owned_document(db, document_id, current_user.id)
    delete_document_and_assets(db, doc)
    return None


@router.post("/search", response_model=List[DocumentSearchHitOut])
def search_documents(
    payload: DocumentSearchRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    get_owned_project(db, payload.project_id, current_user.id)
    hits = search_project_documents(
        db=db,
        project_id=payload.project_id,
        query=payload.query,
        document_ids=payload.document_ids,
        limit=payload.limit,
    )
    return [DocumentSearchHitOut(**h) for h in hits]
