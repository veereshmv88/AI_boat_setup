"""Repository for structured documents, pages, images, chunks, FTS5 sync, and cleanup."""

from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import List, Optional

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.core.config import DOCUMENTS_DIR
from app.database.session import ensure_fts5_table
from app.models.entities import Document, DocumentChunk, DocumentImage, DocumentPage


def get_document_assets_dir(project_id: int, document_id: int) -> Path:
    d = DOCUMENTS_DIR / str(project_id) / "assets" / str(document_id)
    d.mkdir(parents=True, exist_ok=True)
    return d


def clear_document_children(db: Session, document_id: int) -> None:
    """Remove pages, images, chunks, and FTS5 entries prior to reprocessing or deletion."""
    ensure_fts5_table(db.get_bind())
    db.execute(
        text("DELETE FROM document_chunks_fts WHERE document_id = :did"),
        {"did": str(document_id)},
    )
    db.query(DocumentChunk).filter(DocumentChunk.document_id == document_id).delete()
    db.query(DocumentImage).filter(DocumentImage.document_id == document_id).delete()
    db.query(DocumentPage).filter(DocumentPage.document_id == document_id).delete()
    db.commit()


def index_chunks_in_fts(db: Session, doc: Document, chunks: List[DocumentChunk]) -> None:
    """Insert persisted DocumentChunk rows into SQLite FTS5 index."""
    if not chunks:
        return
    ensure_fts5_table(db.get_bind())
    for c in chunks:
        db.execute(
            text(
                """
                INSERT INTO document_chunks_fts
                    (chunk_id, document_id, project_id, page_number, chunk_type, filename, content)
                VALUES
                    (:cid, :did, :pid, :pnum, :ctype, :fname, :content)
                """
            ),
            {
                "cid": str(c.id),
                "did": str(doc.id),
                "pid": str(doc.project_id),
                "pnum": str(c.page_number) if c.page_number is not None else "",
                "ctype": c.chunk_type,
                "fname": doc.original_filename,
                "content": c.content,
            },
        )
    db.commit()


def find_cached_document_by_hash(
    db: Session,
    project_id: int,
    file_hash: str,
    exclude_doc_id: Optional[int] = None,
) -> Optional[Document]:
    """Return an already-completed document in the same project with the same SHA-256 hash."""
    q = db.query(Document).filter(
        Document.project_id == project_id,
        Document.file_hash == file_hash,
        Document.processing_status == "completed",
    )
    if exclude_doc_id is not None:
        q = q.filter(Document.id != exclude_doc_id)
    return q.first()


def delete_document_and_assets(db: Session, doc: Document) -> None:
    """Clean up original file, extracted images/assets, FTS5 entries, and DB metadata."""
    project_id = doc.project_id
    doc_id = doc.id
    file_path = Path(doc.file_path)

    clear_document_children(db, doc_id)
    db.delete(doc)
    db.commit()

    if file_path.exists() and file_path.is_file():
        try:
            file_path.unlink()
        except OSError:
            pass

    assets_dir = DOCUMENTS_DIR / str(project_id) / "assets" / str(doc_id)
    if assets_dir.exists() and assets_dir.is_dir():
        shutil.rmtree(assets_dir, ignore_errors=True)


def update_document_status(
    db: Session,
    doc: Document,
    status_value: str,
    error_message: Optional[str] = None,
) -> None:
    doc.processing_status = status_value
    if error_message is not None:
        doc.processing_error = error_message
    db.commit()
    db.refresh(doc)


def clone_cached_processing(db: Session, target: Document, cached: Document) -> None:
    """Reuse extracted pages, images, and chunks from an identical cached document in the same project."""
    clear_document_children(db, target.id)
    target.page_count = cached.page_count
    target.extracted_text = cached.extracted_text
    target.chunks_json = cached.chunks_json
    target.summary = cached.summary
    target.ocr_confidence = cached.ocr_confidence
    target.metadata_json = json.dumps({"cached_from_document_id": cached.id})

    for p in cached.pages:
        db.add(
            DocumentPage(
                document_id=target.id,
                project_id=target.project_id,
                page_number=p.page_number,
                extracted_text=p.extracted_text,
                ocr_text=p.ocr_text,
                ocr_confidence=p.ocr_confidence,
                tables_json=p.tables_json,
                has_images=p.has_images,
                is_scanned=p.is_scanned,
                needs_vision=p.needs_vision,
                vision_description=p.vision_description,
                rendered_image_path=p.rendered_image_path,
            )
        )

    for im in cached.images:
        db.add(
            DocumentImage(
                document_id=target.id,
                project_id=target.project_id,
                page_number=im.page_number,
                image_path=im.image_path,
                mime_type=im.mime_type,
                width=im.width,
                height=im.height,
                ocr_text=im.ocr_text,
                ocr_confidence=im.ocr_confidence,
                bounding_boxes_json=im.bounding_boxes_json,
                vision_description=im.vision_description,
                is_blurry=im.is_blurry,
            )
        )

    new_chunks: List[DocumentChunk] = []
    for c in cached.chunks:
        nc = DocumentChunk(
            document_id=target.id,
            project_id=target.project_id,
            page_number=c.page_number,
            chunk_index=c.chunk_index,
            chunk_type=c.chunk_type,
            content=c.content,
            token_estimate=c.token_estimate,
        )
        db.add(nc)
        new_chunks.append(nc)

    target.processing_status = "completed"
    target.processing_error = None
    db.commit()
    for nc in new_chunks:
        db.refresh(nc)
    index_chunks_in_fts(db, target, new_chunks)
