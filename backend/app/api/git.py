"""Git inspection and approval-gated branch/commit endpoints."""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.api.deps import get_owned_project
from app.core.security import get_current_user
from app.database.session import get_db
from app.models.entities import User
from app.schemas.schemas import GitBranchCreateRequest, GitCommitRequest
from app.services.approvals import create_approval_request
from app.tools.git_tools import (
    git_create_branch,
    git_diff,
    git_log,
    git_stage_and_commit,
    git_status,
)

router = APIRouter(prefix="/api/git", tags=["git"])


@router.get("/status")
def get_git_status(
    project_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    project = get_owned_project(db, project_id, current_user.id)
    return git_status(db, project, current_user.id)


@router.get("/diff")
def get_git_diff(
    project_id: int,
    staged: bool = False,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    project = get_owned_project(db, project_id, current_user.id)
    return git_diff(db, project, current_user.id, staged=staged)


@router.get("/log")
def get_git_log(
    project_id: int,
    limit: int = 20,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    project = get_owned_project(db, project_id, current_user.id)
    return git_log(db, project, current_user.id, limit=limit)


@router.post("/branch")
def create_branch(
    payload: GitBranchCreateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    project = get_owned_project(db, payload.project_id, current_user.id)
    if payload.approval_id:
        return git_create_branch(
            db, project, current_user.id, payload.branch_name, payload.checkout, payload.approval_id
        )

    approval = create_approval_request(
        db=db,
        user_id=current_user.id,
        project_id=project.id,
        action_type="git_branch",
        title=f"Create Git branch: {payload.branch_name}",
        description=f"Create branch '{payload.branch_name}' (checkout={payload.checkout}).",
        files_affected=[],
        command_preview=f"git {'checkout -b' if payload.checkout else 'branch'} {payload.branch_name}",
        payload={"branch_name": payload.branch_name, "checkout": payload.checkout},
        expected_result=f"New branch {payload.branch_name} created locally.",
        risk_level="medium",
    )
    return {"requires_approval": True, "approval_id": approval.id, "status": approval.status}


@router.post("/commit")
def commit_changes(
    payload: GitCommitRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    project = get_owned_project(db, payload.project_id, current_user.id)
    if payload.approval_id:
        return git_stage_and_commit(
            db,
            project,
            current_user.id,
            payload.message,
            payload.files,
            payload.stage_all,
            payload.approval_id,
        )

    target_desc = "all modified files" if payload.stage_all else ", ".join(payload.files)
    approval = create_approval_request(
        db=db,
        user_id=current_user.id,
        project_id=project.id,
        action_type="git_commit",
        title=f"Git commit: {payload.message[:60]}",
        description=f"Stage {target_desc} and create a local Git commit.",
        files_affected=payload.files if not payload.stage_all else ["(all staged changes)"],
        command_preview=f'git commit -m "{payload.message}"',
        payload={
            "message": payload.message,
            "files": payload.files,
            "stage_all": payload.stage_all,
        },
        expected_result="Changes committed locally (never pushed automatically).",
        risk_level="medium",
    )
    return {"requires_approval": True, "approval_id": approval.id, "status": approval.status}
