"""Approval workflow creation and safe execution of approved actions."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import HTTPException, status
from sqlalchemy.orm import Session

from app.models.entities import ApprovalRequest, Project
from app.tools.filesystem import (
    copy_workspace_file,
    create_workspace_directory,
    rename_workspace_path,
    write_workspace_file,
)
from app.tools.git_tools import git_create_branch, git_stage_and_commit
from app.tools.terminal import execute_terminal_command


def create_approval_request(
    db: Session,
    user_id: int,
    project_id: Optional[int],
    action_type: str,
    title: str,
    description: str,
    files_affected: List[str],
    command_preview: Optional[str],
    payload: Dict[str, Any],
    expected_result: str,
    risk_level: str = "medium",
    conversation_id: Optional[int] = None,
) -> ApprovalRequest:
    """Persist a pending approval card for user review."""
    req = ApprovalRequest(
        project_id=project_id,
        user_id=user_id,
        conversation_id=conversation_id,
        action_type=action_type,
        title=title[:255],
        description=description,
        files_affected_json=json.dumps(files_affected),
        command_preview=command_preview,
        payload_json=json.dumps(payload),
        expected_result=expected_result,
        risk_level=risk_level,
        status="pending",
    )
    db.add(req)
    db.commit()
    db.refresh(req)
    return req


def approve_and_execute(db: Session, approval: ApprovalRequest, user_id: int) -> ApprovalRequest:
    """Mark an approval request approved and execute its payload safely."""
    if approval.status != "pending":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Approval request is already '{approval.status}'.",
        )

    approval.status = "approved"
    approval.reviewed_at = datetime.now(timezone.utc)
    db.commit()

    payload = json.loads(approval.payload_json or "{}")
    project: Optional[Project] = None
    if approval.project_id:
        project = (
            db.query(Project)
            .filter(Project.id == approval.project_id, Project.owner_id == user_id)
            .first()
        )
        if not project:
            approval.status = "failed"
            approval.execution_output = "Associated project not found or access denied."
            db.commit()
            db.refresh(approval)
            return approval

    try:
        output: Any = {}
        action = approval.action_type

        if action == "file_write" and project:
            output = write_workspace_file(
                db,
                project,
                user_id,
                payload["relative_path"],
                payload["content"],
                approval_id=approval.id,
            )
        elif action == "dir_create" and project:
            output = create_workspace_directory(
                db, project, user_id, payload["relative_path"], approval_id=approval.id
            )
        elif action == "file_rename" and project:
            output = rename_workspace_path(
                db, project, user_id, payload["source_path"], payload["dest_path"], approval_id=approval.id
            )
        elif action == "file_copy" and project:
            output = copy_workspace_file(
                db, project, user_id, payload["source_path"], payload["dest_path"], approval_id=approval.id
            )
        elif action == "terminal_command" and project:
            rec = execute_terminal_command(
                db,
                project,
                user_id,
                payload["command"],
                payload.get("working_directory"),
                approval_id=approval.id,
            )
            output = {
                "execution_id": rec.id,
                "status": rec.status,
                "exit_code": rec.exit_code,
                "stdout": rec.stdout,
                "stderr": rec.stderr,
            }
            if rec.status not in ("completed",):
                approval.status = "failed"
                approval.execution_output = json.dumps(output, indent=2)
                db.commit()
                db.refresh(approval)
                return approval
        elif action == "git_branch" and project:
            output = git_create_branch(
                db,
                project,
                user_id,
                payload["branch_name"],
                payload.get("checkout", True),
                approval_id=approval.id,
            )
        elif action == "git_commit" and project:
            output = git_stage_and_commit(
                db,
                project,
                user_id,
                payload["message"],
                payload.get("files"),
                payload.get("stage_all", False),
                approval_id=approval.id,
            )
        elif action == "autonomous_plan" and project:
            results = []
            for step in payload.get("steps", []):
                st_type = step.get("type")
                if st_type == "file_write":
                    results.append(
                        write_workspace_file(
                            db, project, user_id, step["path"], step["content"], approval_id=approval.id
                        )
                    )
                elif st_type == "dir_create":
                    results.append(
                        create_workspace_directory(db, project, user_id, step["path"], approval_id=approval.id)
                    )
                elif st_type == "terminal_command":
                    rec = execute_terminal_command(
                        db,
                        project,
                        user_id,
                        step["command"],
                        step.get("working_directory"),
                        approval_id=approval.id,
                    )
                    results.append(
                        {
                            "command": step["command"],
                            "status": rec.status,
                            "exit_code": rec.exit_code,
                            "stdout": rec.stdout[:2000],
                            "stderr": rec.stderr[:2000],
                        }
                    )
            output = {"executed_steps": results}
        else:
            output = {"message": "Approval recorded (no automated side effect handler required)."}

        approval.status = "executed"
        approval.execution_output = json.dumps(output, indent=2)
        db.commit()
        db.refresh(approval)
        return approval
    except Exception as exc:
        approval.status = "failed"
        approval.execution_output = str(exc)
        db.commit()
        db.refresh(approval)
        return approval


def reject_approval(db: Session, approval: ApprovalRequest, reason: Optional[str] = None) -> ApprovalRequest:
    """Reject or cancel a pending approval request."""
    if approval.status != "pending":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Cannot reject request in '{approval.status}' state.",
        )
    approval.status = "rejected"
    approval.reviewed_at = datetime.now(timezone.utc)
    if reason:
        approval.execution_output = f"Rejected: {reason}"
    db.commit()
    db.refresh(approval)
    return approval
