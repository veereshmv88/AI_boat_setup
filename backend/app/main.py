"""FastAPI entrypoint for Hackathon AI."""

from __future__ import annotations

import time
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app.api import (
    agents,
    approvals,
    auth,
    chat,
    documents as documents_router,
    files,
    git,
    projects,
    settings as settings_router,
    tasks,
    terminal,
    usage,
)
from app.core.config import BUNDLE_ROOT, get_settings, scrub_secrets
from app.core.logging import logger
from app.database.session import init_db


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    logger.info("Hackathon AI backend initialized.")
    yield
    logger.info("Hackathon AI backend shutting down.")


app = FastAPI(
    title="Pikachu",
    description="Pikachu AI Assistant powered by NVIDIA Nemotron",
    version="1.0.0",
    lifespan=lifespan,
)

cfg = get_settings()
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        cfg.frontend_url,
        "http://127.0.0.1:3000",
        "http://localhost:3000",
        "http://localhost",
        "https://localhost",
        "capacitor://localhost",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def request_logging_middleware(request: Request, call_next):
    start = time.perf_counter()
    try:
        response = await call_next(request)
        duration_ms = int((time.perf_counter() - start) * 1000)
        logger.info("%s %s -> %s (%dms)", request.method, request.url.path, response.status_code, duration_ms)
        return response
    except Exception as exc:
        logger.exception("Unhandled server error on %s %s: %s", request.method, request.url.path, scrub_secrets(str(exc)))
        return JSONResponse(status_code=500, content={"detail": "Internal server error."})


@app.get("/api/health")
def health_check():
    s = get_settings()
    return {
        "status": "ok",
        "app": s.app_name,
        "primary_provider": "nvidia",
        "nvidia_configured": bool(s.nvidia_api_key),
        "default_model": s.nvidia_model,
        "ollama_enabled": s.ollama_enabled,
    }


app.include_router(auth.router)
app.include_router(projects.router)
app.include_router(chat.router)
app.include_router(agents.router)
app.include_router(tasks.router)
app.include_router(files.router)
app.include_router(documents_router.router)
app.include_router(approvals.router)
app.include_router(terminal.router)
app.include_router(git.router)
app.include_router(settings_router.router)
app.include_router(usage.router)

FRONTEND_DIST_DIR = BUNDLE_ROOT / "frontend" / "dist"
if (FRONTEND_DIST_DIR / "index.html").exists():
    assets_dir = FRONTEND_DIST_DIR / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="frontend-assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_spa(full_path: str):
        candidate = FRONTEND_DIST_DIR / full_path
        if full_path and candidate.exists() and candidate.is_file():
            return FileResponse(str(candidate))
        return FileResponse(str(FRONTEND_DIST_DIR / "index.html"))
