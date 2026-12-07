"""OCR Engine supporting PaddleOCR (when installed) and Tesseract v5.5 with bounding boxes."""

from __future__ import annotations

import os
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

import pytesseract
from PIL import Image
from pytesseract import Output

from app.core.config import get_settings

_PADDLE_OCR_INSTANCE = None
_PADDLE_CHECKED = False


def _resolve_tesseract_cmd() -> Optional[str]:
    cfg_cmd = get_settings().tesseract_cmd
    if cfg_cmd and Path(cfg_cmd).exists():
        return cfg_cmd
    which_cmd = shutil.which("tesseract")
    if which_cmd:
        return which_cmd
    default_win = Path(r"C:\Program Files\Tesseract-OCR\tesseract.exe")
    if default_win.exists():
        return str(default_win)
    return None


def _get_paddle_ocr():
    global _PADDLE_OCR_INSTANCE, _PADDLE_CHECKED
    if _PADDLE_CHECKED:
        return _PADDLE_OCR_INSTANCE
    _PADDLE_CHECKED = True
    try:
        from paddleocr import PaddleOCR  # type: ignore

        _PADDLE_OCR_INSTANCE = PaddleOCR(use_angle_cls=True, lang="en", show_log=False)
    except Exception:
        _PADDLE_OCR_INSTANCE = None
    return _PADDLE_OCR_INSTANCE


@dataclass
class OCRResult:
    text: str
    confidence: Optional[float]
    bounding_boxes: List[Dict[str, Any]] = field(default_factory=list)
    engine: str = "none"
    warning: Optional[str] = None


def run_ocr_on_image(image_path: Path) -> OCRResult:
    """Extract text, line/paragraph ordering, bounding boxes, and confidence from an image."""
    # 1. Try PaddleOCR if installed in environment
    paddle = _get_paddle_ocr()
    if paddle is not None:
        try:
            raw = paddle.ocr(str(image_path), cls=True)
            lines: List[str] = []
            boxes: List[Dict[str, Any]] = []
            confs: List[float] = []
            for block in raw or []:
                for item in block or []:
                    coords, (txt, conf) = item[0], item[1]
                    if txt and txt.strip():
                        lines.append(txt.strip())
                        c_pct = round(float(conf) * 100.0, 2)
                        confs.append(c_pct)
                        boxes.append({"text": txt.strip(), "confidence": c_pct, "box": coords})
            avg_conf = round(sum(confs) / len(confs), 2) if confs else None
            return OCRResult(
                text="\n".join(lines),
                confidence=avg_conf,
                bounding_boxes=boxes,
                engine="paddleocr",
            )
        except Exception:
            pass

    # 2. Tesseract OCR
    tess_cmd = _resolve_tesseract_cmd()
    if not tess_cmd:
        return OCRResult(
            text="",
            confidence=None,
            engine="unavailable",
            warning="No local OCR engine (PaddleOCR or Tesseract) found.",
        )

    pytesseract.pytesseract.tesseract_cmd = tess_cmd
    try:
        with Image.open(image_path) as img:
            data = pytesseract.image_to_data(img, output_type=Output.DICT)
    except Exception as exc:
        return OCRResult(
            text="",
            confidence=None,
            engine="tesseract",
            warning=f"Tesseract OCR failed: {exc}",
        )

    # Group words into ordered paragraphs and lines
    paragraphs: Dict[tuple[int, int], Dict[int, List[str]]] = {}
    boxes: List[Dict[str, Any]] = []
    confs: List[float] = []

    n = len(data.get("text", []))
    for i in range(n):
        word = (data["text"][i] or "").strip()
        if not word:
            continue
        conf_raw = float(data["conf"][i])
        if conf_raw >= 0:
            confs.append(conf_raw)
        b_num = int(data["block_num"][i])
        p_num = int(data["par_num"][i])
        l_num = int(data["line_num"][i])
        paragraphs.setdefault((b_num, p_num), {}).setdefault(l_num, []).append(word)
        boxes.append(
            {
                "text": word,
                "confidence": round(conf_raw, 1) if conf_raw >= 0 else None,
                "x": int(data["left"][i]),
                "y": int(data["top"][i]),
                "w": int(data["width"][i]),
                "h": int(data["height"][i]),
            }
        )

    para_texts: List[str] = []
    for key in sorted(paragraphs.keys()):
        lines_map = paragraphs[key]
        line_strs = [" ".join(lines_map[lk]) for lk in sorted(lines_map.keys())]
        if line_strs:
            para_texts.append("\n".join(line_strs))

    avg_conf = round(sum(confs) / len(confs), 2) if confs else None
    joined_text = "\n\n".join(para_texts).strip()
    return OCRResult(
        text=joined_text,
        confidence=avg_conf,
        bounding_boxes=boxes[:300],
        engine=f"tesseract ({os.path.basename(tess_cmd)})",
    )
