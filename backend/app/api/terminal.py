"""Terminal preview, approval request, execution, and cancellation endpoints."""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.api.deps import get_owned_project
from app.core.security import get_current_user
from app.database.session import get_db
from app.models.entities import ToolExecution, User
from app.schemas.schemas import TerminalExecuteRequest, TerminalPreviewRequest
from app.services.approvals import create_approval_request
from app.tools.terminal import (
    cancel_terminal_execution,
    execute_terminal_command,
    preview_terminal_command,
)

router = APIRouter(prefix="/api/terminal", tags=["terminal"])


@router.post("/preview")
def preview_command(
    payload: TerminalPreviewRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    project = get_owned_project(db, payload.project_id, current_user.id)
    return preview_terminal_command(
        db, project, current_user.id, payload.command, payload.working_directory, payload.explanation
    )


@router.post("/request-approval")
def request_command_approval(
    payload: TerminalPreviewRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    project = get_owned_project(db, payload.project_id, current_user.id)
    preview = preview_terminal_command(
        db, project, current_user.id, payload.command, payload.working_directory, payload.explanation
    )
    if preview["is_blocked"]:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=preview["block_reason"])

    approval = create_approval_request(
        db=db,
        user_id=current_user.id,
        project_id=project.id,
        action_type="terminal_command",
        title=f"Run command: {payload.command[:80]}",
        description=preview["explanation"],
        files_affected=[],
        command_preview=payload.command,
        payload={"command": payload.command, "working_directory": payload.working_directory},
        expected_result="Execute PowerShell command in authorized project directory.",
        risk_level=preview["risk_level"],
    )
    return {"approval_id": approval.id, "risk_level": approval.risk_level, "status": approval.status}


@router.post("/execute")
def execute_command(
    payload: TerminalExecuteRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    project = get_owned_project(db, payload.project_id, current_user.id)
    rec = execute_terminal_command(
        db,
        project,
        current_user.id,
        payload.command,
        payload.working_directory,
        approval_id=payload.approval_id,
    )
    return {
        "id": rec.id,
        "status": rec.status,
        "exit_code": rec.exit_code,
        "stdout": rec.stdout,
        "stderr": rec.stderr,
        "duration_ms": rec.duration_ms,
        "working_directory": rec.working_directory,
    }


@router.get("/executions/{execution_id}")
def get_execution(
    execution_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rec = (
        db.query(ToolExecution)
        .filter(ToolExecution.id == execution_id, ToolExecution.user_id == current_user.id)
        .first()
    )
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Execution record not found.")
    return {
        "id": rec.id,
        "project_id": rec.project_id,
        "tool_name": rec.tool_name,
        "command_or_args": rec.command_or_args,
        "status": rec.status,
        "exit_code": rec.exit_code,
        "stdout": rec.stdout,
        "stderr": rec.stderr,
        "duration_ms": rec.duration_ms,
        "created_at": rec.created_at,
        "completed_at": rec.completed_at,
    }


@router.post("/executions/{execution_id}/cancel")
def cancel_execution(
    execution_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    rec = (
        db.query(ToolExecution)
        .filter(ToolExecution.id == execution_id, ToolExecution.user_id == current_user.id)
        .first()
    )
    if not rec:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Execution record not found.")
    cancelled = cancel_terminal_execution(execution_id)
    if cancelled:
        rec.status = "cancelled"
        db.commit()
    return {"cancelled": cancelled, "status": rec.status}
