"""Project tasks management endpoints."""

from __future__ import annotations

import json
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.api.deps import get_owned_project
from app.core.security import get_current_user
from app.database.session import get_db
from app.models.entities import Project, Task, User
from app.schemas.schemas import TaskCreateRequest, TaskResponse, TaskUpdateRequest

router = APIRouter(prefix="/api/tasks", tags=["tasks"])


def _to_task_response(t: Task) -> TaskResponse:
    return TaskResponse(
        id=t.id,
        project_id=t.project_id,
        title=t.title,
        description=t.description,
        status=t.status,
        priority=t.priority,
        complexity=t.complexity,
        milestone=t.milestone,
        dependencies=json.loads(t.dependencies_json or "[]"),
        assigned_agent=t.assigned_agent,
        created_at=t.created_at,
        updated_at=t.updated_at,
    )


@router.get("", response_model=List[TaskResponse])
def list_tasks(
    project_id: Optional[int] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    q = db.query(Task).join(Project).filter(Project.owner_id == current_user.id)
    if project_id is not None:
        q = q.filter(Task.project_id == project_id)
    items = q.order_by(Task.updated_at.desc()).all()
    return [_to_task_response(t) for t in items]


@router.post("", response_model=TaskResponse, status_code=status.HTTP_201_CREATED)
def create_task(
    payload: TaskCreateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    get_owned_project(db, payload.project_id, current_user.id)
    task = Task(
        project_id=payload.project_id,
        title=payload.title.strip(),
        description=payload.description,
        status=payload.status,
        priority=payload.priority,
        complexity=payload.complexity,
        milestone=payload.milestone,
        dependencies_json=json.dumps(payload.dependencies),
        assigned_agent=payload.assigned_agent,
    )
    db.add(task)
    db.commit()
    db.refresh(task)
    return _to_task_response(task)


@router.patch("/{task_id}", response_model=TaskResponse)
def update_task(
    task_id: int,
    payload: TaskUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    task = (
        db.query(Task)
        .join(Project)
        .filter(Task.id == task_id, Project.owner_id == current_user.id)
        .first()
    )
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found.")

    if payload.title is not None:
        task.title = payload.title.strip()
    if payload.description is not None:
        task.description = payload.description
    if payload.status is not None:
        task.status = payload.status
    if payload.priority is not None:
        task.priority = payload.priority
    if payload.complexity is not None:
        task.complexity = payload.complexity
    if payload.milestone is not None:
        task.milestone = payload.milestone
    if payload.dependencies is not None:
        task.dependencies_json = json.dumps(payload.dependencies)
    if payload.assigned_agent is not None:
        task.assigned_agent = payload.assigned_agent

    db.commit()
    db.refresh(task)
    return _to_task_response(task)


@router.delete("/{task_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_task(
    task_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    task = (
        db.query(Task)
        .join(Project)
        .filter(Task.id == task_id, Project.owner_id == current_user.id)
        .first()
    )
    if not task:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found.")
    db.delete(task)
    db.commit()
    return None
