"""Automated tests for Multimodal Document Intelligence (15+ scenarios)."""

from __future__ import annotations

import io
import os
import sys
from pathlib import Path
from unittest.mock import AsyncMock, patch

import fitz  # PyMuPDF
import pytest
from fastapi.testclient import TestClient
from PIL import Image, ImageDraw, ImageFilter, ImageFont
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.core.config import get_settings  # noqa: E402
from app.database.session import Base, ensure_fts5_table, get_db  # noqa: E402
from app.main import app  # noqa: E402
from app.services.ai_gateway import GatewayResult, ProviderRequestError  # noqa: E402


@pytest.fixture()
def doc_client_and_db(tmp_path: Path, monkeypatch):
    """Isolated SQLite + FTS5 + temporary data storage per test."""
    db_file = tmp_path / "test_docs.db"
    engine = create_engine(
        f"sqlite:///{db_file.as_posix()}",
        connect_args={"check_same_thread": False},
        future=True,
    )
    TestingSession = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    Base.metadata.create_all(bind=engine)
    ensure_fts5_table(engine)

    # Isolate document storage inside tmp_path
    docs_dir = tmp_path / "documents"
    docs_dir.mkdir(parents=True, exist_ok=True)
    import app.core.config as cfg_mod
    import app.document_intelligence.document_processor as proc_mod
    import app.document_intelligence.document_repository as repo_mod

    monkeypatch.setattr(cfg_mod, "DOCUMENTS_DIR", docs_dir)
    if hasattr(proc_mod, "DOCUMENTS_DIR"):
        monkeypatch.setattr(proc_mod, "DOCUMENTS_DIR", docs_dir)
    if hasattr(repo_mod, "DOCUMENTS_DIR"):
        monkeypatch.setattr(repo_mod, "DOCUMENTS_DIR", docs_dir)
    monkeypatch.setenv("NVIDIA_API_KEY", "nvapi-test-key")
    get_settings.cache_clear()

    def override_get_db():
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as client:
        yield client, TestingSession, tmp_path, engine
    app.dependency_overrides.clear()
    monkeypatch.setenv("NVIDIA_API_KEY", "nvapi-test-key")
    get_settings.cache_clear()


def _gw(content: str, model: str = "nvidia/nemotron-3.5-super-vl-120b-a12b") -> GatewayResult:
    return GatewayResult(
        content=content,
        model=model,
        provider="nvidia",
        reasoning_content="",
        prompt_tokens=10,
        completion_tokens=20,
        total_tokens=30,
        latency_ms=50,
    )


def _auth_headers(client: TestClient, username: str = "docuser") -> dict[str, str]:
    resp = client.post(
        "/api/auth/register",
        json={
            "email": f"{username}@local.test",
            "username": username,
            "full_name": username.title(),
            "password": "StrongPassword123!",
        },
    )
    assert resp.status_code == 201, resp.text
    return {"Authorization": f"Bearer {resp.json()['access_token']}"}


def _create_project(client: TestClient, headers: dict[str, str], name: str = "Doc Project") -> int:
    resp = client.post(
        "/api/projects",
        headers=headers,
        json={"name": name, "description": "Document intelligence test project"},
    )
    assert resp.status_code == 201, resp.text
    return resp.json()["id"]


def _load_font(size: int = 28):
    for candidate in (
        "C:/Windows/Fonts/arial.ttf",
        "C:/Windows/Fonts/consola.ttf",
        "DejaVuSans.ttf",
    ):
        if os.path.exists(candidate):
            return ImageFont.truetype(candidate, size=size)
    return ImageFont.load_default()


def _make_text_image_bytes(
    lines: list[str],
    fmt: str = "PNG",
    size: tuple[int, int] = (900, 320),
    blur_radius: float = 0.0,
) -> bytes:
    img = Image.new("RGB", size, color="white")
    draw = ImageDraw.Draw(img)
    font = _load_font(28)
    y = 30
    for line in lines:
        draw.text((30, y), line, fill="black", font=font)
        y += 50
    if blur_radius > 0:
        img = img.filter(ImageFilter.GaussianBlur(radius=blur_radius))
    buf = io.BytesIO()
    img.save(buf, format=fmt)
    return buf.getvalue()


def _make_flowchart_png_bytes() -> bytes:
    img = Image.new("RGB", (900, 400), color="white")
    draw = ImageDraw.Draw(img)
    font = _load_font(22)
    draw.rectangle([40, 140, 240, 230], outline="black", width=3)
    draw.text((70, 170), "Upload PDF", fill="black", font=font)
    draw.line([240, 185, 340, 185], fill="black", width=3)
    draw.rectangle([340, 140, 560, 230], outline="black", width=3)
    draw.text((370, 170), "Extract Text", fill="black", font=font)
    draw.line([560, 185, 660, 185], fill="black", width=3)
    draw.rectangle([660, 140, 860, 230], outline="black", width=3)
    draw.text((690, 170), "Index FTS5", fill="black", font=font)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _make_text_pdf_bytes(pages_text: list[str]) -> bytes:
    doc = fitz.open()
    for text_body in pages_text:
        page = doc.new_page(width=595, height=842)
        page.insert_text((50, 72), text_body, fontsize=12)
    return doc.tobytes()


def _make_scanned_pdf_bytes(lines: list[str]) -> bytes:
    png_bytes = _make_text_image_bytes(lines, fmt="PNG", size=(1000, 400))
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    page.insert_image(fitz.Rect(40, 60, 555, 280), stream=png_bytes)
    return doc.tobytes()


def _make_pdf_with_embedded_image_bytes() -> bytes:
    png_bytes = _make_flowchart_png_bytes()
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    page.insert_text((50, 60), "Architecture Overview\nFigure 1 shows the pipeline.", fontsize=12)
    page.insert_image(fitz.Rect(50, 100, 545, 320), stream=png_bytes)
    return doc.tobytes()


def _make_pdf_with_table_bytes() -> bytes:
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    page.insert_text((50, 55), "Quarterly Revenue Summary", fontsize=14)
    # Draw crisp grid lines so pdfplumber detects the table reliably
    x_cols = [50, 220, 380, 520]
    y_rows = [90, 130, 170, 210]
    for y in y_rows:
        page.draw_line((x_cols[0], y), (x_cols[-1], y), width=1.2)
    for x in x_cols:
        page.draw_line((x, y_rows[0]), (x, y_rows[-1]), width=1.2)

    rows = [
        ["Quarter", "Revenue", "Growth"],
        ["Q1 2026", "$1.2M", "18%"],
        ["Q2 2026", "$1.8M", "50%"],
    ]
    for r_idx, row in enumerate(rows):
        for c_idx, cell in enumerate(row):
            page.insert_text((x_cols[c_idx] + 10, y_rows[r_idx] + 25), cell, fontsize=11)
    return doc.tobytes()


# 1. Normal text-based PDF
def test_01_normal_text_pdf(doc_client_and_db):
    client, _, _, _ = doc_client_and_db
    headers = _auth_headers(client, "u1")
    pid = _create_project(client, headers)

    pdf_bytes = _make_text_pdf_bytes(["Quantum Computing Overview\nQubits use superposition and entanglement."])
    resp = client.post(
        "/api/documents/upload",
        headers=headers,
        data={"project_id": str(pid)},
        files=[("files", ("quantum.pdf", pdf_bytes, "application/pdf"))],
    )
    assert resp.status_code == 201, resp.text
    doc = resp.json()[0]
    assert doc["processing_status"] == "completed"
    assert doc["page_count"] == 1
    assert doc["chunk_count"] >= 1

    pages = client.get(f"/api/documents/{doc['id']}/pages", headers=headers).json()
    assert len(pages) == 1
    assert "superposition" in pages[0]["extracted_text"]
    assert pages[0]["is_scanned"] is False


# 2. Scanned PDF
def test_02_scanned_pdf_ocr(doc_client_and_db):
    client, _, _, _ = doc_client_and_db
    headers = _auth_headers(client, "u2")
    pid = _create_project(client, headers)

    scanned_pdf = _make_scanned_pdf_bytes(["INVOICE NUMBER 94821", "TOTAL DUE USD 4500"])
    with patch(
        "app.document_intelligence.vision_analyzer.ai_gateway.complete_chat",
        new=AsyncMock(return_value=_gw("Scanned invoice page")),
    ):
        resp = client.post(
            "/api/documents/upload",
            headers=headers,
            data={"project_id": str(pid)},
            files=[("files", ("scanned_invoice.pdf", scanned_pdf, "application/pdf"))],
        )
    assert resp.status_code == 201, resp.text
    doc = resp.json()[0]
    assert doc["processing_status"] == "completed"
    pages = client.get(f"/api/documents/{doc['id']}/pages", headers=headers).json()
    assert pages[0]["is_scanned"] is True
    combined = (pages[0]["ocr_text"] + " " + pages[0]["extracted_text"]).upper()
    assert "94821" in combined or "INVOICE" in combined


# 3. PDF containing embedded images
def test_03_pdf_with_embedded_images(doc_client_and_db):
    client, _, _, _ = doc_client_and_db
    headers = _auth_headers(client, "u3")
    pid = _create_project(client, headers)

    pdf_bytes = _make_pdf_with_embedded_image_bytes()
    mock_vision = AsyncMock(
        return_value=_gw("Flowchart showing Upload PDF -> Extract Text -> Index FTS5.")
    )
    with patch("app.document_intelligence.vision_analyzer.ai_gateway.complete_chat", new=mock_vision):
        resp = client.post(
            "/api/documents/upload",
            headers=headers,
            data={"project_id": str(pid)},
            files=[("files", ("arch.pdf", pdf_bytes, "application/pdf"))],
        )
    assert resp.status_code == 201, resp.text
    doc = resp.json()[0]
    assert doc["image_count"] >= 1

    images = client.get(f"/api/documents/{doc['id']}/images", headers=headers).json()
    assert len(images) >= 1
    assert "Flowchart" in images[0]["vision_description"]
    preview = client.get(images[0]["preview_url"], headers=headers)
    assert preview.status_code == 200


# 4. PDF containing tables
def test_04_pdf_with_tables(doc_client_and_db):
    client, _, _, _ = doc_client_and_db
    headers = _auth_headers(client, "u4")
    pid = _create_project(client, headers)

    pdf_bytes = _make_pdf_with_table_bytes()
    resp = client.post(
        "/api/documents/upload",
        headers=headers,
        data={"project_id": str(pid)},
        files=[("files", ("revenue_table.pdf", pdf_bytes, "application/pdf"))],
    )
    assert resp.status_code == 201, resp.text
    doc = resp.json()[0]
    assert doc["table_count"] >= 1

    pages = client.get(f"/api/documents/{doc['id']}/pages", headers=headers).json()
    assert len(pages[0]["tables"]) >= 1
    flat_cells = " ".join(cell for row in pages[0]["tables"][0] for cell in row)
    assert "Q1 2026" in flat_cells and "$1.2M" in flat_cells


# 5. PNG containing printed text
def test_05_png_printed_text(doc_client_and_db):
    client, _, _, _ = doc_client_and_db
    headers = _auth_headers(client, "u5")
    pid = _create_project(client, headers)

    png_bytes = _make_text_image_bytes(["HACKATHON BENCHMARK REPORT", "ACCURACY 98 PERCENT"], fmt="PNG")
    with patch(
        "app.document_intelligence.vision_analyzer.ai_gateway.complete_chat",
        new=AsyncMock(return_value=_gw("Printed benchmark report image.")),
    ):
        resp = client.post(
            "/api/documents/upload",
            headers=headers,
            data={"project_id": str(pid)},
            files=[("files", ("report.png", png_bytes, "image/png"))],
        )
    assert resp.status_code == 201, resp.text
    doc = resp.json()[0]
    assert doc["processing_status"] == "completed"
    images = client.get(f"/api/documents/{doc['id']}/images", headers=headers).json()
    assert len(images) == 1
    assert "HACKATHON" in images[0]["ocr_text"].upper() or "BENCHMARK" in images[0]["ocr_text"].upper()
    assert images[0]["ocr_confidence"] is not None


# 6. JPG screenshot containing text
def test_06_jpg_screenshot_text(doc_client_and_db):
    client, _, _, _ = doc_client_and_db
    headers = _auth_headers(client, "u6")
    pid = _create_project(client, headers)

    jpg_bytes = _make_text_image_bytes(["SYSTEM STATUS ONLINE", "LATENCY 14 MS"], fmt="JPEG")
    with patch(
        "app.document_intelligence.vision_analyzer.ai_gateway.complete_chat",
        new=AsyncMock(return_value=_gw("Screenshot showing system status online.")),
    ):
        resp = client.post(
            "/api/documents/upload",
            headers=headers,
            data={"project_id": str(pid)},
            files=[("files", ("status_screen.jpg", jpg_bytes, "image/jpeg"))],
        )
    assert resp.status_code == 201, resp.text
    doc = resp.json()[0]
    assert doc["processing_status"] == "completed"
    images = client.get(f"/api/documents/{doc['id']}/images", headers=headers).json()
    assert "ONLINE" in images[0]["ocr_text"].upper() or "STATUS" in images[0]["ocr_text"].upper()


# 7. Image containing a flowchart
def test_07_flowchart_image_vision_and_ocr(doc_client_and_db):
    client, _, _, _ = doc_client_and_db
    headers = _auth_headers(client, "u7")
    pid = _create_project(client, headers)

    flow_png = _make_flowchart_png_bytes()
    mock_vision = AsyncMock(
        return_value=_gw("Three-step horizontal flowchart: Upload PDF -> Extract Text -> Index FTS5.")
    )
    with patch("app.document_intelligence.vision_analyzer.ai_gateway.complete_chat", new=mock_vision):
        resp = client.post(
            "/api/documents/upload",
            headers=headers,
            data={"project_id": str(pid)},
            files=[("files", ("pipeline_flowchart.png", flow_png, "image/png"))],
        )
    assert resp.status_code == 201, resp.text
    doc = resp.json()[0]
    images = client.get(f"/api/documents/{doc['id']}/images", headers=headers).json()
    assert "Upload PDF -> Extract Text -> Index FTS5" in images[0]["vision_description"]

    # Verify FTS5 search finds the flowchart by vision description
    search_resp = client.post(
        "/api/documents/search",
        headers=headers,
        json={"project_id": pid, "query": "horizontal flowchart"},
    )
    assert search_resp.status_code == 200
    assert len(search_resp.json()) >= 1


# 8. Blurry or unreadable image
def test_08_blurry_unreadable_image(doc_client_and_db):
    client, _, _, _ = doc_client_and_db
    headers = _auth_headers(client, "u8")
    pid = _create_project(client, headers)

    # Solid gray / heavily blurred image has near-zero Laplacian variance -> is_blurry=True
    img = Image.new("RGB", (400, 200), color=(180, 180, 180))
    buf = io.BytesIO()
    img.save(buf, format="PNG")

    with patch(
        "app.document_intelligence.vision_analyzer.ai_gateway.complete_chat",
        new=AsyncMock(return_value=_gw("Image appears blank or unreadable.")),
    ):
        resp = client.post(
            "/api/documents/upload",
            headers=headers,
            data={"project_id": str(pid)},
            files=[("files", ("blurry.png", buf.getvalue(), "image/png"))],
        )
    assert resp.status_code == 201, resp.text
    doc = resp.json()[0]
    images = client.get(f"/api/documents/{doc['id']}/images", headers=headers).json()
    assert images[0]["is_blurry"] is True
    combined_info = (
        (doc.get("summary") or "")
        + " "
        + (doc.get("processing_error") or "")
        + " "
        + (images[0].get("vision_description") or "")
    ).lower()
    assert "blurry" in combined_info or "unreadable" in combined_info or "blank" in combined_info


# 9. Multi-page PDF
def test_09_multipage_pdf_and_chat_citation(doc_client_and_db):
    client, _, _, _ = doc_client_and_db
    headers = _auth_headers(client, "u9")
    pid = _create_project(client, headers)

    pdf_bytes = _make_text_pdf_bytes(
        [
            "Page One: Introduction to Neural Networks.",
            "Page Two: Transformer attention mechanisms use Query, Key, Value matrices.",
            "Page Three: Deployment checklist and monitoring.",
        ]
    )
    resp = client.post(
        "/api/documents/upload",
        headers=headers,
        data={"project_id": str(pid)},
        files=[("files", ("manual.pdf", pdf_bytes, "application/pdf"))],
    )
    assert resp.status_code == 201, resp.text
    doc = resp.json()[0]
    assert doc["page_count"] == 3

    search = client.post(
        "/api/documents/search",
        headers=headers,
        json={"project_id": pid, "query": "Transformer attention"},
    ).json()
    assert len(search) >= 1
    assert search[0]["page_number"] == 2
    assert search[0]["filename"] == "manual.pdf"

    # Also verify chat endpoint injects document context with page citation
    mock_chat = AsyncMock(
        return_value=_gw(
            "Transformers use Query, Key, and Value matrices [manual.pdf, Page 2].",
            model="meta/llama-3.1-8b-instruct",
        )
    )
    with patch("app.api.chat.ai_gateway.complete_chat", new=mock_chat):
        chat_resp = client.post(
            "/api/chat",
            headers=headers,
            json={
                "message": "How does Transformer attention work?",
                "project_id": pid,
                "document_ids": [doc["id"]],
            },
        )
    assert chat_resp.status_code == 200, chat_resp.text
    sent_messages = mock_chat.call_args.kwargs["messages"]
    system_prompts = " ".join(m["content"] for m in sent_messages if m["role"] == "system")
    assert "manual.pdf" in system_prompts
    assert "Page 2" in system_prompts


# 10. Multiple uploaded documents
def test_10_multiple_uploaded_documents(doc_client_and_db):
    client, _, _, _ = doc_client_and_db
    headers = _auth_headers(client, "u10")
    pid = _create_project(client, headers)

    pdf1 = _make_text_pdf_bytes(["Alpha specification: latency target is 20ms."])
    pdf2 = _make_text_pdf_bytes(["Beta specification: latency target is 45ms."])
    resp = client.post(
        "/api/documents/upload",
        headers=headers,
        data={"project_id": str(pid)},
        files=[
            ("files", ("alpha.pdf", pdf1, "application/pdf")),
            ("files", ("beta.pdf", pdf2, "application/pdf")),
        ],
    )
    assert resp.status_code == 201, resp.text
    docs = resp.json()
    assert len(docs) == 2
    listed = client.get(f"/api/documents?project_id={pid}", headers=headers).json()
    assert len(listed) == 2


# 11. Project isolation
def test_11_project_isolation(doc_client_and_db):
    client, _, _, _ = doc_client_and_db
    headers_a = _auth_headers(client, "alice_iso")
    headers_b = _auth_headers(client, "bob_iso")
    pid_a = _create_project(client, headers_a, "Alice Secret Project")
    pid_b = _create_project(client, headers_b, "Bob Project")

    secret_pdf = _make_text_pdf_bytes(["TOP SECRET PROJECT APOLLO LAUNCH CODE 7744"])
    up = client.post(
        "/api/documents/upload",
        headers=headers_a,
        data={"project_id": str(pid_a)},
        files=[("files", ("apollo.pdf", secret_pdf, "application/pdf"))],
    )
    assert up.status_code == 201
    doc_a_id = up.json()[0]["id"]

    # Bob cannot read Alice's document or search Alice's project
    assert client.get(f"/api/documents/{doc_a_id}", headers=headers_b).status_code == 404
    assert client.post(
        "/api/documents/search",
        headers=headers_b,
        json={"project_id": pid_a, "query": "APOLLO"},
    ).status_code in (403, 404)

    # Searching Bob's own project returns zero hits from Alice's project
    bob_hits = client.post(
        "/api/documents/search",
        headers=headers_b,
        json={"project_id": pid_b, "query": "APOLLO"},
    ).json()
    assert bob_hits == []


# 12. File deletion and cleanup
def test_12_file_deletion_and_cleanup(doc_client_and_db):
    client, TestingSession, tmp_path, engine = doc_client_and_db
    headers = _auth_headers(client, "u12")
    pid = _create_project(client, headers)

    pdf_bytes = _make_pdf_with_embedded_image_bytes()
    with patch(
        "app.document_intelligence.vision_analyzer.ai_gateway.complete_chat",
        new=AsyncMock(return_value=_gw("Embedded diagram")),
    ):
        up = client.post(
            "/api/documents/upload",
            headers=headers,
            data={"project_id": str(pid)},
            files=[("files", ("cleanup.pdf", pdf_bytes, "application/pdf"))],
        )
    assert up.status_code == 201
    doc_id = up.json()[0]["id"]

    from app.models.entities import Document

    with TestingSession() as db:
        row = db.query(Document).filter(Document.id == doc_id).first()
        assert row is not None
        stored_path = Path(row.file_path)
        assert stored_path.exists()

    del_resp = client.delete(f"/api/documents/{doc_id}", headers=headers)
    assert del_resp.status_code == 204
    assert not stored_path.exists()
    assets_dir = tmp_path / "documents" / "assets" / str(doc_id)
    assert not assets_dir.exists()

    with engine.connect() as conn:
        fts_count = conn.execute(
            text("SELECT COUNT(*) FROM document_chunks_fts WHERE document_id = :doc_id"),
            {"doc_id": str(doc_id)},
        ).scalar()
        assert fts_count == 0


# 13. Unsupported file formats & invalid signatures
def test_13_unsupported_file_formats_and_bad_magic(doc_client_and_db):
    client, _, _, _ = doc_client_and_db
    headers = _auth_headers(client, "u13")
    pid = _create_project(client, headers)

    bad_ext = client.post(
        "/api/documents/upload",
        headers=headers,
        data={"project_id": str(pid)},
        files=[("files", ("malware.exe", b"MZ\x90\x00", "application/octet-stream"))],
    )
    assert bad_ext.status_code == 415

    fake_pdf = client.post(
        "/api/documents/upload",
        headers=headers,
        data={"project_id": str(pid)},
        files=[("files", ("fake.pdf", b"NOT_A_REAL_PDF_HEADER", "application/pdf"))],
    )
    assert fake_pdf.status_code == 400


# 14. Oversized uploads
def test_14_oversized_upload(doc_client_and_db, monkeypatch):
    client, _, _, _ = doc_client_and_db
    headers = _auth_headers(client, "u14")
    pid = _create_project(client, headers)

    monkeypatch.setenv("MAX_UPLOAD_MB", "1")
    monkeypatch.setenv("NVIDIA_API_KEY", "nvapi-test-key")
    get_settings.cache_clear()
    oversized = b"%PDF-1.4\n" + (b"0" * (1024 * 1024 + 512))
    resp = client.post(
        "/api/documents/upload",
        headers=headers,
        data={"project_id": str(pid)},
        files=[("files", ("huge.pdf", oversized, "application/pdf"))],
    )
    assert resp.status_code == 413


# 15. NVIDIA vision API failure
def test_15_nvidia_vision_api_failure_graceful_fallback(doc_client_and_db):
    client, _, _, _ = doc_client_and_db
    headers = _auth_headers(client, "u15")
    pid = _create_project(client, headers)

    png_bytes = _make_text_image_bytes(["RESILIENT OCR TEXT 2026"], fmt="PNG")
    failing_vision = AsyncMock(side_effect=ProviderRequestError("NVIDIA API rate limit 429"))
    with patch("app.document_intelligence.vision_analyzer.ai_gateway.complete_chat", new=failing_vision):
        resp = client.post(
            "/api/documents/upload",
            headers=headers,
            data={"project_id": str(pid)},
            files=[("files", ("resilient.png", png_bytes, "image/png"))],
        )
    assert resp.status_code == 201, resp.text
    doc = resp.json()[0]
    # Document still completes OCR indexing even when vision API fails
    assert doc["processing_status"] == "completed"
    images = client.get(f"/api/documents/{doc['id']}/images", headers=headers).json()
    assert "RESILIENT" in images[0]["ocr_text"].upper()
    assert doc["processing_error"] is not None
    assert "rate limit" in doc["processing_error"].lower() or "unavailable" in doc["processing_error"].lower()


# 16. Multi-turn history retention with large multimodal image payload
def test_16_trim_history_preserves_turns_with_large_image():
    from app.services.ai_gateway import trim_history_to_budget

    huge_b64 = "data:image/png;base64," + ("A" * 400_000)
    history = [
        {"role": "user", "content": "Explain Python course"},
        {"role": "assistant", "content": "Module 1 covers variables, loops, and functions."},
    ]
    user_msg = [
        {"type": "text", "text": "Give next content"},
        {"type": "image_url", "image_url": {"url": huge_b64}},
    ]
    msgs = trim_history_to_budget(
        system_prompt="You are Pikachu.",
        history=history,
        user_message=user_msg,
        max_context_tokens=16000,
        max_response_tokens=4096,
    )
    assert len(msgs) == 4
    assert msgs[1]["content"] == "Explain Python course"
    assert "Module 1" in msgs[2]["content"]
