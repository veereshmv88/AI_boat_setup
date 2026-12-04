"""Specialized AI Agents endpoints."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.agents.registry import (
    AGENT_DEFINITIONS,
    build_project_context_prompt,
    extract_and_queue_autonomous_plan,
    get_agent_definition,
)
from app.api.deps import get_owned_project
from app.core.config import get_settings
from app.core.security import get_current_user
from app.database.session import get_db
from app.models.entities import AgentRun, Project, ProjectArtifact, User
from app.schemas.schemas import AgentRunRequest, AgentRunResponse
from app.services.ai_gateway import ProviderRequestError, ai_gateway

router = APIRouter(prefix="/api/agents", tags=["agents"])


@router.get("")
def list_agents():
    return [
        {
            "id": a.id,
            "name": a.name,
            "role": a.role,
            "description": a.description,
            "artifact_type": a.artifact_type,
        }
        for a in AGENT_DEFINITIONS.values()
    ]


@router.get("/runs", response_model=List[AgentRunResponse])
def list_agent_runs(
    project_id: Optional[int] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    q = db.query(AgentRun).filter(AgentRun.user_id == current_user.id)
    if project_id is not None:
        q = q.filter(AgentRun.project_id == project_id)
    return q.order_by(AgentRun.created_at.desc()).limit(50).all()


@router.get("/runs/{run_id}", response_model=AgentRunResponse)
def get_agent_run(
    run_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    run = (
        db.query(AgentRun)
        .filter(AgentRun.id == run_id, AgentRun.user_id == current_user.id)
        .first()
    )
    if not run:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Agent run not found.")
    return run


@router.post("/run")
async def run_agent(
    payload: AgentRunRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    settings = get_settings()
    if payload.agent_name not in AGENT_DEFINITIONS:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Unknown agent name.")

    project: Optional[Project] = None
    if payload.project_id is not None:
        project = get_owned_project(db, payload.project_id, current_user.id)

    ai_gateway.check_budget_guard(db, current_user.id)
    agent = get_agent_definition(payload.agent_name)
    chosen_model = payload.model or settings.nvidia_model
    chosen_provider = payload.provider or "nvidia"

    run = AgentRun(
        project_id=project.id if project else None,
        user_id=current_user.id,
        agent_name=agent.id,
        input_prompt=payload.prompt,
        status="running",
    )
    db.add(run)
    db.commit()
    db.refresh(run)

    ctx = build_project_context_prompt(
        db=db,
        project=project,
        user_id=current_user.id,
        query=payload.prompt,
        selected_files=payload.selected_files or None,
    )
    messages = [
        {"role": "system", "content": f"{agent.system_prompt}\n\n{ctx}"},
        {"role": "user", "content": payload.prompt},
    ]

    try:
        res = await ai_gateway.complete_chat(
            messages=messages, provider=chosen_provider, model=chosen_model
        )
        run.output_content = res.content
        run.status = "completed"
        run.tokens_used = res.total_tokens
        run.latency_ms = res.latency_ms
        run.completed_at = datetime.now(timezone.utc)
        db.commit()
        db.refresh(run)

        ai_gateway.record_usage(
            db,
            current_user.id,
            project.id if project else None,
            None,
            res.provider,
            res.model,
            res.prompt_tokens,
            res.completion_tokens,
            res.latency_ms,
            status="success",
            agent_mode=agent.id,
            reasoning_tokens=getattr(res, "reasoning_tokens", 0),
            usage_available=getattr(res, "usage_available", True),
            retry_count=getattr(res, "retry_count", 0),
            http_status=getattr(res, "http_status", 200),
            total_tokens=res.total_tokens,
        )

        artifact_saved = None
        if payload.save_as_artifact and project and agent.artifact_type:
            latest = (
                db.query(ProjectArtifact)
                .filter(
                    ProjectArtifact.project_id == project.id,
                    ProjectArtifact.artifact_type == agent.artifact_type,
                )
                .order_by(ProjectArtifact.version.desc())
                .first()
            )
            ver = (latest.version + 1) if latest else 1
            art = ProjectArtifact(
                project_id=project.id,
                artifact_type=agent.artifact_type,
                title=f"{agent.name} Output (v{ver})",
                content=res.content,
                version=ver,
                created_by_agent=agent.id,
            )
            db.add(art)
            db.commit()
            db.refresh(art)
            artifact_saved = art.id

        approvals = []
        if agent.id == "autonomous" and project:
            approvals = extract_and_queue_autonomous_plan(
                db, res.content, current_user.id, project.id
            )

        return {
            "run": AgentRunResponse.model_validate(run),
            "artifact_id": artifact_saved,
            "approvals_created": [
                {
                    "id": a.id,
                    "title": a.title,
                    "risk_level": a.risk_level,
                    "files_affected": json.loads(a.files_affected_json or "[]"),
                    "command_preview": a.command_preview,
                }
                for a in approvals
            ],
        }
    except Exception as exc:
        run.status = "failed"
        run.error_message = str(exc)
        run.completed_at = datetime.now(timezone.utc)
        db.commit()
        ai_gateway.record_usage(
            db,
            current_user.id,
            project.id if project else None,
            None,
            chosen_provider,
            chosen_model,
            0,
            0,
            0,
            status="error",
            error_message=str(exc),
            agent_mode=agent.id,
            usage_available=False,
            retry_count=getattr(exc, "retry_count", 0) if isinstance(exc, ProviderRequestError) else 0,
            http_status=getattr(exc, "http_status", None) if isinstance(exc, ProviderRequestError) else None,
            is_rate_limit=getattr(exc, "is_rate_limit", False) if isinstance(exc, ProviderRequestError) else False,
        )
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
