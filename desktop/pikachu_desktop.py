"""Native Windows Desktop launcher for Pikachu AI with persistent device session."""

from __future__ import annotations

import ctypes
import socket
import sys
import threading
import time
import urllib.request
from pathlib import Path

IS_FROZEN = bool(getattr(sys, "frozen", False))
REPO_ROOT = Path(__file__).resolve().parents[1]
BUNDLE_ROOT = Path(getattr(sys, "_MEIPASS", REPO_ROOT))
BACKEND_DIR = REPO_ROOT / "backend"
if not IS_FROZEN and str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.core.config import DATA_DIR  # noqa: E402

# pythonw.exe / --windowed EXE has sys.stdout/stderr = None on Windows; redirect to a log file.
_LOG_DIR = DATA_DIR / "logs"
_LOG_DIR.mkdir(parents=True, exist_ok=True)
if sys.stdout is None:
    sys.stdout = open(_LOG_DIR / "desktop.log", "a", encoding="utf-8", buffering=1)
if sys.stderr is None:
    sys.stderr = open(_LOG_DIR / "desktop.log", "a", encoding="utf-8", buffering=1)

import uvicorn  # noqa: E402
import webview  # noqa: E402

from app.database.session import init_db  # noqa: E402
from app.main import app  # noqa: E402

DESKTOP_PORT = 8000


def _is_pikachu_running(port: int = DESKTOP_PORT) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=1.0) as resp:
            return resp.status == 200
    except Exception:
        return False


def _is_port_free(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        return s.connect_ex(("127.0.0.1", port)) != 0


def _wait_for_server(url: str, timeout_s: float = 15.0) -> None:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1.5) as resp:
                if resp.status == 200:
                    return
        except Exception:
            time.sleep(0.15)


def main() -> None:
    if sys.platform == "win32":
        try:
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("Pikachu.AI.Desktop")
        except Exception:
            pass

    init_db()
    port = DESKTOP_PORT
    server: uvicorn.Server | None = None

    if _is_pikachu_running(port):
        if sys.platform == "win32":
            try:
                user32 = ctypes.windll.user32
                hwnd = user32.FindWindowW(None, "Pikachu")
                if hwnd:
                    user32.ShowWindow(hwnd, 9)  # SW_RESTORE
                    user32.SetForegroundWindow(hwnd)
                    return
            except Exception:
                pass
        return

    if not _is_port_free(port):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(("127.0.0.1", 0))
            port = int(s.getsockname()[1])

    server = uvicorn.Server(
        uvicorn.Config(
            app,
            host="127.0.0.1",
            port=port,
            log_level="warning",
            access_log=False,
        )
    )
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    _wait_for_server(f"http://127.0.0.1:{port}/api/health")

    profile_dir = DATA_DIR / "desktop_profile"
    profile_dir.mkdir(parents=True, exist_ok=True)

    base_url = f"http://127.0.0.1:{port}"
    webview.create_window(
        "Pikachu",
        base_url,
        width=1280,
        height=840,
        min_size=(920, 620),
    )
    ico_path = BUNDLE_ROOT / "desktop" / "pikachu.ico"
    if not ico_path.exists():
        ico_path = REPO_ROOT / "desktop" / "pikachu.ico"
    png_path = BUNDLE_ROOT / "frontend" / "dist" / "tom-icon.png"
    if not ico_path.exists() and png_path.exists():
        try:
            from PIL import Image

            Image.open(png_path).save(
                ico_path, format="ICO", sizes=[(256, 256), (64, 64), (32, 32), (16, 16)]
            )
        except Exception:
            pass

    def _apply_win32_icon() -> None:
        if sys.platform != "win32" or not ico_path.exists():
            return
        try:
            user32 = ctypes.windll.user32
            hwnd = user32.FindWindowW(None, "Pikachu")
            for _ in range(20):
                if hwnd:
                    break
                time.sleep(0.1)
                hwnd = user32.FindWindowW(None, "Pikachu")
            if hwnd:
                IMAGE_ICON = 1
                LR_LOADFROMFILE = 0x0010
                WM_SETICON = 0x0080
                hicon_big = user32.LoadImageW(0, str(ico_path), IMAGE_ICON, 256, 256, LR_LOADFROMFILE)
                hicon_small = user32.LoadImageW(0, str(ico_path), IMAGE_ICON, 32, 32, LR_LOADFROMFILE)
                if hicon_big:
                    user32.SendMessageW(hwnd, WM_SETICON, 1, hicon_big)
                if hicon_small:
                    user32.SendMessageW(hwnd, WM_SETICON, 0, hicon_small)
        except Exception:
            pass

    # private_mode=False + storage_path keeps localStorage & login session persistent on this device
    webview.start(
        _apply_win32_icon,
        private_mode=False,
        storage_path=str(profile_dir),
        icon=str(ico_path) if ico_path.exists() else None,
    )
    if server is not None:
        server.should_exit = True


if __name__ == "__main__":
    main()
