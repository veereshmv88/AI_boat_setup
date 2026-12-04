"""AI Usage Analytics, Budgets, Rate-Limit Monitoring, and CSV Export endpoints."""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.security import get_current_user
from app.database.session import get_db
from app.models.entities import User
from app.services.usage_analytics import (
    _evaluate_budget_and_alerts,
    export_usage_csv,
    get_daily_usage,
    get_model_breakdown,
    get_monthly_usage,
    get_or_create_budget,
    get_project_breakdown,
    get_rate_limit_metrics,
    get_usage_history,
    get_usage_summary,
    get_weekly_usage,
)

router = APIRouter(prefix="/api/usage", tags=["usage"])


class TokenBudgetUpdateRequest(BaseModel):
    monthly_token_budget: Optional[int] = Field(default=None, ge=1000, le=1_000_000_000)
    enforce_guard: Optional[bool] = None
    alert_50: Optional[bool] = None
    alert_70: Optional[bool] = None
    alert_90: Optional[bool] = None
    alert_100: Optional[bool] = None
    alert_rate_limit: Optional[bool] = None
    rate_limit_error_threshold: Optional[int] = Field(default=None, ge=1, le=100)
    configured_rpm_limit: Optional[int] = Field(default=None, ge=1, le=100000)
    clear_rpm_limit: bool = False


@router.get("")
def list_recent_usage(
    project_id: Optional[int] = None,
    limit: int = 100,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    res = get_usage_history(
        db=db,
        user_id=current_user.id,
        project_id=project_id,
        date_range="all",
        page=1,
        page_size=min(max(limit, 1), 500),
    )
    return res["items"]


@router.get("/summary")
def usage_summary(
    project_id: Optional[int] = None,
    date_range: str = "30d",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return get_usage_summary(db, current_user.id, project_id, date_range, start_date, end_date)


@router.get("/daily")
def usage_daily(
    project_id: Optional[int] = None,
    date_range: str = "30d",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return {
        "granularity": "daily",
        "series": get_daily_usage(db, current_user.id, project_id, date_range, start_date, end_date),
    }


@router.get("/weekly")
def usage_weekly(
    project_id: Optional[int] = None,
    date_range: str = "90d",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return {
        "granularity": "weekly",
        "series": get_weekly_usage(db, current_user.id, project_id, date_range, start_date, end_date),
    }


@router.get("/monthly")
def usage_monthly(
    project_id: Optional[int] = None,
    date_range: str = "90d",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return {
        "granularity": "monthly",
        "series": get_monthly_usage(db, current_user.id, project_id, date_range, start_date, end_date),
    }


@router.get("/models")
def usage_models(
    project_id: Optional[int] = None,
    date_range: str = "30d",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return {
        "models": get_model_breakdown(db, current_user.id, project_id, date_range, start_date, end_date)
    }


@router.get("/projects")
def usage_projects(
    date_range: str = "30d",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return {
        "projects": get_project_breakdown(db, current_user.id, date_range, start_date, end_date)
    }


@router.get("/history")
def usage_history(
    project_id: Optional[int] = None,
    date_range: str = "30d",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    q: str = "",
    sort_by: str = "created_at",
    sort_dir: str = "desc",
    page: int = 1,
    page_size: int = 20,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return get_usage_history(
        db=db,
        user_id=current_user.id,
        project_id=project_id,
        date_range=date_range,
        start_date=start_date,
        end_date=end_date,
        search=q,
        sort_by=sort_by,
        sort_dir=sort_dir,
        page=page,
        page_size=page_size,
    )


@router.get("/budget")
def get_budget(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    budget = get_or_create_budget(db, current_user.id)
    return _evaluate_budget_and_alerts(db, current_user.id, budget)


@router.put("/budget")
def update_budget(
    payload: TokenBudgetUpdateRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    budget = get_or_create_budget(db, current_user.id)
    if payload.monthly_token_budget is not None:
        budget.monthly_token_budget = payload.monthly_token_budget
    if payload.enforce_guard is not None:
        budget.enforce_guard = payload.enforce_guard
    if payload.alert_50 is not None:
        budget.alert_50 = payload.alert_50
    if payload.alert_70 is not None:
        budget.alert_70 = payload.alert_70
    if payload.alert_90 is not None:
        budget.alert_90 = payload.alert_90
    if payload.alert_100 is not None:
        budget.alert_100 = payload.alert_100
    if payload.alert_rate_limit is not None:
        budget.alert_rate_limit = payload.alert_rate_limit
    if payload.rate_limit_error_threshold is not None:
        budget.rate_limit_error_threshold = payload.rate_limit_error_threshold
    if payload.clear_rpm_limit:
        budget.configured_rpm_limit = None
    elif payload.configured_rpm_limit is not None:
        budget.configured_rpm_limit = payload.configured_rpm_limit

    db.commit()
    db.refresh(budget)
    return _evaluate_budget_and_alerts(db, current_user.id, budget)


@router.get("/rate-limits")
def usage_rate_limits(
    date_range: str = "30d",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    return get_rate_limit_metrics(db, current_user.id, date_range, start_date, end_date)


@router.get("/export")
def export_usage(
    project_id: Optional[int] = None,
    date_range: str = "30d",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    csv_data = export_usage_csv(
        db=db,
        user_id=current_user.id,
        project_id=project_id,
        date_range=date_range,
        start_date=start_date,
        end_date=end_date,
    )
    return Response(
        content=csv_data,
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="tom_ai_usage.csv"'},
    )
