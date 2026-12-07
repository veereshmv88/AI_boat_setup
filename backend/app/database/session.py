"""SQLAlchemy database engine, session factory, and initialization."""

from __future__ import annotations

from typing import Generator

from sqlalchemy import create_engine, event
from sqlalchemy.orm import DeclarativeBase, Session, sessionmaker

from app.core.config import ensure_data_directories, get_settings


class Base(DeclarativeBase):
    """Declarative base for all SQLAlchemy ORM models."""


def _build_engine(database_url: str | None = None):
    settings = get_settings()
    url = database_url or settings.resolved_database_url()
    connect_args = {}
    if url.startswith("sqlite"):
        connect_args["check_same_thread"] = False
    eng = create_engine(url, connect_args=connect_args, future=True, pool_pre_ping=True)

    if url.startswith("sqlite"):
        @event.listens_for(eng, "connect")
        def _set_sqlite_pragma(dbapi_connection, _connection_record):
            cursor = dbapi_connection.cursor()
            cursor.execute("PRAGMA foreign_keys=ON")
            cursor.execute("PRAGMA journal_mode=WAL")
            cursor.close()

    return eng


engine = _build_engine()
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine, class_=Session)


def get_db() -> Generator[Session, None, None]:
    """Yield a transactional SQLAlchemy session."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def ensure_fts5_table(target_engine) -> None:
    """Create SQLite FTS5 virtual table for fast project-scoped document search."""
    if not str(target_engine.url).startswith("sqlite"):
        return
    with target_engine.begin() as conn:
        conn.exec_driver_sql(
            """
            CREATE VIRTUAL TABLE IF NOT EXISTS document_chunks_fts USING fts5(
                chunk_id UNINDEXED,
                document_id UNINDEXED,
                project_id UNINDEXED,
                page_number UNINDEXED,
                chunk_type UNINDEXED,
                filename,
                content
            )
            """
        )


def _ensure_sqlite_columns() -> None:
    """Lightweight additive column migration for existing local SQLite databases."""
    if not str(engine.url).startswith("sqlite"):
        return
    expected_ai_usage = {
        "agent_mode": "VARCHAR(64) NOT NULL DEFAULT 'general'",
        "reasoning_tokens": "INTEGER NOT NULL DEFAULT 0",
        "usage_available": "BOOLEAN NOT NULL DEFAULT 1",
        "retry_count": "INTEGER NOT NULL DEFAULT 0",
        "http_status": "INTEGER",
        "is_rate_limit": "BOOLEAN NOT NULL DEFAULT 0",
    }
    expected_documents = {
        "file_hash": "VARCHAR(64)",
        "page_count": "INTEGER NOT NULL DEFAULT 1",
        "processing_status": "VARCHAR(32) NOT NULL DEFAULT 'completed'",
        "ocr_confidence": "FLOAT",
        "processing_error": "TEXT",
        "metadata_json": "TEXT NOT NULL DEFAULT '{}'",
    }
    with engine.begin() as conn:
        rows = conn.exec_driver_sql("PRAGMA table_info(ai_usage)").fetchall()
        existing = {row[1] for row in rows}
        for col, ddl in expected_ai_usage.items():
            if col not in existing:
                conn.exec_driver_sql(f"ALTER TABLE ai_usage ADD COLUMN {col} {ddl}")

        doc_rows = conn.exec_driver_sql("PRAGMA table_info(documents)").fetchall()
        doc_existing = {row[1] for row in doc_rows}
        for col, ddl in expected_documents.items():
            if col not in doc_existing:
                conn.exec_driver_sql(f"ALTER TABLE documents ADD COLUMN {col} {ddl}")


def init_db() -> None:
    """Ensure local data directories exist and create database tables."""
    ensure_data_directories()
    import app.models.entities  # noqa: F401

    Base.metadata.create_all(bind=engine)
    _ensure_sqlite_columns()
    ensure_fts5_table(engine)
