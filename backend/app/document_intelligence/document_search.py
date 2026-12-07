"""SQLite FTS5 full-text document search with strict project & document isolation."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional

from sqlalchemy import text
from sqlalchemy.orm import Session

from app.database.session import ensure_fts5_table
from app.models.entities import Document, DocumentChunk


def _build_fts_query(query: str) -> str:
    tokens = re.findall(r"[A-Za-z0-9_]{2,}", query or "")
    if not tokens:
        return ""
    # Use OR so multi-word natural questions match any relevant terms ranked by BM25
    unique = list(dict.fromkeys(tokens[:12]))
    return " OR ".join(f'"{t}"' for t in unique)


def search_project_documents(
    db: Session,
    project_id: int,
    query: str,
    document_ids: Optional[List[int]] = None,
    limit: int = 8,
) -> List[Dict[str, Any]]:
    """Search document chunks via SQLite FTS5 strictly scoped to project_id."""
    ensure_fts5_table(db.get_bind())
    fts_q = _build_fts_query(query)
    hits: List[Dict[str, Any]] = []

    if fts_q:
        try:
            params: Dict[str, Any] = {
                "fts_q": fts_q,
                "pid": str(project_id),
                "lim": limit,
            }
            doc_filter_sql = ""
            if document_ids:
                placeholders = ", ".join(f":d{i}" for i in range(len(document_ids)))
                for i, did in enumerate(document_ids):
                    params[f"d{i}"] = str(did)
                doc_filter_sql = f" AND document_id IN ({placeholders})"

            sql = text(
                f"""
                SELECT
                    CAST(chunk_id AS INTEGER) AS chunk_id,
                    CAST(document_id AS INTEGER) AS document_id,
                    filename,
                    CASE WHEN page_number = '' THEN NULL ELSE CAST(page_number AS INTEGER) END AS page_number,
                    chunk_type,
                    content,
                    bm25(document_chunks_fts) AS rank_score
                FROM document_chunks_fts
                WHERE document_chunks_fts MATCH :fts_q
                  AND project_id = :pid
                  {doc_filter_sql}
                ORDER BY rank_score ASC
                LIMIT :lim
                """
            )
            rows = db.execute(sql, params).fetchall()
            for row in rows:
                hits.append(
                    {
                        "chunk_id": int(row[0]),
                        "document_id": int(row[1]),
                        "filename": str(row[2]),
                        "page_number": row[3],
                        "chunk_type": str(row[4]),
                        "content": str(row[5]),
                        # bm25() returns negative scores where lower is better
                        "score": round(abs(float(row[6] or 0.0)), 4),
                    }
                )
        except Exception:
            hits = []

    # Fallback for broad summarization/overview queries or when FTS returns nothing
    if not hits:
        q = (
            db.query(DocumentChunk, Document.original_filename)
            .join(Document, Document.id == DocumentChunk.document_id)
            .filter(DocumentChunk.project_id == project_id)
        )
        if document_ids:
            q = q.filter(DocumentChunk.document_id.in_(document_ids))
        rows = q.order_by(DocumentChunk.document_id.asc(), DocumentChunk.chunk_index.asc()).limit(limit).all()
        for chunk, fname in rows:
            hits.append(
                {
                    "chunk_id": chunk.id,
                    "document_id": chunk.document_id,
                    "filename": fname,
                    "page_number": chunk.page_number,
                    "chunk_type": chunk.chunk_type,
                    "content": chunk.content,
                    "score": 0.5,
                }
            )

    return hits
