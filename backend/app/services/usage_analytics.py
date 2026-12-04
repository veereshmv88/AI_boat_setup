"""AI token usage analytics, budget evaluation, rate-limit monitoring, and CSV export."""

from __future__ import annotations

import csv
import io
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.models.entities import AIUsage, Project, TokenBudget


def parse_date_window(
    date_range: str = "30d",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> Tuple[Optional[datetime], Optional[datetime]]:
    """Compute inclusive UTC start/end timestamps from range preset or custom ISO dates."""
    now = datetime.now(timezone.utc)
    r = (date_range or "30d").lower()

    if r == "today":
        return now.replace(hour=0, minute=0, second=0, microsecond=0), now
    if r in ("7d", "7days"):
        return now - timedelta(days=7), now
    if r in ("30d", "30days"):
        return now - timedelta(days=30), now
    if r in ("90d", "90days"):
        return now - timedelta(days=90), now
    if r == "all":
        return None, None
    if r == "custom":
        start_dt: Optional[datetime] = None
        end_dt: Optional[datetime] = None
        if start_date:
            start_dt = datetime.fromisoformat(start_date[:10]).replace(
                hour=0, minute=0, second=0, microsecond=0, tzinfo=timezone.utc
            )
        if end_date:
            end_dt = datetime.fromisoformat(end_date[:10]).replace(
                hour=23, minute=59, second=59, microsecond=999999, tzinfo=timezone.utc
            )
        return start_dt, end_dt
    return now - timedelta(days=30), now


def _filtered_rows(
    db: Session,
    user_id: int,
    project_id: Optional[int] = None,
    date_range: str = "30d",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> List[AIUsage]:
    q = db.query(AIUsage).filter(AIUsage.user_id == user_id)
    if project_id is not None:
        q = q.filter(AIUsage.project_id == project_id)
    start_dt, end_dt = parse_date_window(date_range, start_date, end_date)
    if start_dt:
        q = q.filter(AIUsage.created_at >= start_dt)
    if end_dt:
        q = q.filter(AIUsage.created_at <= end_dt)
    return q.order_by(AIUsage.created_at.asc()).all()


def get_or_create_budget(db: Session, user_id: int) -> TokenBudget:
    budget = db.query(TokenBudget).filter(TokenBudget.user_id == user_id).first()
    if not budget:
        budget = TokenBudget(user_id=user_id, monthly_token_budget=2_000_000)
        db.add(budget)
        db.commit()
        db.refresh(budget)
    return budget


def _evaluate_budget_and_alerts(db: Session, user_id: int, budget: TokenBudget) -> Dict[str, Any]:
    now = datetime.now(timezone.utc)
    month_start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    month_rows = (
        db.query(AIUsage)
        .filter(AIUsage.user_id == user_id, AIUsage.created_at >= month_start)
        .all()
    )
    consumed = sum(r.total_tokens for r in month_rows if r.usage_available)
    limit = max(1, budget.monthly_token_budget)
    remaining = max(0, limit - consumed)
    pct = round((consumed / limit) * 100.0, 2)

    if pct >= 100:
        level = "exceeded"
        status_label = "Budget exceeded"
    elif pct >= 90:
        level = "high"
        status_label = "High usage"
    elif pct >= 70:
        level = "warning"
        status_label = "Warning"
    else:
        level = "normal"
        status_label = "Normal"

    # Rate limit error check in the last 15 minutes
    recent_cutoff = now - timedelta(minutes=15)
    recent_rl = sum(
        1
        for r in month_rows
        if r.is_rate_limit and r.created_at.replace(tzinfo=timezone.utc) >= recent_cutoff
    )

    alerts: List[Dict[str, str]] = []
    if budget.alert_100 and pct >= 100:
        alerts.append(
            {
                "code": "budget_100",
                "severity": "critical",
                "message": f"Local monthly token budget exceeded ({consumed:,} / {limit:,} tokens).",
            }
        )
    elif budget.alert_90 and pct >= 90:
        alerts.append(
            {
                "code": "budget_90",
                "severity": "high",
                "message": f"Over 90% of your local monthly token budget is consumed ({pct}%).",
            }
        )
    elif budget.alert_70 and pct >= 70:
        alerts.append(
            {
                "code": "budget_70",
                "severity": "warning",
                "message": f"Over 70% of your local monthly token budget is consumed ({pct}%).",
            }
        )
    elif budget.alert_50 and pct >= 50:
        alerts.append(
            {
                "code": "budget_50",
                "severity": "info",
                "message": f"50% of your local monthly token budget is consumed ({pct}%).",
            }
        )

    if budget.alert_rate_limit and recent_rl >= budget.rate_limit_error_threshold:
        alerts.append(
            {
                "code": "repeated_rate_limit",
                "severity": "critical",
                "message": f"NVIDIA returned {recent_rl} HTTP 429 rate-limit responses in the last 15 minutes.",
            }
        )

    return {
        "monthly_token_budget": budget.monthly_token_budget,
        "tokens_consumed": consumed,
        "remaining_budget": remaining,
        "usage_percentage": pct,
        "status_level": level,
        "status_label": status_label,
        "enforce_guard": budget.enforce_guard,
        "alert_50": budget.alert_50,
        "alert_70": budget.alert_70,
        "alert_90": budget.alert_90,
        "alert_100": budget.alert_100,
        "alert_rate_limit": budget.alert_rate_limit,
        "rate_limit_error_threshold": budget.rate_limit_error_threshold,
        "configured_rpm_limit": budget.configured_rpm_limit,
        "is_user_defined_only": True,
        "disclaimer": "User-defined local budget — NOT NVIDIA's actual free quota.",
        "alerts": alerts,
    }


def get_usage_summary(
    db: Session,
    user_id: int,
    project_id: Optional[int] = None,
    date_range: str = "30d",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> Dict[str, Any]:
    rows = _filtered_rows(db, user_id, project_id, date_range, start_date, end_date)
    settings = get_settings()
    budget = get_or_create_budget(db, user_id)
    budget_state = _evaluate_budget_and_alerts(db, user_id, budget)

    total_reqs = len(rows)
    success_reqs = sum(1 for r in rows if r.status == "success")
    failed_reqs = sum(1 for r in rows if r.status != "success")
    avail_rows = [r for r in rows if r.usage_available]
    unavail_reqs = sum(1 for r in rows if r.status == "success" and not r.usage_available)

    prompt_t = sum(r.prompt_tokens for r in avail_rows)
    comp_t = sum(r.completion_tokens for r in avail_rows)
    reason_t = sum(r.reasoning_tokens for r in avail_rows)
    total_t = sum(r.total_tokens for r in avail_rows)
    avg_lat = round(sum(r.latency_ms for r in rows) / total_reqs, 1) if total_reqs else 0.0

    return {
        "total_requests": total_reqs,
        "successful_requests": success_reqs,
        "failed_requests": failed_reqs,
        "error_requests": failed_reqs,
        "usage_unavailable_requests": unavail_reqs,
        "prompt_tokens": prompt_t,
        "completion_tokens": comp_t,
        "reasoning_tokens": reason_t,
        "total_tokens": total_t,
        "avg_latency_ms": avg_lat,
        "current_provider": "nvidia" if settings.nvidia_api_key else ("ollama" if settings.ollama_enabled else "unconfigured"),
        "current_model": settings.nvidia_model,
        "estimated_cost_usd": None,
        "pricing_note": "No verified NVIDIA Build pricing source configured.",
        "budget": budget_state,
    }


def _aggregate_buckets(rows: List[AIUsage], key_fn) -> List[Dict[str, Any]]:
    buckets: Dict[str, Dict[str, Any]] = {}
    for r in rows:
        k = key_fn(r.created_at)
        if k not in buckets:
            buckets[k] = {
                "bucket": k,
                "prompt_tokens": 0,
                "completion_tokens": 0,
                "reasoning_tokens": 0,
                "total_tokens": 0,
                "requests": 0,
                "failed_requests": 0,
            }
        b = buckets[k]
        b["requests"] += 1
        if r.status != "success":
            b["failed_requests"] += 1
        if r.usage_available:
            b["prompt_tokens"] += r.prompt_tokens
            b["completion_tokens"] += r.completion_tokens
            b["reasoning_tokens"] += r.reasoning_tokens
            b["total_tokens"] += r.total_tokens
    return [buckets[k] for k in sorted(buckets.keys())]


def get_daily_usage(
    db: Session,
    user_id: int,
    project_id: Optional[int] = None,
    date_range: str = "30d",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> List[Dict[str, Any]]:
    rows = _filtered_rows(db, user_id, project_id, date_range, start_date, end_date)
    return _aggregate_buckets(rows, lambda dt: dt.strftime("%Y-%m-%d"))


def get_weekly_usage(
    db: Session,
    user_id: int,
    project_id: Optional[int] = None,
    date_range: str = "90d",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> List[Dict[str, Any]]:
    rows = _filtered_rows(db, user_id, project_id, date_range, start_date, end_date)

    def week_key(dt: datetime) -> str:
        monday = dt - timedelta(days=dt.weekday())
        return monday.strftime("%Y-%m-%d")

    return _aggregate_buckets(rows, week_key)


def get_monthly_usage(
    db: Session,
    user_id: int,
    project_id: Optional[int] = None,
    date_range: str = "90d",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> List[Dict[str, Any]]:
    rows = _filtered_rows(db, user_id, project_id, date_range, start_date, end_date)
    return _aggregate_buckets(rows, lambda dt: dt.strftime("%Y-%m"))


def get_model_breakdown(
    db: Session,
    user_id: int,
    project_id: Optional[int] = None,
    date_range: str = "30d",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> List[Dict[str, Any]]:
    rows = _filtered_rows(db, user_id, project_id, date_range, start_date, end_date)
    groups: Dict[Tuple[str, str], Dict[str, Any]] = {}
    for r in rows:
        key = (r.provider, r.model)
        if key not in groups:
            groups[key] = {
                "provider": r.provider,
                "model": r.model,
                "requests": 0,
                "failed_requests": 0,
                "prompt_tokens": 0,
                "completion_tokens": 0,
                "total_tokens": 0,
                "avg_latency_ms": 0.0,
                "_lat_sum": 0,
            }
        g = groups[key]
        g["requests"] += 1
        g["_lat_sum"] += r.latency_ms
        if r.status != "success":
            g["failed_requests"] += 1
        if r.usage_available:
            g["prompt_tokens"] += r.prompt_tokens
            g["completion_tokens"] += r.completion_tokens
            g["total_tokens"] += r.total_tokens

    out = []
    for g in groups.values():
        g["avg_latency_ms"] = round(g["_lat_sum"] / g["requests"], 1) if g["requests"] else 0.0
        del g["_lat_sum"]
        out.append(g)
    out.sort(key=lambda x: x["total_tokens"], reverse=True)
    return out


def get_project_breakdown(
    db: Session,
    user_id: int,
    date_range: str = "30d",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> List[Dict[str, Any]]:
    rows = _filtered_rows(db, user_id, None, date_range, start_date, end_date)
    proj_names = {
        p.id: p.name for p in db.query(Project).filter(Project.owner_id == user_id).all()
    }
    groups: Dict[Optional[int], Dict[str, Any]] = {}
    for r in rows:
        pid = r.project_id
        if pid not in groups:
            groups[pid] = {
                "project_id": pid,
                "project_name": proj_names.get(pid, "General Workspace") if pid else "General Workspace",
                "requests": 0,
                "failed_requests": 0,
                "prompt_tokens": 0,
                "completion_tokens": 0,
                "total_tokens": 0,
            }
        g = groups[pid]
        g["requests"] += 1
        if r.status != "success":
            g["failed_requests"] += 1
        if r.usage_available:
            g["prompt_tokens"] += r.prompt_tokens
            g["completion_tokens"] += r.completion_tokens
            g["total_tokens"] += r.total_tokens

    out = list(groups.values())
    out.sort(key=lambda x: x["total_tokens"], reverse=True)
    return out


def get_usage_history(
    db: Session,
    user_id: int,
    project_id: Optional[int] = None,
    date_range: str = "30d",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
    search: str = "",
    sort_by: str = "created_at",
    sort_dir: str = "desc",
    page: int = 1,
    page_size: int = 20,
) -> Dict[str, Any]:
    rows = _filtered_rows(db, user_id, project_id, date_range, start_date, end_date)
    proj_names = {
        p.id: p.name for p in db.query(Project).filter(Project.owner_id == user_id).all()
    }

    enriched: List[Dict[str, Any]] = []
    q_lower = (search or "").strip().lower()
    for r in rows:
        pname = proj_names.get(r.project_id, "General Workspace") if r.project_id else "General Workspace"
        item = {
            "id": r.id,
            "created_at": r.created_at,
            "project_id": r.project_id,
            "project_name": pname,
            "provider": r.provider,
            "model": r.model,
            "agent_mode": r.agent_mode,
            "prompt_tokens": r.prompt_tokens,
            "completion_tokens": r.completion_tokens,
            "reasoning_tokens": r.reasoning_tokens,
            "total_tokens": r.total_tokens,
            "usage_available": r.usage_available,
            "latency_ms": r.latency_ms,
            "retry_count": r.retry_count,
            "http_status": r.http_status,
            "is_rate_limit": r.is_rate_limit,
            "status": r.status,
            "error_message": r.error_message,
        }
        if q_lower:
            hay = f"{pname} {r.model} {r.provider} {r.agent_mode} {r.status} {r.error_message or ''}".lower()
            if q_lower not in hay:
                continue
        enriched.append(item)

    allowed_sort = {
        "created_at": lambda x: x["created_at"],
        "project_name": lambda x: x["project_name"].lower(),
        "model": lambda x: x["model"].lower(),
        "agent_mode": lambda x: x["agent_mode"].lower(),
        "prompt_tokens": lambda x: x["prompt_tokens"],
        "completion_tokens": lambda x: x["completion_tokens"],
        "total_tokens": lambda x: x["total_tokens"],
        "latency_ms": lambda x: x["latency_ms"],
        "status": lambda x: x["status"],
    }
    key_fn = allowed_sort.get(sort_by, allowed_sort["created_at"])
    enriched.sort(key=key_fn, reverse=(sort_dir.lower() != "asc"))

    total = len(enriched)
    safe_size = min(max(page_size, 1), 200)
    safe_page = max(page, 1)
    start_idx = (safe_page - 1) * safe_size
    items = enriched[start_idx : start_idx + safe_size]

    return {
        "items": items,
        "total": total,
        "page": safe_page,
        "page_size": safe_size,
        "total_pages": max(1, (total + safe_size - 1) // safe_size),
    }


def get_rate_limit_metrics(
    db: Session,
    user_id: int,
    date_range: str = "30d",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> Dict[str, Any]:
    rows = _filtered_rows(db, user_id, None, date_range, start_date, end_date)
    budget = get_or_create_budget(db, user_id)
    settings = get_settings()

    now = datetime.now(timezone.utc)
    one_min_ago = now - timedelta(minutes=1)
    rpm_buckets: Dict[str, int] = defaultdict(int)
    current_rpm = 0

    rate_limit_429 = 0
    failed_requests = 0
    total_retries = 0
    recent_events: List[Dict[str, Any]] = []

    for r in rows:
        created = r.created_at if r.created_at.tzinfo else r.created_at.replace(tzinfo=timezone.utc)
        minute_key = created.strftime("%Y-%m-%d %H:%M")
        rpm_buckets[minute_key] += 1
        if created >= one_min_ago:
            current_rpm += 1
        total_retries += r.retry_count
        if r.is_rate_limit or r.http_status == 429:
            rate_limit_429 += 1
        if r.status != "success":
            failed_requests += 1
        if r.is_rate_limit or r.status != "success" or r.retry_count > 0:
            recent_events.append(
                {
                    "id": r.id,
                    "timestamp": r.created_at,
                    "provider": r.provider,
                    "model": r.model,
                    "http_status": r.http_status,
                    "is_rate_limit": r.is_rate_limit,
                    "retry_count": r.retry_count,
                    "status": r.status,
                    "error_message": r.error_message,
                }
            )

    peak_rpm = max(rpm_buckets.values()) if rpm_buckets else 0
    recent_events.sort(key=lambda e: e["timestamp"], reverse=True)

    # Provider availability based on configuration + latest outcome
    latest_nvidia = next((r for r in reversed(rows) if r.provider == "nvidia"), None)
    if not settings.nvidia_api_key:
        availability = "not_configured"
    elif latest_nvidia and latest_nvidia.is_rate_limit:
        availability = "rate_limited"
    elif latest_nvidia and latest_nvidia.status != "success":
        availability = "degraded"
    else:
        availability = "available"

    return {
        "provider_availability": availability,
        "http_429_count": rate_limit_429,
        "failed_requests": failed_requests,
        "total_retries": total_retries,
        "current_rpm": current_rpm,
        "peak_rpm": peak_rpm,
        "configured_rpm_limit": budget.configured_rpm_limit,
        "remote_quota_note": (
            "NVIDIA Build does not expose remaining remote account quota over this API. "
            "Observed request metrics and optional user-configured RPM limits are shown locally."
        ),
        "recent_events": recent_events[:25],
    }


def export_usage_csv(
    db: Session,
    user_id: int,
    project_id: Optional[int] = None,
    date_range: str = "30d",
    start_date: Optional[str] = None,
    end_date: Optional[str] = None,
) -> str:
    history = get_usage_history(
        db=db,
        user_id=user_id,
        project_id=project_id,
        date_range=date_range,
        start_date=start_date,
        end_date=end_date,
        page=1,
        page_size=10000,
    )
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(
        [
            "id",
            "timestamp",
            "project",
            "provider",
            "model",
            "agent_mode",
            "prompt_tokens",
            "completion_tokens",
            "reasoning_tokens",
            "total_tokens",
            "usage_available",
            "latency_ms",
            "retry_count",
            "http_status",
            "is_rate_limit",
            "status",
            "error_message",
        ]
    )
    for row in history["items"]:
        writer.writerow(
            [
                row["id"],
                row["created_at"].isoformat() if hasattr(row["created_at"], "isoformat") else row["created_at"],
                row["project_name"],
                row["provider"],
                row["model"],
                row["agent_mode"],
                row["prompt_tokens"],
                row["completion_tokens"],
                row["reasoning_tokens"],
                row["total_tokens"],
                row["usage_available"],
                row["latency_ms"],
                row["retry_count"],
                row["http_status"] or "",
                row["is_rate_limit"],
                row["status"],
                row["error_message"] or "",
            ]
        )
    return buf.getvalue()
