"""Image validation, EXIF orientation correction, blur detection, and OCR preprocessing."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from PIL import Image, ImageEnhance, ImageFilter, ImageOps, ImageStat

from app.document_intelligence.ocr_engine import OCRResult, run_ocr_on_image


@dataclass
class ProcessedImageInfo:
    width: int
    height: int
    mime_type: str
    is_blurry: bool
    blur_score: float
    ocr_result: OCRResult
    preprocessed_path: Optional[Path] = None


def _compute_edge_sharpness(gray_img: Image.Image) -> float:
    """Estimate image sharpness via edge-filtered pixel variance (excluding 2px image border)."""
    edges = gray_img.filter(ImageFilter.FIND_EDGES)
    w, h = edges.size
    if w > 6 and h > 6:
        edges = edges.crop((2, 2, w - 2, h - 2))
    stat = ImageStat.Stat(edges)
    return float(stat.stddev[0]) if stat.stddev else 0.0


def process_image_file(image_path: Path, mime_type: str, work_dir: Path) -> ProcessedImageInfo:
    """Validate dimensions, fix EXIF orientation, check blur, and extract OCR text."""
    with Image.open(image_path) as raw_img:
        raw_img.verify()

    with Image.open(image_path) as img:
        oriented = ImageOps.exif_transpose(img)
        if oriented.mode not in ("RGB", "L"):
            oriented = oriented.convert("RGB")
        width, height = oriented.size
        if width < 8 or height < 8:
            raise ValueError(f"Image dimensions too small ({width}x{height}).")

        # Save orientation-corrected copy if transposed
        if oriented.size != img.size or getattr(img, "getexif", lambda: {})():
            oriented.save(image_path)

        gray = oriented.convert("L")
        sharpness = _compute_edge_sharpness(gray)
        # Very low edge variance indicates a blank or severely blurry image
        is_blurry = sharpness < 3.5

        ocr_res = run_ocr_on_image(image_path)

        # If initial OCR is sparse or low-confidence on a non-blank image, try contrast-enhanced pass
        if (not ocr_res.text or (ocr_res.confidence is not None and ocr_res.confidence < 60.0)) and not is_blurry:
            enhanced = ImageEnhance.Contrast(gray).enhance(1.6)
            prep_path = work_dir / f"prep_{image_path.stem}.png"
            enhanced.save(prep_path)
            retry_res = run_ocr_on_image(prep_path)
            if len(retry_res.text) > len(ocr_res.text) or (
                (retry_res.confidence or 0) > (ocr_res.confidence or 0)
            ):
                ocr_res = retry_res

        if is_blurry and not ocr_res.text:
            ocr_res.warning = (
                "Image appears blurry or low-contrast (sharpness score "
                f"{sharpness:.2f}); text could not be reliably recognized."
            )

        return ProcessedImageInfo(
            width=width,
            height=height,
            mime_type=mime_type,
            is_blurry=is_blurry,
            blur_score=round(sharpness, 2),
            ocr_result=ocr_res,
        )
