# TOM AI

**Central AI Engineering Assistant | Local Autonomous Agent | NVIDIA Nemotron**

TOM AI is a local-first AI engineering workspace built for Windows 11 with a React + TypeScript + Tailwind frontend (`http://localhost:3000`), a FastAPI + SQLAlchemy + SQLite backend (`http://127.0.0.1:8000`), NVIDIA Nemotron API integration, optional local Ollama fallback, 9 specialized engineering agents, document intelligence, AI token usage analytics, dark/light theme switching, and approval-gated local workspace, terminal, and Git tools.

---

## Project Structure

```text
├── frontend/                  # React + TypeScript + Vite + Tailwind CSS UI
│   ├── public/                # Static assets (tom-icon.png)
│   └── src/
│       ├── components/        # UI primitives, Markdown/Mermaid renderer, ApprovalCard, TomMark
│       ├── layouts/           # Collapsible Claude-style sidebar, Recents, theme toggle
│       ├── pages/             # TOM AI Chat, Dashboard, Projects, Agents, Tasks, Documents,
│       │                      # Code Review, Git & Terminal, AI Usage Analytics, Settings
│       ├── services/          # REST & SSE streaming API client
│       ├── stores/            # Zustand auth, active project & light/dark theme store
│       ├── types/             # Shared TypeScript interfaces
│       └── utils/             # Classname & helper utilities
├── backend/                   # FastAPI + SQLAlchemy + SQLite API
│   ├── app/
│   │   ├── api/               # Auth, Projects, Chat, Agents, Tasks, Files, Approvals,
│   │   │                      # Terminal, Git, Settings, Usage Analytics
│   │   ├── agents/            # 9 specialized agent prompts + isolated project context builder
│   │   ├── core/              # Settings (.env), secret scrubbing, logging, JWT/bcrypt auth
│   │   ├── database/          # SQLAlchemy engine, session & SQLite schema initialization
│   │   ├── models/            # 15 SQLAlchemy ORM tables
│   │   ├── schemas/           # Pydantic request/response schemas
│   │   ├── security/          # Canonical path confinement & PowerShell command safety rules
│   │   ├── services/          # AI gateway, document extraction/TF-IDF, approvals, analytics
│   │   ├── tools/             # Workspace filesystem, Git & terminal tools
│   │   └── main.py            # FastAPI entrypoint
│   ├── tests/                 # Pytest integration & security tests
│   └── requirements.txt
├── data/                      # Local SQLite DB, uploaded docs, isolated project folders, logs (gitignored)
├── scripts/                   # Windows PowerShell setup, start, and stop scripts
├── .env.example               # Template environment configuration (no secrets)
├── .gitignore
└── README.md
```

---

## Prerequisites

- **Windows 11** (PowerShell 5.1+)
- **Python 3.10+** (`python --version`)
- **Node.js 18+** (`node --version`, `npm --version`)
- **Git** (`git --version`)

No Docker or paid cloud hosting is required.

---

## Quick Start Installation

1. **Clone the repository:**
   ```powershell
   git clone https://github.com/veereshmv88/AI_boat_setup.git
   cd AI_boat_setup
   ```

2. **Run the automated setup script:**
   ```powershell
   .\scripts\setup.ps1
   ```
   This script automatically:
   - Checks Python and Node.js.
   - Creates `backend\.venv` and installs Python packages from `backend\requirements.txt`.
   - Installs frontend dependencies in `frontend\`.
   - Creates local `data\database`, `data\documents`, `data\projects`, `data\logs`, and `.pids` folders.
   - Copies `.env.example` to `.env` if `.env` does not exist yet.
   - Initializes the SQLite database (`data/database/hackathon_ai.db`).

---

## How to Configure APIs & Environment Variables

> **Security Note:** Never commit your `.env` file or real API keys to Git. `.env` is listed in `.gitignore`. Your NVIDIA API key is stored only on the backend and is never returned to browser JavaScript or logged in plaintext.

### Step 1: Get an NVIDIA Nemotron API Key

1. Sign in at **[NVIDIA Build](https://build.nvidia.com/)**.
2. Open any Nemotron model page (for example `nvidia/nemotron-3.5-super-vl-120b-a12b`).
3. Click **Get API Key** -> **Generate Key** and copy your key (`nvapi-...`).

### Step 2: Configure the Key (Choose Method A or Method B)

#### Method A — Configure via the Web UI (Recommended)
1. Start the app with `.\scripts\start.ps1`.
2. Open **http://localhost:3000** and click **Create Account** to register your local user.
3. Open **Settings** in the left sidebar.
4. Paste your key into **NVIDIA API Key** (write-only field) and select your preferred model:
   - `nvidia/nemotron-3.5-super-vl-120b-a12b` *(default, supports vision & reasoning)*
   - `nvidia/nemotron-3-ultra-550b-a55b`
   - `nvidia/nemotron-3.5-lightning-30b-a3b`
   - `nvidia/nemotron-3-nano-omni-30b-a3b-reasoning`
   - `nvidia/nemotron-3.5-bolt-e4b`
5. Click **Save Configuration**, then click **Test NVIDIA Connection** to verify live connectivity and latency.

#### Method B — Configure Directly in `.env`
Open `.env` in the repository root (created from `.env.example`) and set:

```env
SECRET_KEY=replace-with-a-random-64-character-hex-string
NVIDIA_BASE_URL=https://integrate.api.nvidia.com/v1
NVIDIA_API_KEY=your-nvidia-api-key-here
NVIDIA_MODEL=nvidia/nemotron-3.5-super-vl-120b-a12b
```

### Step 3: Optional Local Ollama Fallback (Offline / Secondary Provider)

If you want a local fallback model when offline or rate-limited:

1. Install **[Ollama](https://ollama.com/)** and pull a model:
   ```powershell
   ollama pull llama3.2
   ollama serve
   ```
2. Either enable Ollama in **Settings** (`Enable Ollama` + Base URL `http://localhost:11434/v1` + Model `llama3.2`) or set in `.env`:
   ```env
   OLLAMA_ENABLED=true
   OLLAMA_BASE_URL=http://localhost:11434/v1
   OLLAMA_MODEL=llama3.2
   ```
3. In the TOM AI chat composer, switch the provider dropdown from **NVIDIA** to **Ollama** whenever needed. TOM AI never silently substitutes Ollama for NVIDIA.

---

## Complete Environment Variables Reference (`.env.example`)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `APP_NAME` | `Hackathon AI` | Application title reported by `/api/health`. |
| `APP_ENV` | `development` | Runtime environment (`development` / `production`). |
| `HOST` | `127.0.0.1` | Backend bind host. |
| `PORT` | `8000` | Backend FastAPI port. |
| `FRONTEND_URL` | `http://localhost:3000` | Allowed CORS origin for the frontend. |
| `SECRET_KEY` | *(required)* | Signing key for JWT auth tokens (use a long random secret). |
| `ACCESS_TOKEN_EXPIRE_MINUTES` | `1440` | JWT session lifetime in minutes (24 hours). |
| `DATABASE_URL` | `sqlite:///../data/database/hackathon_ai.db` | SQLAlchemy database URL (swap to `postgresql+psycopg://...` if needed). |
| `NVIDIA_BASE_URL` | `https://integrate.api.nvidia.com/v1` | OpenAI-compatible NVIDIA Build API base URL. |
| `NVIDIA_API_KEY` | *(empty)* | Your private NVIDIA Build API key. |
| `NVIDIA_MODEL` | `nvidia/nemotron-3.5-super-vl-120b-a12b` | Default Nemotron model ID. |
| `NVIDIA_TIMEOUT_SECONDS` | `90` | HTTP timeout per model request. |
| `NVIDIA_MAX_RETRIES` | `3` | Retry count with exponential backoff on transient errors / 429s. |
| `OLLAMA_ENABLED` | `false` | Enables local Ollama fallback provider in UI & gateway. |
| `OLLAMA_BASE_URL` | `http://localhost:11434/v1` | OpenAI-compatible Ollama endpoint. |
| `OLLAMA_MODEL` | `llama3.2` | Default local Ollama model name. |
| `MAX_CONTEXT_TOKENS` | `16000` | Token budget for system prompt + conversation history trimming. |
| `MAX_RESPONSE_TOKENS` | `4096` | Max output tokens requested per completion. |
| `COMMAND_TIMEOUT_SECONDS` | `45` | Timeout for approved PowerShell commands. |
| `MAX_OUTPUT_BYTES` | `65536` | Truncation cap for terminal stdout/stderr capture. |
| `MAX_UPLOAD_MB` | `25` | Max upload size per file (PDF, PNG, JPG, JPEG, Office/text) in MB. |
| `MAX_PDF_PAGES` | `100` | Maximum PDF page count accepted during extraction. |
| `NVIDIA_VISION_MODEL` | `nvidia/nemotron-3.5-super-vl-120b-a12b` | Vision-capable NVIDIA model used for diagrams, charts, and screenshots. |
| `TESSERACT_CMD` | *(auto-detected)* | Optional explicit path to `tesseract.exe` if not in `PATH` or default Windows install dir. |

---

## Running & Stopping

- **Start backend & frontend:**
  ```powershell
  .\scripts\start.ps1
  ```
  - Frontend UI: `http://localhost:3000`
  - Backend API: `http://127.0.0.1:8000` (Swagger docs at `http://127.0.0.1:8000/docs`)
- **Stop cleanly:**
  ```powershell
  .\scripts\stop.ps1
  ```
  Stops only the tracked backend and frontend PIDs stored in `.pids/`.

---

## Using TOM AI

1. **Projects & Local Workspace Access:**
   - Open **Projects** to create a fresh project (provisioned in `data/projects/project_<id>`) or import an existing local folder (never overwrites existing files).
   - Manage read/write/execute/Git folder permissions in **Settings -> Authorized Workspace Directories**.
2. **Chat & 9 Specialized Agents:**
   - Switch modes directly in the TOM AI composer or run agents from **AI Agents**: `General Assistant`, `Software Architect`, `Project Planner`, `Database Engineer`, `Backend Engineer`, `Frontend Engineer`, `AI/ML Engineer`, `Code Reviewer`, `Security Engineer`, and `Autonomous Task Agent`.
3. **Approval-Gated Autonomous Actions:**
   - File modifications, non-readonly PowerShell commands, Git branch creation, and Git commits queue interactive **Approval Cards** showing affected files, command previews, and risk levels (`low` / `medium` / `high`) before executing.
   - Destructive system commands, path traversal (`..`), symlink escapes, `.env` access, and automatic `git push` are blocked.
4. **Multimodal Document Intelligence:**
   - Upload **PDFs** (text-based or scanned), **PNG/JPG/JPEG** images, screenshots, diagrams, flowcharts, DOCX, PPTX, XLSX, Markdown, or source files via **Chat** (drag-and-drop / multi-file attach) or **Documents**.
   - Uses **PyMuPDF** for page-linked text & embedded image extraction, **pdfplumber** for structured tables, **Tesseract OCR** (with optional **PaddleOCR**) for scanned pages & images, **NVIDIA Vision** (`NVIDIA_VISION_MODEL`) for charts/diagrams, and **SQLite FTS5** for project-isolated search with `[filename, Page X]` citations.
   - REST endpoints under `/api/documents`: `POST /upload`, `GET /`, `GET /{id}`, `GET /{id}/status`, `GET /{id}/pages`, `GET /{id}/images`, `POST /{id}/reprocess`, `DELETE /{id}`, `POST /search`.
   - **Local OCR prerequisites:** Install [Tesseract OCR](https://github.com/UB-Mannheim/tesseract/wiki) on Windows (or set `TESSERACT_CMD` in `.env`); Python dependencies (`pymupdf`, `pdfplumber`, `pytesseract`, `Pillow`) are listed in `backend/requirements.txt`. Optional `paddleocr` is used automatically if installed.
5. **AI Usage Analytics & Dark Mode:**
   - Open **AI Usage** in the sidebar to view daily/weekly/monthly token charts, model/project breakdowns, user-defined local budgets & alerts, NVIDIA HTTP 429 rate-limit monitoring, and CSV export.
   - Use the **Dark mode / Light mode** button in the sidebar to switch themes across all pages.

---

## Main Backend API Endpoints

- **Health & Auth:** `GET /api/health`, `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`
- **Projects & Workspace:** `GET/POST /api/projects`, `GET/PUT/DELETE /api/projects/{id}`, `POST /api/workspace/inspect`, `POST /api/workspace/search`, `POST /api/workspace/read`, `POST /api/workspace/write`, `POST /api/workspace/compare`
- **Chat & Agents:** `POST /api/chat`, `POST /api/chat/stream`, `GET/DELETE /api/conversations`, `GET /api/agents`, `POST /api/agents/run`
- **Tasks, Approvals & Files:** `GET/POST /api/tasks`, `PATCH/DELETE /api/tasks/{id}`, `GET /api/approvals`, `POST /api/approvals/{id}/approve`, `POST /api/approvals/{id}/reject`, `POST /api/files/upload`, `GET /api/files`, `POST /api/files/{id}/analyze`
- **Terminal & Git:** `POST /api/terminal/preview`, `POST /api/terminal/request-approval`, `POST /api/terminal/execute`, `GET /api/git/status`, `GET /api/git/diff`, `GET /api/git/log`, `POST /api/git/branch`, `POST /api/git/commit`
- **Settings & Usage Analytics:** `GET /api/settings`, `PUT /api/settings/provider`, `POST /api/settings/test-provider`, `GET /api/usage/summary`, `GET /api/usage/daily`, `GET /api/usage/weekly`, `GET /api/usage/monthly`, `GET /api/usage/models`, `GET /api/usage/projects`, `GET /api/usage/history`, `GET/PUT /api/usage/budget`, `GET /api/usage/rate-limits`, `GET /api/usage/export`

---

## Running Tests

Backend (`pytest`):

```powershell
cd backend
.\.venv\Scripts\python.exe -m pytest -v
```

Frontend build & unit tests (`tsc`, `vite build`, `vitest`):

```powershell
cd frontend
npm run build
npm test
```

---

## Troubleshooting

- **`ERR_CONNECTION_REFUSED` on `localhost:3000`:** Ensure you started the app via `.\scripts\start.ps1` and check `data\logs\hackathon_ai.log`.
- **NVIDIA connection test fails (401/403):** Re-generate your key on [NVIDIA Build](https://build.nvidia.com/) and re-save it in **Settings** or `.env`.
- **NVIDIA endpoint unreachable / rate-limited (429):** Check internet connectivity, monitor 429s in **AI Usage**, or enable local **Ollama** in **Settings**.
- **Workspace access denied (403):** Confirm the target folder is authorized for that project under **Settings -> Authorized Workspace Directories**.
