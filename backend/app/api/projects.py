"""Projects, artifacts, technical decisions, and workspace permissions endpoints."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import List

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.api.deps import get_owned_project
from app.core.config import PROJECTS_DIR
from app.core.security import get_current_user
from app.database.session import get_db
from app.models.entities import (
    Project,
    ProjectArtifact,
    TechnicalDecision,
    User,
    WorkspacePermission,
)
from app.schemas.schemas import (
    ProjectArtifactCreateRequest,
    ProjectArtifactResponse,
    ProjectCreateRequest,
    ProjectResponse,
    ProjectUpdateRequest,
    TechnicalDecisionCreateRequest,
    TechnicalDecisionResponse,
    WorkspacePermissionCreateRequest,
    WorkspacePermissionResponse,
)

router = APIRouter(prefix="/api/projects", tags=["projects"])


def _to_project_response(p: Project) -> ProjectResponse:
    return ProjectResponse(
        id=p.id,
        owner_id=p.owner_id,
        name=p.name,
        description=p.description,
        problem_statement=p.problem_statement,
        tech_stack=json.loads(p.tech_stack_json or "[]"),
        status=p.status,
        root_directory=p.root_directory,
        memory_summary=p.memory_summary,
        created_at=p.created_at,
        updated_at=p.updated_at,
    )


@router.get("", response_model=List[ProjectResponse])
def list_projects(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    items = (
        db.query(Project)
        .filter(Project.owner_id == current_user.id)
        .order_by(Project.updated_at.desc())
        .all()
    )
    return [_to_project_response(p) for p in items]


@router.post("", response_model=ProjectResponse, status_code=status.HTTP_201_CREATED)
def create_project(
    payload: ProjectCreateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    resolved_dir: str | None = None
    if payload.root_directory and payload.root_directory.strip():
        candidate = Path(os.path.realpath(payload.root_directory.strip()))
        if not candidate.exists() or not candidate.is_dir():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Selected project directory does not exist: {payload.root_directory}",
            )
        resolved_dir = str(candidate)

    project = Project(
        owner_id=current_user.id,
        name=payload.name.strip(),
        description=payload.description.strip(),
        problem_statement=payload.problem_statement.strip(),
        tech_stack_json=json.dumps(payload.tech_stack),
        status=payload.status,
        root_directory=resolved_dir,
    )
    db.add(project)
    db.commit()
    db.refresh(project)

    # If no existing local folder was imported, provision an isolated folder in data/projects/{id}
    if not resolved_dir:
        default_dir = (PROJECTS_DIR / f"project_{project.id}").resolve()
        default_dir.mkdir(parents=True, exist_ok=True)
        project.root_directory = str(default_dir)
        resolved_dir = str(default_dir)
        db.commit()
        db.refresh(project)

    perm = WorkspacePermission(
        project_id=project.id,
        user_id=current_user.id,
        directory_path=resolved_dir,
        allow_read=True,
        allow_write=payload.allow_write,
        allow_execute=payload.allow_execute,
        allow_git=True,
        is_active=True,
    )
    db.add(perm)
    db.commit()

    return _to_project_response(project)


@router.get("/{project_id}", response_model=ProjectResponse)
def get_project(
    project_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    project = get_owned_project(db, project_id, current_user.id)
    return _to_project_response(project)


@router.put("/{project_id}", response_model=ProjectResponse)
def update_project(
    project_id: int,
    payload: ProjectUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    project = get_owned_project(db, project_id, current_user.id)
    if payload.name is not None:
        project.name = payload.name.strip()
    if payload.description is not None:
        project.description = payload.description
    if payload.problem_statement is not None:
        project.problem_statement = payload.problem_statement
    if payload.tech_stack is not None:
        project.tech_stack_json = json.dumps(payload.tech_stack)
    if payload.status is not None:
        project.status = payload.status
    if payload.memory_summary is not None:
        project.memory_summary = payload.memory_summary
    if payload.root_directory is not None and payload.root_directory.strip():
        candidate = Path(os.path.realpath(payload.root_directory.strip()))
        if not candidate.exists() or not candidate.is_dir():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Specified root_directory does not exist.",
            )
        project.root_directory = str(candidate)

    db.commit()
    db.refresh(project)
    return _to_project_response(project)


@router.delete("/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_project(
    project_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    project = get_owned_project(db, project_id, current_user.id)
    db.delete(project)
    db.commit()
    return None


# --- Artifacts ---
@router.get("/{project_id}/artifacts", response_model=List[ProjectArtifactResponse])
def list_artifacts(
    project_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    get_owned_project(db, project_id, current_user.id)
    return (
        db.query(ProjectArtifact)
        .filter(ProjectArtifact.project_id == project_id)
        .order_by(ProjectArtifact.updated_at.desc())
        .all()
    )


@router.post("/{project_id}/artifacts", response_model=ProjectArtifactResponse, status_code=status.HTTP_201_CREATED)
def create_artifact(
    project_id: int,
    payload: ProjectArtifactCreateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    get_owned_project(db, project_id, current_user.id)
    latest = (
        db.query(ProjectArtifact)
        .filter(
            ProjectArtifact.project_id == project_id,
            ProjectArtifact.artifact_type == payload.artifact_type,
        )
        .order_by(ProjectArtifact.version.desc())
        .first()
    )
    next_version = (latest.version + 1) if latest else 1
    artifact = ProjectArtifact(
        project_id=project_id,
        artifact_type=payload.artifact_type,
        title=payload.title,
        content=payload.content,
        version=next_version,
        created_by_agent=payload.created_by_agent,
    )
    db.add(artifact)
    db.commit()
    db.refresh(artifact)
    return artifact


# --- Technical Decisions ---
@router.get("/{project_id}/decisions", response_model=List[TechnicalDecisionResponse])
def list_decisions(
    project_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    get_owned_project(db, project_id, current_user.id)
    return (
        db.query(TechnicalDecision)
        .filter(TechnicalDecision.project_id == project_id)
        .order_by(TechnicalDecision.created_at.desc())
        .all()
    )


@router.post("/{project_id}/decisions", response_model=TechnicalDecisionResponse, status_code=status.HTTP_201_CREATED)
def create_decision(
    project_id: int,
    payload: TechnicalDecisionCreateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    get_owned_project(db, project_id, current_user.id)
    dec = TechnicalDecision(
        project_id=project_id,
        title=payload.title,
        context=payload.context,
        decision=payload.decision,
        consequences=payload.consequences,
        status=payload.status,
    )
    db.add(dec)
    db.commit()
    db.refresh(dec)
    return dec


# --- Workspace Permissions ---
@router.get("/{project_id}/permissions", response_model=List[WorkspacePermissionResponse])
def list_permissions(
    project_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    get_owned_project(db, project_id, current_user.id)
    return (
        db.query(WorkspacePermission)
        .filter(WorkspacePermission.project_id == project_id, WorkspacePermission.user_id == current_user.id)
        .all()
    )


@router.post("/{project_id}/permissions", response_model=WorkspacePermissionResponse, status_code=status.HTTP_201_CREATED)
def add_permission(
    project_id: int,
    payload: WorkspacePermissionCreateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    get_owned_project(db, project_id, current_user.id)
    resolved = Path(os.path.realpath(payload.directory_path.strip()))
    if not resolved.exists() or not resolved.is_dir():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Directory does not exist: {payload.directory_path}",
        )

    existing = (
        db.query(WorkspacePermission)
        .filter(
            WorkspacePermission.project_id == project_id,
            WorkspacePermission.directory_path == str(resolved),
        )
        .first()
    )
    if existing:
        existing.allow_read = payload.allow_read
        existing.allow_write = payload.allow_write
        existing.allow_execute = payload.allow_execute
        existing.allow_git = payload.allow_git
        existing.is_active = True
        db.commit()
        db.refresh(existing)
        return existing

    perm = WorkspacePermission(
        project_id=project_id,
        user_id=current_user.id,
        directory_path=str(resolved),
        allow_read=payload.allow_read,
        allow_write=payload.allow_write,
        allow_execute=payload.allow_execute,
        allow_git=payload.allow_git,
        is_active=True,
    )
    db.add(perm)
    db.commit()
    db.refresh(perm)
    return perm


@router.delete("/{project_id}/permissions/{perm_id}", status_code=status.HTTP_204_NO_CONTENT)
def revoke_permission(
    project_id: int,
    perm_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    get_owned_project(db, project_id, current_user.id)
    perm = (
        db.query(WorkspacePermission)
        .filter(
            WorkspacePermission.id == perm_id,
            WorkspacePermission.project_id == project_id,
            WorkspacePermission.user_id == current_user.id,
        )
        .first()
    )
    if not perm:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Permission not found.")
    db.delete(perm)
    db.commit()
    return None
