"""Secure PowerShell terminal execution with preview, timeout, truncation, and cancellation."""

from __future__ import annotations

import subprocess
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.core.config import get_settings, scrub_secrets
from app.models.entities import ApprovalRequest, Project, ToolExecution
from app.security.commands import CommandAssessment, assess_command
from app.security.paths import get_project_authorized_root, resolve_safe_workspace_path

_ACTIVE_PROCESSES: Dict[int, subprocess.Popen] = {}
_PROCESS_LOCK = threading.Lock()


def preview_terminal_command(
    db: Session,
    project: Project,
    user_id: int,
    command: str,
    working_directory: str | None = None,
    explanation: str = "",
) -> Dict:
    """Validate workspace directory and assess command safety before execution."""
    root, _ = get_project_authorized_root(db, project, user_id, required_access="execute")
    workdir = resolve_safe_workspace_path(root, working_directory or ".", allow_nonexistent=False)
    if not workdir.is_dir():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Working directory must be a folder.")

    assessment: CommandAssessment = assess_command(command, explanation)
    return {
        "command": assessment.command,
        "working_directory": str(workdir),
        "risk_level": assessment.risk_level,
        "requires_approval": assessment.requires_approval,
        "is_blocked": assessment.is_blocked,
        "block_reason": assessment.block_reason,
        "explanation": assessment.explanation,
    }


def execute_terminal_command(
    db: Session,
    project: Project,
    user_id: int,
    command: str,
    working_directory: str | None = None,
    approval_id: int | None = None,
) -> ToolExecution:
    """Execute a validated PowerShell command inside an authorized project directory."""
    settings = get_settings()
    root, _ = get_project_authorized_root(db, project, user_id, required_access="execute")
    workdir = resolve_safe_workspace_path(root, working_directory or ".", allow_nonexistent=False)
    assessment = assess_command(command)

    if assessment.is_blocked:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=assessment.block_reason)

    if assessment.requires_approval:
        if not approval_id:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="This command has side effects and requires explicit user approval first.",
            )
        approval = (
            db.query(ApprovalRequest)
            .filter(
                ApprovalRequest.id == approval_id,
                ApprovalRequest.user_id == user_id,
                ApprovalRequest.project_id == project.id,
            )
            .first()
        )
        if not approval or approval.status not in ("approved", "executed"):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Approval request is missing or not approved.",
            )

    record = ToolExecution(
        project_id=project.id,
        user_id=user_id,
        approval_request_id=approval_id,
        tool_name="terminal_execute",
        command_or_args=command,
        working_directory=str(workdir),
        risk_level=assessment.risk_level,
        status="running",
    )
    db.add(record)
    db.commit()
    db.refresh(record)

    start = time.perf_counter()
    max_bytes = settings.max_output_bytes
    timeout = settings.command_timeout_seconds

    try:
        proc = subprocess.Popen(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", command],
            cwd=str(workdir),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        with _PROCESS_LOCK:
            _ACTIVE_PROCESSES[record.id] = proc

        try:
            stdout_raw, stderr_raw = proc.communicate(timeout=timeout)
            exit_code = proc.returncode
            status_val = "completed" if exit_code == 0 else "failed"
        except subprocess.TimeoutExpired:
            proc.kill()
            stdout_raw, stderr_raw = proc.communicate()
            exit_code = -1
            stderr_raw = (stderr_raw or "") + f"\n[Command timed out after {timeout}s]"
            status_val = "timeout"
        finally:
            with _PROCESS_LOCK:
                _ACTIVE_PROCESSES.pop(record.id, None)

        stdout_clean = scrub_secrets((stdout_raw or "")[:max_bytes])
        stderr_clean = scrub_secrets((stderr_raw or "")[:max_bytes])
        if len(stdout_raw or "") > max_bytes:
            stdout_clean += "\n... [output truncated]"

        record.stdout = stdout_clean
        record.stderr = stderr_clean
        record.exit_code = exit_code
        record.status = status_val
        record.duration_ms = int((time.perf_counter() - start) * 1000)
        record.completed_at = datetime.now(timezone.utc)
        db.commit()
        db.refresh(record)
        return record
    except Exception as exc:
        record.status = "failed"
        record.stderr = scrub_secrets(str(exc))
        record.duration_ms = int((time.perf_counter() - start) * 1000)
        record.completed_at = datetime.now(timezone.utc)
        db.commit()
        db.refresh(record)
        return record


def cancel_terminal_execution(execution_id: int) -> bool:
    """Terminate an active terminal execution process by ID."""
    with _PROCESS_LOCK:
        proc = _ACTIVE_PROCESSES.get(execution_id)
        if not proc:
            return False
        proc.terminate()
        return True
