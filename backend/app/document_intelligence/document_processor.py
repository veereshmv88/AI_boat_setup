"""Orchestrates multimodal document validation, extraction, OCR, vision analysis, and FTS5 indexing."""

from __future__ import annotations

import asyncio
import json
import uuid
from pathlib import Path
from typing import List

from sqlalchemy.orm import Session

from app.core.config import DOCUMENTS_DIR
from app.core.logging import logger
from app.database.session import SessionLocal
from app.document_intelligence.document_chunker import (
    ChunkItem,
    chunk_paragraphs,
    format_table_markdown,
)
from app.document_intelligence.document_repository import (
    clear_document_children,
    clone_cached_processing,
    find_cached_document_by_hash,
    get_document_assets_dir,
    index_chunks_in_fts,
    update_document_status,
)
from app.document_intelligence.file_validator import (
    IMAGE_EXTENSIONS,
    compute_sha256,
    validate_upload_bytes,
)
from app.document_intelligence.image_extractor import process_image_file
from app.document_intelligence.pdf_extractor import extract_pdf_document
from app.document_intelligence.vision_analyzer import analyze_visual_asset
from app.models.entities import Document, DocumentChunk, DocumentImage, DocumentPage
from app.services.documents import extract_text_from_file

_VISION_SEMAPHORE = asyncio.Semaphore(2)


def create_pending_document(
    db: Session,
    project_id: int,
    original_filename: str,
    content_type: str,
    raw_bytes: bytes,
) -> Document:
    """Validate signature/size and store original file in authorized data/documents/{project_id}."""
    safe_name, ext, norm_mime = validate_upload_bytes(original_filename, content_type, raw_bytes)
    file_hash = compute_sha256(raw_bytes)

    proj_dir = DOCUMENTS_DIR / str(project_id)
    proj_dir.mkdir(parents=True, exist_ok=True)
    stored_name = f"{uuid.uuid4().hex}{ext}"
    dest = proj_dir / stored_name
    dest.write_bytes(raw_bytes)

    doc = Document(
        project_id=project_id,
        filename=stored_name,
        original_filename=safe_name,
        content_type=norm_mime,
        file_size=len(raw_bytes),
        file_path=str(dest),
        file_hash=file_hash,
        page_count=1,
        processing_status="uploading",
    )
    db.add(doc)
    db.commit()
    db.refresh(doc)
    return doc


async def process_document_pipeline(
    db: Session,
    doc: Document,
    user_id: int,
    force_reprocess: bool = False,
) -> Document:
    """Run full multimodal extraction, OCR, vision analysis, and FTS5 indexing on a Document."""
    try:
        update_document_status(db, doc, "validating")

        if not force_reprocess and doc.file_hash:
            cached = find_cached_document_by_hash(
                db, doc.project_id, doc.file_hash, exclude_doc_id=doc.id
            )
            if cached:
                clone_cached_processing(db, doc, cached)
                return doc

        clear_document_children(db, doc.id)
        file_path = Path(doc.file_path)
        ext = file_path.suffix.lower()
        assets_dir = get_document_assets_dir(doc.project_id, doc.id)

        all_chunks: List[ChunkItem] = []
        chunk_idx = 0
        combined_texts: List[str] = []
        vision_warnings: List[str] = []

        if ext == ".pdf":
            update_document_status(db, doc, "extracting_text")
            pdf_res = extract_pdf_document(file_path, assets_dir)
            doc.page_count = pdf_res.page_count
            doc.ocr_confidence = pdf_res.avg_ocr_confidence

            if any(p.is_scanned for p in pdf_res.pages):
                update_document_status(db, doc, "running_ocr")

            # Run vision analysis on relevant pages (limit to 6 most visual pages per PDF for performance)
            visual_pages = [p for p in pdf_res.pages if p.needs_vision and p.rendered_image_path][:6]
            if visual_pages:
                update_document_status(db, doc, "analysing_images")

            page_vision_map: dict[int, str] = {}
            for p in visual_pages:
                async with _VISION_SEMAPHORE:
                    desc, warn = await analyze_visual_asset(
                        db=db,
                        user_id=user_id,
                        project_id=doc.project_id,
                        image_path=p.rendered_image_path,
                        mime_type="image/png",
                        ocr_text=p.ocr_text or p.extracted_text,
                        context_label=f"PDF page {p.page_number} of {doc.original_filename}",
                    )
                    if desc:
                        page_vision_map[p.page_number] = desc
                    if warn:
                        vision_warnings.append(f"Page {p.page_number}: {warn}")

            update_document_status(db, doc, "indexing")
            for p in pdf_res.pages:
                v_desc = page_vision_map.get(p.page_number, "")
                db.add(
                    DocumentPage(
                        document_id=doc.id,
                        project_id=doc.project_id,
                        page_number=p.page_number,
                        extracted_text=p.extracted_text,
                        ocr_text=p.ocr_text,
                        ocr_confidence=p.ocr_confidence,
                        tables_json=json.dumps(p.tables),
                        has_images=p.has_images,
                        is_scanned=p.is_scanned,
                        needs_vision=p.needs_vision,
                        vision_description=v_desc,
                        rendered_image_path=str(p.rendered_image_path) if p.rendered_image_path else None,
                    )
                )

                for emb in p.embedded_images:
                    emb_desc = ""
                    if not p.rendered_image_path:
                        async with _VISION_SEMAPHORE:
                            emb_desc, _ = await analyze_visual_asset(
                                db=db,
                                user_id=user_id,
                                project_id=doc.project_id,
                                image_path=emb.image_path,
                                mime_type=emb.mime_type,
                                ocr_text=emb.ocr_text,
                                context_label=f"embedded image on page {p.page_number}",
                                is_blurry=emb.is_blurry,
                            )
                    db.add(
                        DocumentImage(
                            document_id=doc.id,
                            project_id=doc.project_id,
                            page_number=emb.page_number,
                            image_path=str(emb.image_path),
                            mime_type=emb.mime_type,
                            width=emb.width,
                            height=emb.height,
                            ocr_text=emb.ocr_text,
                            ocr_confidence=emb.ocr_confidence,
                            bounding_boxes_json=json.dumps(emb.bounding_boxes),
                            vision_description=emb_desc or v_desc,
                            is_blurry=emb.is_blurry,
                        )
                    )

                if p.extracted_text:
                    combined_texts.append(f"[Page {p.page_number}]\n{p.extracted_text}")
                    new_c = chunk_paragraphs(p.extracted_text, p.page_number, "text", chunk_idx)
                    all_chunks.extend(new_c)
                    chunk_idx += len(new_c)
                if p.ocr_text:
                    combined_texts.append(f"[Page {p.page_number} OCR]\n{p.ocr_text}")
                    new_c = chunk_paragraphs(p.ocr_text, p.page_number, "ocr", chunk_idx)
                    all_chunks.extend(new_c)
                    chunk_idx += len(new_c)
                for tbl in p.tables:
                    md_tbl = format_table_markdown(tbl)
                    if md_tbl:
                        combined_texts.append(f"[Page {p.page_number} Table]\n{md_tbl}")
                        all_chunks.append(
                            ChunkItem(
                                page_number=p.page_number,
                                chunk_index=chunk_idx,
                                chunk_type="table",
                                content=md_tbl,
                                token_estimate=max(1, len(md_tbl) // 4),
                            )
                        )
                        chunk_idx += 1
                if v_desc:
                    combined_texts.append(f"[Page {p.page_number} Visual Analysis]\n{v_desc}")
                    new_c = chunk_paragraphs(v_desc, p.page_number, "vision", chunk_idx)
                    all_chunks.extend(new_c)
                    chunk_idx += len(new_c)

        elif ext in IMAGE_EXTENSIONS:
            update_document_status(db, doc, "running_ocr")
            img_info = process_image_file(file_path, doc.content_type, assets_dir)
            doc.page_count = 1
            doc.ocr_confidence = img_info.ocr_result.confidence
            if img_info.ocr_result.warning:
                vision_warnings.append(img_info.ocr_result.warning)

            update_document_status(db, doc, "analysing_images")
            async with _VISION_SEMAPHORE:
                v_desc, v_warn = await analyze_visual_asset(
                    db=db,
                    user_id=user_id,
                    project_id=doc.project_id,
                    image_path=file_path,
                    mime_type=img_info.mime_type,
                    ocr_text=img_info.ocr_result.text,
                    context_label=f"image {doc.original_filename}",
                    is_blurry=img_info.is_blurry,
                )
            if v_warn:
                vision_warnings.append(v_warn)

            update_document_status(db, doc, "indexing")
            db.add(
                DocumentPage(
                    document_id=doc.id,
                    project_id=doc.project_id,
                    page_number=1,
                    extracted_text="",
                    ocr_text=img_info.ocr_result.text,
                    ocr_confidence=img_info.ocr_result.confidence,
                    tables_json="[]",
                    has_images=True,
                    is_scanned=True,
                    needs_vision=True,
                    vision_description=v_desc,
                    rendered_image_path=str(file_path),
                )
            )
            db.add(
                DocumentImage(
                    document_id=doc.id,
                    project_id=doc.project_id,
                    page_number=1,
                    image_path=str(file_path),
                    mime_type=img_info.mime_type,
                    width=img_info.width,
                    height=img_info.height,
                    ocr_text=img_info.ocr_result.text,
                    ocr_confidence=img_info.ocr_result.confidence,
                    bounding_boxes_json=json.dumps(img_info.ocr_result.bounding_boxes),
                    vision_description=v_desc,
                    is_blurry=img_info.is_blurry,
                )
            )

            if img_info.ocr_result.text:
                combined_texts.append(f"[Image OCR]\n{img_info.ocr_result.text}")
                new_c = chunk_paragraphs(img_info.ocr_result.text, 1, "ocr", chunk_idx)
                all_chunks.extend(new_c)
                chunk_idx += len(new_c)
            if v_desc:
                combined_texts.append(f"[Image Vision Analysis]\n{v_desc}")
                new_c = chunk_paragraphs(v_desc, 1, "vision", chunk_idx)
                all_chunks.extend(new_c)
                chunk_idx += len(new_c)

        else:
            # DOCX, PPTX, XLSX, TXT, MD, code files
            update_document_status(db, doc, "extracting_text")
            extracted, _ = extract_text_from_file(file_path)
            doc.page_count = 1
            update_document_status(db, doc, "indexing")
            if extracted:
                combined_texts.append(extracted)
                new_c = chunk_paragraphs(extracted, 1, "text", chunk_idx)
                all_chunks.extend(new_c)

        full_text = "\n\n".join(combined_texts)
        doc.extracted_text = full_text
        doc.chunks_json = json.dumps([c.content for c in all_chunks])
        doc.summary = full_text[:450] if full_text else (vision_warnings[0] if vision_warnings else "")
        doc.metadata_json = json.dumps({"warnings": vision_warnings})
        doc.processing_status = "completed"
        doc.processing_error = "; ".join(vision_warnings) if vision_warnings else None

        db_chunks: List[DocumentChunk] = []
        for ch in all_chunks:
            dc = DocumentChunk(
                document_id=doc.id,
                project_id=doc.project_id,
                page_number=ch.page_number,
                chunk_index=ch.chunk_index,
                chunk_type=ch.chunk_type,
                content=ch.content,
                token_estimate=ch.token_estimate,
            )
            db.add(dc)
            db_chunks.append(dc)

        db.commit()
        for dc in db_chunks:
            db.refresh(dc)
        index_chunks_in_fts(db, doc, db_chunks)
        db.refresh(doc)
        return doc

    except Exception as exc:
        logger.warning("Document processing failed for doc_id=%s: %s", doc.id, exc)
        doc.processing_status = "failed"
        doc.processing_error = str(getattr(exc, "detail", exc))[:500]
        db.commit()
        db.refresh(doc)
        return doc


async def run_background_document_processing(doc_id: int, user_id: int, force_reprocess: bool = False) -> None:
    """Background task runner with its own DB session."""
    db = SessionLocal()
    try:
        doc = db.query(Document).filter(Document.id == doc_id).first()
        if doc:
            await process_document_pipeline(db, doc, user_id, force_reprocess=force_reprocess)
    finally:
        db.close()
