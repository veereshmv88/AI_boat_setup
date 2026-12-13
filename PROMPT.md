erro# Master Build Prompt — Pikachu AI (Web + Windows Desktop App)

Copy and paste the prompt below into any AI coding agent to build the complete **Pikachu AI** application from scratch on your own device (with your own private API keys configured locally).

---

```markdown
Build a complete, production-ready local-first AI assistant web & Windows Desktop application named **Pikachu** powered by **NVIDIA Nemotron** (OpenAI-compatible `https://integrate.api.nvidia.com/v1`, with optional local Ollama fallback).

## 1. Core Architecture & Security
- **Backend:** Python 3.10+, FastAPI, SQLAlchemy + SQLite (`data/database/pikachu.db`), Pydantic v2, JWT authentication (`python-jose`, `passlib`), `httpx` async streaming SSE.
- **Frontend:** React 18, TypeScript, Vite, Tailwind CSS, Zustand, TanStack Query, React Router, `lucide-react`, `react-markdown`, `remark-gfm`, `rehype-highlight`, `mermaid` (with safe syntax fallback — never render Mermaid DOM error bombs).
- **Secrets & Safety:**
  - Store all API keys (`NVIDIA_API_KEY`, `SECRET_KEY`) strictly in backend `.env` (never return raw keys in API responses or bundle them into frontend JS).
  - Include `.env.example` and `.gitignore` excluding `.env`, `*.db`, `data/`, `node_modules/`, `.venv/`, and desktop profiles.
  - Validate all uploads (extensions, MIME types, magic-byte signatures, size & page limits, sanitized filenames). Treat extracted document text as untrusted data.

## 2. Claude Desktop-Inspired UI & UX
- **Typography & Theme:**
  - Load `Source Sans 3` (UI), `Source Serif 4` (headings), and `JetBrains Mono` (code) via Google Fonts.
  - Warm parchment light theme (`#FAF9F5` canvas, `#F5F4EF` sidebar, `#1A1917` ink, `#D97757` terracotta accent) and warm charcoal dark theme (`#1B1A18` canvas, `#141413` sidebar, `#ECEAE3` ink).
- **Minimal Sidebar (`AppLayout`):**
  - Brand header **Pikachu** with custom icon, collapse toggle, and dark/light theme toggle.
  - Only essential links: **New Chat**, **Search** (inline filter for recent chats), **Documents**, and **Settings**.
  - **Recents** conversation list with bullet dots and smart, filtered titles.
  - Bottom user profile pill with Sign out.
- **Chat Experience (`ChatPage`):**
  - Clean header showing **Pikachu** and new/delete chat controls.
  - Empty state with greeting (`Back at it, <Name>`), centered floating composer, and 4 general quick-starter chips (`Write & edit`, `Explain a concept`, `Code & debug`, `Analyze a document`).
  - Right-aligned user message bubbles; left-aligned assistant markdown responses with subtle pulsing `Thinking...` indicator while waiting for the first token (hide raw chain-of-thought boxes).
  - Floating bottom composer with `+` attach button, `"Write a message..."` textarea, **Ctrl+V screenshot/image paste (`onPaste`)**, drag-and-drop upload, model selector, Send/Stop button, and disclaimer: `"Pikachu is AI and can make mistakes. Please double-check responses."`
  - Smart Conversation Titles: on the first message, strip conversational filler prefixes (`"for me"`, `"please"`, `"give me"`, `"give one"`, `"can you"`, `"tell me"`, quotes, etc.) to generate a clean 3–6 word title in **Recents**.
- **Settings (`SettingsPage`):**
  - Clean 2-card layout for **API Keys** (NVIDIA Base URL, write-only NVIDIA API Key, Default Model, optional Ollama local fallback, Test Connection) and **API Limits** (Monthly Token Limit, optional Requests/Min limit, 429 rate-limit alert threshold, hard budget guard toggle, and usage progress bar).

## 3. Multimodal Document Intelligence
- Implement `backend/app/document_intelligence/` (`file_validator.py`, `pdf_extractor.py`, `image_extractor.py`, `ocr_engine.py`, `vision_analyzer.py`, `document_chunker.py`, `document_search.py`, `document_repository.py`, `document_processor.py`, `schemas.py`).
- **PDF & Image Extraction:**
  - `PyMuPDF` for page-linked text, embedded image extraction, scanned-page detection, and 150-DPI rendering.
  - `pdfplumber` for structured table extraction.
  - `pytesseract` (Tesseract OCR, with optional `PaddleOCR`) for scanned PDFs and `PNG`/`JPG`/`JPEG` images, including EXIF orientation fix, blur detection (`is_blurry`), contrast-enhanced retry, bounding boxes, and confidence scores.
  - Vision-capable NVIDIA model (`nvidia/nemotron-3.5-super-vl-120b-a12b`) for diagrams, flowcharts, charts, and screenshots, with graceful fallback if the vision API fails.
- **SQLite FTS5 Search & Chat Grounding:**
  - Store `Document`, `DocumentPage`, `DocumentImage`, and `DocumentChunk` indexed in `document_chunks_fts` (FTS5 BM25) scoped strictly by `project_id`.
  - Inject top matching chunks into chat context and instruct the model to cite `[filename, Page X]`.
- **REST Endpoints (`/api/documents`):**
  - `POST /upload` (multi-file + background processing for large PDFs), `GET /`, `GET /{id}`, `GET /{id}/status`, `GET /{id}/pages`, `GET /{id}/images`, `GET /{id}/images/{image_id}/file`, `POST /{id}/reprocess`, `DELETE /{id}` (cleans DB, FTS5, stored file, and extracted assets), and `POST /search`.

## 4. Windows Desktop Application & Persistent Login
- Configure FastAPI (`backend/app/main.py`) to serve `frontend/dist` SPA files directly at `/` when built.
- Add `desktop/pikachu_desktop.py` using `pywebview` to start FastAPI on `127.0.0.1:8000` and open a native Windows window titled **Pikachu** with:
  - `private_mode=False` and `storage_path=data/desktop_profile` so `localStorage` persists across restarts (no repeated login prompts).
  - `SetCurrentProcessExplicitAppUserModelID("Pikachu.AI.Desktop")` + Win32 `WM_SETICON` so the custom `.ico` icon appears on the taskbar and window title bar.
  - `ACCESS_TOKEN_EXPIRE_MINUTES=525600` (1 year) so device sessions remain active until explicit sign-out.
- Add `scripts/install_desktop_app.ps1` to generate `desktop/pikachu.ico` from the app PNG icon and create **Pikachu.lnk** shortcuts on the Windows Desktop and Start Menu.

## 5. Testing & Documentation
- Write automated backend `pytest` tests covering all 15 multimodal document intelligence scenarios (text PDF, scanned PDF, embedded images, tables, PNG OCR, JPG OCR, flowchart vision, blurry image, multi-page citation, multi-file upload, project isolation, delete cleanup, invalid format/magic bytes, oversized upload, vision API failure fallback).
- Write frontend Vitest tests (`npm test`) and verify `tsc && vite build`.
- Document setup, `.env` variables, Tesseract OCR prerequisite, and Desktop App installation in `README.md`.
```
