"""Paragraph- and table-preserving document chunker keeping page numbers and chunk types."""

from __future__ import annotations

from dataclasses import dataclass
from typing import List, Optional


@dataclass
class ChunkItem:
    page_number: Optional[int]
    chunk_index: int
    chunk_type: str  # text, table, ocr, vision
    content: str
    token_estimate: int


def format_table_markdown(table: List[List[str]]) -> str:
    """Format an extracted 2D table as readable Markdown."""
    if not table:
        return ""
    header = table[0]
    lines = ["| " + " | ".join(header) + " |", "| " + " | ".join(["---"] * len(header)) + " |"]
    for row in table[1:]:
        padded = row + [""] * max(0, len(header) - len(row))
        lines.append("| " + " | ".join(padded[: len(header)]) + " |")
    return "\n".join(lines)


def chunk_paragraphs(
    text: str,
    page_number: Optional[int],
    chunk_type: str,
    start_index: int,
    max_chars: int = 1200,
) -> List[ChunkItem]:
    """Split text along paragraph boundaries without breaking paragraphs unnecessarily."""
    cleaned = (text or "").strip()
    if not cleaned:
        return []

    paragraphs = [p.strip() for p in cleaned.split("\n\n") if p.strip()]
    chunks: List[ChunkItem] = []
    buf: List[str] = []
    buf_len = 0
    idx = start_index

    for para in paragraphs:
        if len(para) > max_chars:
            if buf:
                joined = "\n\n".join(buf)
                chunks.append(
                    ChunkItem(
                        page_number=page_number,
                        chunk_index=idx,
                        chunk_type=chunk_type,
                        content=joined,
                        token_estimate=max(1, len(joined) // 4),
                    )
                )
                idx += 1
                buf = []
                buf_len = 0
            for start in range(0, len(para), max_chars):
                part = para[start : start + max_chars]
                chunks.append(
                    ChunkItem(
                        page_number=page_number,
                        chunk_index=idx,
                        chunk_type=chunk_type,
                        content=part,
                        token_estimate=max(1, len(part) // 4),
                    )
                )
                idx += 1
            continue

        if buf_len + len(para) + 2 > max_chars and buf:
            joined = "\n\n".join(buf)
            chunks.append(
                ChunkItem(
                    page_number=page_number,
                    chunk_index=idx,
                    chunk_type=chunk_type,
                    content=joined,
                    token_estimate=max(1, len(joined) // 4),
                )
            )
            idx += 1
            buf = [para]
            buf_len = len(para)
        else:
            buf.append(para)
            buf_len += len(para) + 2

    if buf:
        joined = "\n\n".join(buf)
        chunks.append(
            ChunkItem(
                page_number=page_number,
                chunk_index=idx,
                chunk_type=chunk_type,
                content=joined,
                token_estimate=max(1, len(joined) // 4),
            )
        )

    return chunks
