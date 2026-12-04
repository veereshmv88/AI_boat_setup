"""Controlled local filesystem tools scoped to authorized project workspaces."""

from __future__ import annotations

import difflib
import os
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.models.entities import Project, ToolExecution
from app.security.paths import get_project_authorized_root, resolve_safe_workspace_path

IGNORED_DIRS = {
    ".git",
    "node_modules",
    ".venv",
    "venv",
    "__pycache__",
    ".pytest_cache",
    "dist",
    "build",
    ".next",
}


def _record_tool_execution(
    db: Session,
    project_id: int,
    user_id: int,
    tool_name: str,
    args: str,
    workdir: Path,
    risk_level: str = "low",
    stdout: str = "",
    approval_id: int | None = None,
) -> None:
    entry = ToolExecution(
        project_id=project_id,
        user_id=user_id,
        approval_request_id=approval_id,
        tool_name=tool_name,
        command_or_args=args[:1000],
        working_directory=str(workdir),
        risk_level=risk_level,
        status="completed",
        stdout=stdout[:4000],
        stderr="",
        exit_code=0,
        duration_ms=1,
        completed_at=datetime.now(timezone.utc),
    )
    db.add(entry)
    db.commit()


def inspect_workspace(
    db: Session,
    project: Project,
    user_id: int,
    relative_path: str = ".",
    max_depth: int = 3,
) -> Dict[str, Any]:
    """Inspect directory tree and language breakdown inside an authorized workspace."""
    root, _ = get_project_authorized_root(db, project, user_id, required_access="read")
    target = resolve_safe_workspace_path(root, relative_path, allow_nonexistent=False)

    if not target.is_dir():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Target is not a directory.")

    entries: List[Dict[str, Any]] = []
    ext_counts: Dict[str, int] = {}
    total_files = 0
    total_dirs = 0

    def walk(current: Path, depth: int) -> None:
        nonlocal total_files, total_dirs
        if depth > max_depth or len(entries) >= 500:
            return
        try:
            items = sorted(current.iterdir(), key=lambda p: (not p.is_dir(), p.name.lower()))
        except PermissionError:
            return

        for item in items:
            if item.name in IGNORED_DIRS:
                continue
            rel = item.relative_to(root).as_posix()
            if item.is_dir():
                total_dirs += 1
                entries.append({"path": rel, "name": item.name, "type": "dir", "depth": depth})
                walk(item, depth + 1)
            else:
                total_files += 1
                ext = item.suffix.lower() or "(no ext)"
                ext_counts[ext] = ext_counts.get(ext, 0) + 1
                entries.append(
                    {
                        "path": rel,
                        "name": item.name,
                        "type": "file",
                        "size": item.stat().st_size,
                        "depth": depth,
                    }
                )

    walk(target, 1)
    _record_tool_execution(
        db,
        project.id,
        user_id,
        "workspace_inspect",
        f"path={relative_path}, max_depth={max_depth}",
        root,
        "low",
        f"Found {total_files} files in {total_dirs} dirs",
    )
    return {
        "root_directory": str(root),
        "inspected_path": target.relative_to(root).as_posix() if target != root else ".",
        "total_files": total_files,
        "total_dirs": total_dirs,
        "extensions": ext_counts,
        "entries": entries,
    }


def read_workspace_file(
    db: Session,
    project: Project,
    user_id: int,
    relative_path: str,
    max_bytes: int = 200_000,
) -> Dict[str, Any]:
    """Read a text file from an authorized workspace."""
    root, _ = get_project_authorized_root(db, project, user_id, required_access="read")
    target = resolve_safe_workspace_path(root, relative_path, allow_nonexistent=False)

    if not target.is_file():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Target is not a file.")

    raw = target.read_bytes()
    truncated = len(raw) > max_bytes
    text = raw[:max_bytes].decode("utf-8", errors="replace")
    rel = target.relative_to(root).as_posix()

    _record_tool_execution(
        db, project.id, user_id, "file_read", rel, root, "low", f"Read {len(text)} chars"
    )
    return {
        "path": rel,
        "size": len(raw),
        "truncated": truncated,
        "content": text,
    }


def write_workspace_file(
    db: Session,
    project: Project,
    user_id: int,
    relative_path: str,
    content: str,
    approval_id: int | None = None,
) -> Dict[str, Any]:
    """Create or update a file in an authorized workspace."""
    root, _ = get_project_authorized_root(db, project, user_id, required_access="write")
    target = resolve_safe_workspace_path(root, relative_path, allow_nonexistent=True)

    existed = target.exists()
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(content, encoding="utf-8")
    rel = target.relative_to(root).as_posix()

    _record_tool_execution(
        db,
        project.id,
        user_id,
        "file_update" if existed else "file_create",
        rel,
        root,
        "medium",
        f"{'Updated' if existed else 'Created'} {rel} ({len(content)} chars)",
        approval_id=approval_id,
    )
    return {
        "path": rel,
        "action": "updated" if existed else "created",
        "bytes": len(content.encode("utf-8")),
    }


def create_workspace_directory(
    db: Session,
    project: Project,
    user_id: int,
    relative_path: str,
    approval_id: int | None = None,
) -> Dict[str, Any]:
    """Create a directory inside an authorized workspace."""
    root, _ = get_project_authorized_root(db, project, user_id, required_access="write")
    target = resolve_safe_workspace_path(root, relative_path, allow_nonexistent=True)
    target.mkdir(parents=True, exist_ok=True)
    rel = target.relative_to(root).as_posix()
    _record_tool_execution(db, project.id, user_id, "dir_create", rel, root, "medium", f"Created dir {rel}", approval_id)
    return {"path": rel, "action": "created"}


def rename_workspace_path(
    db: Session,
    project: Project,
    user_id: int,
    source_path: str,
    dest_path: str,
    approval_id: int | None = None,
) -> Dict[str, Any]:
    """Rename or move a file/directory within an authorized workspace."""
    root, _ = get_project_authorized_root(db, project, user_id, required_access="write")
    src = resolve_safe_workspace_path(root, source_path, allow_nonexistent=False)
    dst = resolve_safe_workspace_path(root, dest_path, allow_nonexistent=True)
    dst.parent.mkdir(parents=True, exist_ok=True)
    src.rename(dst)
    _record_tool_execution(
        db, project.id, user_id, "file_rename", f"{source_path} -> {dest_path}", root, "medium", "Renamed", approval_id
    )
    return {"source": src.relative_to(root).as_posix(), "destination": dst.relative_to(root).as_posix()}


def copy_workspace_file(
    db: Session,
    project: Project,
    user_id: int,
    source_path: str,
    dest_path: str,
    approval_id: int | None = None,
) -> Dict[str, Any]:
    """Copy a file within an authorized workspace."""
    root, _ = get_project_authorized_root(db, project, user_id, required_access="write")
    src = resolve_safe_workspace_path(root, source_path, allow_nonexistent=False)
    if not src.is_file():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Source must be a file.")
    dst = resolve_safe_workspace_path(root, dest_path, allow_nonexistent=True)
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dst)
    _record_tool_execution(
        db, project.id, user_id, "file_copy", f"{source_path} -> {dest_path}", root, "medium", "Copied", approval_id
    )
    return {"source": src.relative_to(root).as_posix(), "destination": dst.relative_to(root).as_posix()}


def compare_file_versions(
    db: Session,
    project: Project,
    user_id: int,
    relative_path: str,
    proposed_content: str,
) -> Dict[str, Any]:
    """Produce a unified diff between an existing workspace file and proposed content."""
    root, _ = get_project_authorized_root(db, project, user_id, required_access="read")
    target = resolve_safe_workspace_path(root, relative_path, allow_nonexistent=True)
    existing_lines: List[str] = []
    if target.exists() and target.is_file():
        existing_lines = target.read_text(encoding="utf-8", errors="replace").splitlines(keepends=True)
    proposed_lines = proposed_content.splitlines(keepends=True)
    diff = "".join(
        difflib.unified_diff(
            existing_lines,
            proposed_lines,
            fromfile=f"a/{relative_path}",
            tofile=f"b/{relative_path}",
        )
    )
    return {"path": relative_path, "has_changes": bool(diff), "diff": diff}


def search_workspace_code(
    db: Session,
    project: Project,
    user_id: int,
    query: str,
    relative_path: str = ".",
    case_sensitive: bool = False,
    max_matches: int = 100,
) -> Dict[str, Any]:
    """Search filenames and text content inside an authorized workspace."""
    root, _ = get_project_authorized_root(db, project, user_id, required_access="read")
    target = resolve_safe_workspace_path(root, relative_path, allow_nonexistent=False)

    needle = query if case_sensitive else query.lower()
    file_matches: List[str] = []
    content_matches: List[Dict[str, Any]] = []

    for dirpath, dirnames, filenames in os.walk(target):
        dirnames[:] = [d for d in dirnames if d not in IGNORED_DIRS]
        for fname in filenames:
            full = Path(dirpath) / fname
            rel = full.relative_to(root).as_posix()
            cmp_name = fname if case_sensitive else fname.lower()
            if needle in cmp_name and len(file_matches) < max_matches:
                file_matches.append(rel)

            if full.stat().st_size > 512_000:
                continue
            try:
                text = full.read_text(encoding="utf-8")
            except (UnicodeDecodeError, OSError):
                continue

            for lineno, line in enumerate(text.splitlines(), start=1):
                hay = line if case_sensitive else line.lower()
                if needle in hay:
                    content_matches.append(
                        {"path": rel, "line": lineno, "text": line.strip()[:240]}
                    )
                    if len(content_matches) >= max_matches:
                        break
        if len(content_matches) >= max_matches:
            break

    _record_tool_execution(
        db,
        project.id,
        user_id,
        "workspace_search",
        query,
        root,
        "low",
        f"{len(file_matches)} file matches, {len(content_matches)} line matches",
    )
    return {
        "query": query,
        "file_matches": file_matches,
        "content_matches": content_matches,
    }
