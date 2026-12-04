"""Approval queue and audit history endpoints."""

from __future__ import annotations

import json
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.core.security import get_current_user
from app.database.session import get_db
from app.models.entities import ApprovalRequest, ToolExecution, User
from app.schemas.schemas import ApprovalDecisionRequest, ApprovalResponse
from app.services.approvals import approve_and_execute, reject_approval

router = APIRouter(tags=["approvals"])


def _to_approval_response(a: ApprovalRequest) -> ApprovalResponse:
    return ApprovalResponse(
        id=a.id,
        project_id=a.project_id,
        conversation_id=a.conversation_id,
        action_type=a.action_type,
        title=a.title,
        description=a.description,
        files_affected=json.loads(a.files_affected_json or "[]"),
        command_preview=a.command_preview,
        expected_result=a.expected_result,
        risk_level=a.risk_level,
        status=a.status,
        execution_output=a.execution_output,
        reviewed_at=a.reviewed_at,
        created_at=a.created_at,
    )


@router.get("/api/approvals", response_model=List[ApprovalResponse])
def list_approvals(
    project_id: Optional[int] = None,
    status_filter: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    q = db.query(ApprovalRequest).filter(ApprovalRequest.user_id == current_user.id)
    if project_id is not None:
        q = q.filter(ApprovalRequest.project_id == project_id)
    if status_filter:
        q = q.filter(ApprovalRequest.status == status_filter)
    items = q.order_by(ApprovalRequest.created_at.desc()).limit(100).all()
    return [_to_approval_response(a) for a in items]


@router.post("/api/approvals/{approval_id}/approve", response_model=ApprovalResponse)
def approve_request(
    approval_id: int,
    _payload: ApprovalDecisionRequest | None = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    approval = (
        db.query(ApprovalRequest)
        .filter(ApprovalRequest.id == approval_id, ApprovalRequest.user_id == current_user.id)
        .first()
    )
    if not approval:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Approval request not found.")
    updated = approve_and_execute(db, approval, current_user.id)
    return _to_approval_response(updated)


@router.post("/api/approvals/{approval_id}/reject", response_model=ApprovalResponse)
def reject_request(
    approval_id: int,
    payload: ApprovalDecisionRequest | None = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    approval = (
        db.query(ApprovalRequest)
        .filter(ApprovalRequest.id == approval_id, ApprovalRequest.user_id == current_user.id)
        .first()
    )
    if not approval:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Approval request not found.")
    updated = reject_approval(db, approval, payload.comment if payload else None)
    return _to_approval_response(updated)


@router.get("/api/audit")
def list_audit_history(
    project_id: Optional[int] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    q_exec = db.query(ToolExecution).filter(ToolExecution.user_id == current_user.id)
    if project_id is not None:
        q_exec = q_exec.filter(ToolExecution.project_id == project_id)
    execs = q_exec.order_by(ToolExecution.created_at.desc()).limit(100).all()

    return {
        "tool_executions": [
            {
                "id": e.id,
                "project_id": e.project_id,
                "approval_request_id": e.approval_request_id,
                "tool_name": e.tool_name,
                "command_or_args": e.command_or_args,
                "working_directory": e.working_directory,
                "risk_level": e.risk_level,
                "status": e.status,
                "exit_code": e.exit_code,
                "duration_ms": e.duration_ms,
                "created_at": e.created_at,
            }
            for e in execs
        ]
    }
