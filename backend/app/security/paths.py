"""Canonical path validation, symlink escape prevention, and workspace authorization."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Iterable, Tuple

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.core.config import REPO_ROOT
from app.models.entities import Project, WorkspacePermission

BLOCKED_SYSTEM_PREFIXES = (
    Path("C:/Windows"),
    Path("C:/Program Files"),
    Path("C:/Program Files (x86)"),
    Path("C:/ProgramData"),
)

BLOCKED_FILENAMES = {
    ".env",
    ".env.local",
    "id_rsa",
    "id_ed25519",
    "hackathon_ai.db",
}


def _is_within(child: Path, parent: Path) -> bool:
    try:
        child_norm = os.path.normcase(str(child))
        parent_norm = os.path.normcase(str(parent))
        return os.path.commonpath([child_norm, parent_norm]) == parent_norm
    except ValueError:
        return False


def _has_symlink_escape(target: Path, allowed_root: Path) -> bool:
    """Detect if any existing symlink component resolves outside allowed_root."""
    current = target
    checked = set()
    while True:
        norm = str(current)
        if norm in checked:
            break
        checked.add(norm)
        if current.exists() and current.is_symlink():
            resolved_link = Path(os.path.realpath(current))
            if not _is_within(resolved_link, allowed_root):
                return True
        if current == allowed_root or current.parent == current:
            break
        current = current.parent
    return False


def _is_sensitive_path(resolved: Path) -> bool:
    for sys_dir in BLOCKED_SYSTEM_PREFIXES:
        if _is_within(resolved, sys_dir):
            return True
    if resolved.name.lower() in BLOCKED_FILENAMES:
        return True
    # Protect Hackathon AI's own internal .env and database folder unless user explicitly inspects code
    internal_env = (REPO_ROOT / ".env").resolve()
    internal_db = (REPO_ROOT / "data" / "database").resolve()
    if resolved == internal_env or _is_within(resolved, internal_db):
        return True
    if ".ssh" in {p.lower() for p in resolved.parts}:
        return True
    return False


def get_project_authorized_root(
    db: Session,
    project: Project,
    user_id: int,
    required_access: str = "read",
) -> Tuple[Path, WorkspacePermission]:
    """Return the primary authorized workspace directory and permission row for a project."""
    perms: Iterable[WorkspacePermission] = (
        db.query(WorkspacePermission)
        .filter(
            WorkspacePermission.project_id == project.id,
            WorkspacePermission.user_id == user_id,
            WorkspacePermission.is_active.is_(True),
        )
        .all()
    )
    if not perms:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="No authorized workspace directory configured for this project.",
        )

    for perm in perms:
        has_access = (
            (required_access == "read" and perm.allow_read)
            or (required_access == "write" and perm.allow_write)
            or (required_access == "execute" and perm.allow_execute)
            or (required_access == "git" and perm.allow_git)
        )
        if has_access:
            root_path = Path(os.path.realpath(perm.directory_path))
            if not root_path.exists() or not root_path.is_dir():
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Authorized workspace path does not exist: {perm.directory_path}",
                )
            return root_path, perm

    raise HTTPException(
        status_code=status.HTTP_403_FORBIDDEN,
        detail=f"Project workspace does not have '{required_access}' permission enabled.",
    )


def resolve_safe_workspace_path(
    authorized_root: Path,
    relative_or_subpath: str,
    allow_nonexistent: bool = False,
) -> Path:
    """Resolve a path strictly inside authorized_root, blocking traversal and symlink escapes."""
    raw = (relative_or_subpath or ".").strip()
    if not raw:
        raw = "."

    # Reject explicit Windows drive / UNC escapes or null bytes
    if "\x00" in raw:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid path characters.")

    candidate = Path(raw)
    if candidate.is_absolute():
        resolved_candidate = Path(os.path.realpath(candidate))
    else:
        resolved_candidate = Path(os.path.realpath(authorized_root / candidate))

    resolved_root = Path(os.path.realpath(authorized_root))

    if not _is_within(resolved_candidate, resolved_root):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Path traversal blocked: target lies outside the authorized project workspace.",
        )

    raw_joined = candidate if candidate.is_absolute() else (resolved_root / candidate)
    if _has_symlink_escape(raw_joined, resolved_root):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Symbolic link escape blocked: symlink points outside authorized workspace.",
        )

    if _is_sensitive_path(resolved_candidate):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Access to sensitive system or secret files is blocked.",
        )

    if not allow_nonexistent and not resolved_candidate.exists():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Path not found in workspace: {relative_or_subpath}",
        )

    return resolved_candidate
