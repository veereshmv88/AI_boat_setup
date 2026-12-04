"""Controlled Git inspection and approval-gated write operations."""

from __future__ import annotations

import subprocess
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.core.config import scrub_secrets
from app.models.entities import ApprovalRequest, Project, ToolExecution
from app.security.paths import get_project_authorized_root


def _run_git(cwd: Path, args: List[str], timeout: int = 20) -> tuple[int, str, str]:
    proc = subprocess.run(
        ["git", *args],
        cwd=str(cwd),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=timeout,
    )
    return proc.returncode, scrub_secrets(proc.stdout or ""), scrub_secrets(proc.stderr or "")


def _ensure_git_repo(cwd: Path) -> None:
    code, out, _ = _run_git(cwd, ["rev-parse", "--is-inside-work-tree"])
    if code != 0 or out.strip() != "true":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Authorized project directory is not a Git repository.",
        )


def git_status(db: Session, project: Project, user_id: int) -> Dict[str, Any]:
    root, _ = get_project_authorized_root(db, project, user_id, required_access="git")
    _ensure_git_repo(root)
    _, branch_out, _ = _run_git(root, ["rev-parse", "--abbrev-ref", "HEAD"])
    _, porcelain, err = _run_git(root, ["status", "--porcelain"])

    changes = []
    for line in porcelain.splitlines():
        if len(line) >= 4:
            changes.append({"status": line[:2].strip() or "M", "path": line[3:].strip()})

    _, branches_raw, _ = _run_git(root, ["branch", "--list"])
    branches = [b.lstrip("* ").strip() for b in branches_raw.splitlines() if b.strip()]

    return {
        "branch": branch_out.strip(),
        "branches": branches,
        "clean": len(changes) == 0,
        "changes": changes,
        "stderr": err,
    }


def git_diff(db: Session, project: Project, user_id: int, staged: bool = False) -> Dict[str, Any]:
    root, _ = get_project_authorized_root(db, project, user_id, required_access="git")
    _ensure_git_repo(root)
    args = ["diff", "--staged"] if staged else ["diff"]
    code, out, err = _run_git(root, args)
    return {"staged": staged, "diff": out[:60000], "exit_code": code, "stderr": err}


def git_log(db: Session, project: Project, user_id: int, limit: int = 20) -> Dict[str, Any]:
    root, _ = get_project_authorized_root(db, project, user_id, required_access="git")
    _ensure_git_repo(root)
    code, out, err = _run_git(
        root,
        ["log", f"-n{min(max(limit, 1), 100)}", "--pretty=format:%H|%an|%ae|%ad|%s", "--date=iso"],
    )
    commits = []
    if code == 0:
        for line in out.splitlines():
            parts = line.split("|", 4)
            if len(parts) == 5:
                commits.append(
                    {
                        "hash": parts[0],
                        "short_hash": parts[0][:8],
                        "author": parts[1],
                        "email": parts[2],
                        "date": parts[3],
                        "message": parts[4],
                    }
                )
    return {"commits": commits, "stderr": err}


def git_create_branch(
    db: Session,
    project: Project,
    user_id: int,
    branch_name: str,
    checkout: bool = True,
    approval_id: int | None = None,
) -> Dict[str, Any]:
    root, _ = get_project_authorized_root(db, project, user_id, required_access="git")
    _ensure_git_repo(root)

    if not approval_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Creating a Git branch requires approval.",
        )
    approval = (
        db.query(ApprovalRequest)
        .filter(ApprovalRequest.id == approval_id, ApprovalRequest.user_id == user_id)
        .first()
    )
    if not approval or approval.status not in ("approved", "executed"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Branch creation not approved.")

    args = ["checkout", "-b", branch_name] if checkout else ["branch", branch_name]
    code, out, err = _run_git(root, args)
    db.add(
        ToolExecution(
            project_id=project.id,
            user_id=user_id,
            approval_request_id=approval_id,
            tool_name="git_branch",
            command_or_args="git " + " ".join(args),
            working_directory=str(root),
            risk_level="medium",
            status="completed" if code == 0 else "failed",
            stdout=out,
            stderr=err,
            exit_code=code,
            completed_at=datetime.now(timezone.utc),
        )
    )
    db.commit()
    if code != 0:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=err or "Failed to create branch.")
    return {"branch": branch_name, "checked_out": checkout, "output": out or err}


def git_stage_and_commit(
    db: Session,
    project: Project,
    user_id: int,
    message: str,
    files: List[str] | None = None,
    stage_all: bool = False,
    approval_id: int | None = None,
) -> Dict[str, Any]:
    root, _ = get_project_authorized_root(db, project, user_id, required_access="git")
    _ensure_git_repo(root)

    if not approval_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Staging and committing changes requires explicit approval.",
        )
    approval = (
        db.query(ApprovalRequest)
        .filter(ApprovalRequest.id == approval_id, ApprovalRequest.user_id == user_id)
        .first()
    )
    if not approval or approval.status not in ("approved", "executed"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Git commit not approved.")

    if stage_all:
        code, _, err = _run_git(root, ["add", "-A"])
    elif files:
        code, _, err = _run_git(root, ["add", "--", *files])
    else:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Specify files or stage_all=True.")

    if code != 0:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=err or "Git add failed.")

    code, out, err = _run_git(root, ["commit", "-m", message])
    db.add(
        ToolExecution(
            project_id=project.id,
            user_id=user_id,
            approval_request_id=approval_id,
            tool_name="git_commit",
            command_or_args=f'git commit -m "{message}"',
            working_directory=str(root),
            risk_level="medium",
            status="completed" if code == 0 else "failed",
            stdout=out,
            stderr=err,
            exit_code=code,
            completed_at=datetime.now(timezone.utc),
        )
    )
    db.commit()
    if code != 0:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=err or out or "Git commit failed.")
    return {"committed": True, "message": message, "output": out}
