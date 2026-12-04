# TOM AI (Hackathon AI)

**Central AI Engineering Assistant | Local Autonomous Agent | NVIDIA Nemotron**

TOM AI is a local-first AI engineering workspace built for Windows 11 with a React + TypeScript + Tailwind frontend (`http://localhost:3000`), a FastAPI + SQLAlchemy + SQLite backend (`http://127.0.0.1:8000`), NVIDIA Nemotron API integration, optional local Ollama fallback, 9 specialized engineering agents, document intelligence, AI token usage analytics, dark/light theme support, and approval-gated local workspace, terminal, and Git tools.

---

## Project Structure

```text
├── frontend/                  # React + TypeScript + Vite + Tailwind CSS UI
│   ├── public/                # Static assets (tom-icon.png)
│   └── src/
│       ├── components/        # Reusable UI primitives, Markdown/Mermaid, ApprovalCard
│       ├── layouts/           # Collapsible Claude-style sidebar & AppLayout
│       ├── pages/             # Chat (TOM AI), Dashboard, Projects, Agents, Tasks, Documents, Code Review, Git & Terminal, AI Usage, Settings
│       ├── services/          # REST & SSE streaming API client
│       ├── stores/            # Zustand auth, active project & theme state
│       ├── types/             # Shared TypeScript interfaces
│       └── utils/             # Classname & helper utilities
├── backend/                   # FastAPI + SQLAlchemy + SQLite API
│   ├── app/
│   │   ├── api/               # Auth, Projects, Chat, Agents, Tasks, Files, Approvals, Terminal, Git, Settings, Usage
│   │   ├── agents/            # 9 specialized engineering agent definitions + context builder
│   │   ├── core/              # Settings, secret scrubbing, logging, JWT/bcrypt auth
│   │   ├── database/          # SQLAlchemy session & SQLite schema initialization
│   │   ├── models/            # 15 SQLAlchemy ORM tables
│   │   ├── schemas/           # Pydantic validation schemas
│   │   ├── security/          # Canonical path validation & PowerShell command classification
│   │   ├── services/          # AI gateway, document chunking/TF-IDF, approvals, usage analytics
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

No Docker or cloud hosting is required.

---

## Installation

Run the automated PowerShell setup script from the repository root:

```powershell
.\scripts\setup.ps1
```

This creates `backend\.venv`, installs Python and Node.js dependencies, creates `data/` directories, copies `.env.example` to `.env` (if missing), and initializes the local SQLite database (`data/database/hackathon_ai.db`).

---

## NVIDIA Nemotron Configuration

1. Obtain an API key from [NVIDIA Build](https://build.nvidia.com/).
2. Configure it either in your local gitignored `.env`:
   ```env
   NVIDIA_BASE_URL=https://integrate.api.nvidia.com/v1
   NVIDIA_API_KEY=your-nvidia-api-key
   NVIDIA_MODEL=nvidia/nemotron-3.5-super-vl-120b-a12b
   ```
   Or securely through the **Settings** page in the web UI (write-only; never exposed to browser responses or logs).
3. Click **Test NVIDIA Connection** in **Settings** to verify connectivity and latency.
4. Optionally enable **Local Ollama Fallback** (`http://localhost:11434/v1`) in **Settings** if you run local models via Ollama.

---

## Running & Stopping

Start both backend and frontend:

```powershell
.\scripts\start.ps1
```

Open `http://localhost:3000` in your browser.

Stop only TOM AI processes cleanly:

```powershell
.\scripts\stop.ps1
```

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
