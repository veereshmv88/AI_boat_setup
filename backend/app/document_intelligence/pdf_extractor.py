"""PDF page-by-page text, table (pdfplumber), embedded image, and scanned-page extraction."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import List, Optional

import pdfplumber
import pymupdf as fitz
from fastapi import HTTPException, status

from app.core.config import get_settings
from app.document_intelligence.image_extractor import process_image_file
from app.document_intelligence.ocr_engine import run_ocr_on_image


@dataclass
class ExtractedEmbeddedImage:
    page_number: int
    image_path: Path
    mime_type: str
    width: int
    height: int
    ocr_text: str
    ocr_confidence: Optional[float]
    bounding_boxes: list
    is_blurry: bool


@dataclass
class ExtractedPDFPage:
    page_number: int
    extracted_text: str
    ocr_text: str
    ocr_confidence: Optional[float]
    tables: List[List[List[str]]] = field(default_factory=list)
    has_images: bool = False
    is_scanned: bool = False
    needs_vision: bool = False
    rendered_image_path: Optional[Path] = None
    embedded_images: List[ExtractedEmbeddedImage] = field(default_factory=list)


@dataclass
class ExtractedPDFResult:
    page_count: int
    pages: List[ExtractedPDFPage]
    avg_ocr_confidence: Optional[float]


def _extract_tables_per_page(pdf_path: Path) -> dict[int, List[List[List[str]]]]:
    tables_by_page: dict[int, List[List[List[str]]]] = {}
    try:
        with pdfplumber.open(str(pdf_path)) as pdf:
            for idx, page in enumerate(pdf.pages, start=1):
                raw_tables = page.extract_tables() or []
                cleaned_tables: List[List[List[str]]] = []
                for tbl in raw_tables:
                    rows: List[List[str]] = []
                    for row in tbl or []:
                        cells = [str(c).strip() if c is not None else "" for c in row]
                        if any(cells):
                            rows.append(cells)
                    if rows:
                        cleaned_tables.append(rows)
                if cleaned_tables:
                    tables_by_page[idx] = cleaned_tables
    except Exception:
        pass
    return tables_by_page


def extract_pdf_document(pdf_path: Path, assets_dir: Path) -> ExtractedPDFResult:
    """Validate and extract text, tables, embedded images, and scanned-page OCR from a PDF."""
    settings = get_settings()
    assets_dir.mkdir(parents=True, exist_ok=True)

    try:
        doc = fitz.open(str(pdf_path))
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Unreadable or corrupted PDF file: {exc}",
        ) from exc

    with doc:
        page_count = len(doc)
        if page_count == 0:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="PDF contains 0 pages.",
            )
        if page_count > settings.max_pdf_pages:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"PDF has {page_count} pages, exceeding the {settings.max_pdf_pages}-page limit.",
            )

        tables_by_page = _extract_tables_per_page(pdf_path)
        extracted_pages: List[ExtractedPDFPage] = []
        ocr_confs: List[float] = []

        # Process in batches of 10 pages to keep memory bounded
        for page_idx in range(page_count):
            page = doc[page_idx]
            page_num = page_idx + 1
            text = (page.get_text("text", sort=True) or "").strip()
            img_infos = page.get_images(full=True) or []
            drawings = page.get_drawings() or []
            has_images = len(img_infos) > 0
            is_scanned = len(text) < 40

            embedded_list: List[ExtractedEmbeddedImage] = []
            for img_i, info in enumerate(img_infos[:8], start=1):
                xref = info[0]
                try:
                    base_img = doc.extract_image(xref)
                    img_bytes = base_img.get("image")
                    img_ext = (base_img.get("ext") or "png").lower()
                    if img_ext not in ("png", "jpg", "jpeg"):
                        img_ext = "png"
                    if not img_bytes:
                        continue
                    out_img = assets_dir / f"page_{page_num}_img_{img_i}.{img_ext}"
                    out_img.write_bytes(img_bytes)
                    mime = "image/png" if img_ext == "png" else "image/jpeg"
                    proc = process_image_file(out_img, mime, assets_dir)
                    if proc.width >= 32 and proc.height >= 32:
                        if proc.ocr_result.confidence is not None:
                            ocr_confs.append(proc.ocr_result.confidence)
                        embedded_list.append(
                            ExtractedEmbeddedImage(
                                page_number=page_num,
                                image_path=out_img,
                                mime_type=mime,
                                width=proc.width,
                                height=proc.height,
                                ocr_text=proc.ocr_result.text,
                                ocr_confidence=proc.ocr_result.confidence,
                                bounding_boxes=proc.ocr_result.bounding_boxes,
                                is_blurry=proc.is_blurry,
                            )
                        )
                except Exception:
                    continue

            ocr_text = ""
            ocr_conf: Optional[float] = None
            rendered_path: Optional[Path] = None
            # Detect pages needing vision: scanned pages, pages with embedded images, or vector charts/diagrams
            needs_vision = is_scanned or len(embedded_list) > 0 or len(drawings) >= 12

            # Render at controlled 150 DPI only for scanned pages or visual pages
            if is_scanned or needs_vision:
                pix = page.get_pixmap(dpi=150)
                rendered_path = assets_dir / f"page_{page_num}_render.png"
                pix.save(str(rendered_path))

            if is_scanned and rendered_path is not None:
                ocr_res = run_ocr_on_image(rendered_path)
                ocr_text = ocr_res.text
                ocr_conf = ocr_res.confidence
                if ocr_conf is not None:
                    ocr_confs.append(ocr_conf)

            extracted_pages.append(
                ExtractedPDFPage(
                    page_number=page_num,
                    extracted_text=text,
                    ocr_text=ocr_text,
                    ocr_confidence=ocr_conf,
                    tables=tables_by_page.get(page_num, []),
                    has_images=has_images or len(embedded_list) > 0,
                    is_scanned=is_scanned,
                    needs_vision=needs_vision,
                    rendered_image_path=rendered_path,
                    embedded_images=embedded_list,
                )
            )

        avg_conf = round(sum(ocr_confs) / len(ocr_confs), 2) if ocr_confs else None
        return ExtractedPDFResult(
            page_count=page_count,
            pages=extracted_pages,
            avg_ocr_confidence=avg_conf,
        )
