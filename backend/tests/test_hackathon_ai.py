"""End-to-end backend tests covering security, persistence, agents, git, terminal, and AI gateway."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

BACKEND_DIR = Path(__file__).resolve().parents[1]
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.database.session import Base, get_db  # noqa: E402
from app.main import app  # noqa: E402
from app.services.ai_gateway import GatewayResult  # noqa: E402


@pytest.fixture()
def client_and_db(tmp_path: Path):
    db_file = tmp_path / "test_hackathon.db"
    engine = create_engine(
        f"sqlite:///{db_file.as_posix()}",
        connect_args={"check_same_thread": False},
        future=True,
    )
    TestingSession = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    Base.metadata.create_all(bind=engine)

    def override_get_db():
        db = TestingSession()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as client:
        yield client, TestingSession, tmp_path
    app.dependency_overrides.clear()


def _register_and_auth(client: TestClient, username: str = "alice") -> dict[str, str]:
    resp = client.post(
        "/api/auth/register",
        json={
            "email": f"{username}@local.test",
            "username": username,
            "full_name": username.title(),
            "password": "StrongPassword123!",
        },
    )
    assert resp.status_code == 201, resp.text
    token = resp.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_health_and_secret_non_exposure(client_and_db):
    client, _, _ = client_and_db
    r = client.get("/api/health")
    assert r.status_code == 200
    data = r.json()
    assert data["status"] == "ok"
    assert "nvidia_api_key" not in json.dumps(data).lower()

    headers = _register_and_auth(client)
    s = client.get("/api/settings", headers=headers)
    assert s.status_code == 200
    body = s.json()
    from app.core.config import get_settings

    raw_key = get_settings().nvidia_api_key
    if raw_key:
        assert raw_key not in json.dumps(body)
        assert raw_key[:8] not in json.dumps(body) or "*" in body["nvidia_api_key_masked"]
    if body["has_nvidia_api_key"]:
        assert "*" in body["nvidia_api_key_masked"]


def test_project_isolation_and_workspace_security(client_and_db):
    client, _, tmp_path = client_and_db
    alice_headers = _register_and_auth(client, "alice")
    bob_headers = _register_and_auth(client, "bob")

    ws_dir = tmp_path / "alice_repo"
    ws_dir.mkdir()
    (ws_dir / "main.py").write_text("print('hello hackathon')\n", encoding="utf-8")

    # Alice creates project bound to ws_dir
    p_resp = client.post(
        "/api/projects",
        headers=alice_headers,
        json={
            "name": "Alice Project",
            "description": "Test project",
            "root_directory": str(ws_dir),
            "allow_write": True,
            "allow_execute": True,
        },
    )
    assert p_resp.status_code == 201
    proj_id = p_resp.json()["id"]

    # Bob cannot read Alice's project
    forbidden = client.get(f"/api/projects/{proj_id}", headers=bob_headers)
    assert forbidden.status_code == 403

    # Inspect workspace works
    insp = client.post(
        "/api/workspace/inspect",
        headers=alice_headers,
        json={"project_id": proj_id, "relative_path": ".", "max_depth": 2},
    )
    assert insp.status_code == 200
    assert insp.json()["total_files"] == 1

    # Read file works
    rd = client.post(
        "/api/workspace/read",
        headers=alice_headers,
        json={"project_id": proj_id, "relative_path": "main.py"},
    )
    assert rd.status_code == 200
    assert "hello hackathon" in rd.json()["content"]

    # Path traversal blocked
    trav = client.post(
        "/api/workspace/read",
        headers=alice_headers,
        json={"project_id": proj_id, "relative_path": "../../etc/passwd"},
    )
    assert trav.status_code == 403

    trav2 = client.post(
        "/api/workspace/read",
        headers=alice_headers,
        json={"project_id": proj_id, "relative_path": "C:\\Windows\\System32\\drivers\\etc\\hosts"},
    )
    assert trav2.status_code == 403

    # File write queues approval first, then executes upon approval
    wr = client.post(
        "/api/workspace/write",
        headers=alice_headers,
        json={
            "project_id": proj_id,
            "relative_path": "src/new_module.py",
            "content": "def greet():\n    return 'ok'\n",
            "reason": "Create module",
        },
    )
    assert wr.status_code == 200
    assert wr.json()["requires_approval"] is True
    approval_id = wr.json()["approval_id"]
    assert not (ws_dir / "src" / "new_module.py").exists()

    ap = client.post(f"/api/approvals/{approval_id}/approve", headers=alice_headers, json={})
    assert ap.status_code == 200
    assert ap.json()["status"] == "executed"
    assert (ws_dir / "src" / "new_module.py").exists()


def test_terminal_security_and_approval_flow(client_and_db):
    client, _, tmp_path = client_and_db
    headers = _register_and_auth(client, "termuser")
    ws_dir = tmp_path / "term_ws"
    ws_dir.mkdir()

    proj = client.post(
        "/api/projects",
        headers=headers,
        json={"name": "Term Project", "root_directory": str(ws_dir)},
    ).json()
    pid = proj["id"]

    # Dangerous command is blocked
    bad = client.post(
        "/api/terminal/preview",
        headers=headers,
        json={"project_id": pid, "command": "Remove-Item -Recurse -Force C:\\*"},
    )
    assert bad.status_code == 200
    assert bad.json()["is_blocked"] is True

    # Secret access blocked
    bad_env = client.post(
        "/api/terminal/preview",
        headers=headers,
        json={"project_id": pid, "command": "echo $env:NVIDIA_API_KEY"},
    )
    assert bad_env.json()["is_blocked"] is True

    # Executing side-effecting command without approval fails
    unapproved = client.post(
        "/api/terminal/execute",
        headers=headers,
        json={"project_id": pid, "command": "python -c \"print('hi')\""},
    )
    assert unapproved.status_code == 403

    # Low risk command runs cleanly
    low = client.post(
        "/api/terminal/execute",
        headers=headers,
        json={"project_id": pid, "command": "python --version"},
    )
    assert low.status_code == 200
    assert low.json()["status"] == "completed"


def test_git_inspection_and_approval_commit(client_and_db):
    client, _, tmp_path = client_and_db
    headers = _register_and_auth(client, "gituser")
    repo = tmp_path / "git_repo"
    repo.mkdir()
    subprocess.run(["git", "init"], cwd=str(repo), check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "test@local.dev"], cwd=str(repo), check=True)
    subprocess.run(["git", "config", "user.name", "Tester"], cwd=str(repo), check=True)
    (repo / "README.md").write_text("# Init\n", encoding="utf-8")

    proj = client.post(
        "/api/projects",
        headers=headers,
        json={"name": "Git Proj", "root_directory": str(repo)},
    ).json()
    pid = proj["id"]

    st = client.get(f"/api/git/status?project_id={pid}", headers=headers)
    assert st.status_code == 200
    assert st.json()["clean"] is False

    # Commit queues approval
    cm = client.post(
        "/api/git/commit",
        headers=headers,
        json={"project_id": pid, "message": "Initial commit", "stage_all": True},
    )
    assert cm.status_code == 200
    assert cm.json()["requires_approval"] is True
    ap_id = cm.json()["approval_id"]

    ap = client.post(f"/api/approvals/{ap_id}/approve", headers=headers, json={})
    assert ap.status_code == 200
    assert ap.json()["status"] == "executed"

    log = client.get(f"/api/git/log?project_id={pid}", headers=headers)
    assert log.status_code == 200
    assert len(log.json()["commits"]) == 1
    assert log.json()["commits"][0]["message"] == "Initial commit"


def test_chat_streaming_persistence_and_documents(client_and_db):
    client, _, tmp_path = client_and_db
    headers = _register_and_auth(client, "chatuser")
    ws = tmp_path / "chat_ws"
    ws.mkdir()

    proj = client.post(
        "/api/projects",
        headers=headers,
        json={"name": "Hackathon App", "problem_statement": "Build an AI triage platform", "root_directory": str(ws)},
    ).json()
    pid = proj["id"]

    # Upload markdown document
    up = client.post(
        "/api/files/upload",
        headers=headers,
        data={"project_id": str(pid)},
        files={"file": ("brief.md", b"# Hackathon Brief\nJudging criteria: Innovation 50%, UX 50%.", "text/markdown")},
    )
    assert up.status_code == 201
    doc_id = up.json()["id"]

    async def fake_stream(**_kwargs):
        yield {"type": "delta", "text": "Here is "}
        yield {"type": "delta", "text": "your architecture plan."}
        yield {
            "type": "done",
            "content": "Here is your architecture plan.",
            "reasoning_content": "",
            "provider": "nvidia",
            "model": "nvidia/nemotron-3.5-super-vl-120b-a12b",
            "prompt_tokens": 50,
            "completion_tokens": 12,
            "total_tokens": 62,
            "latency_ms": 120,
        }

    with patch("app.api.chat.ai_gateway.stream_chat", side_effect=fake_stream):
        resp = client.post(
            "/api/chat/stream",
            headers=headers,
            json={
                "project_id": pid,
                "message": "Analyze brief.md and propose architecture.",
                "mode": "architect",
                "document_ids": [doc_id],
            },
        )
        assert resp.status_code == 200
        assert "your architecture plan." in resp.text

    convs = client.get(f"/api/conversations?project_id={pid}", headers=headers).json()
    assert len(convs) == 1
    conv_detail = client.get(f"/api/conversations/{convs[0]['id']}", headers=headers).json()
    assert len(conv_detail["messages"]) == 2

    usage = client.get(f"/api/usage/summary?project_id={pid}", headers=headers).json()
    assert usage["total_tokens"] == 62
    assert usage["total_requests"] == 1

    # Test non-streaming agent run with mocked completion
    fake_res = GatewayResult(
        content="## Architecture\nFastAPI + React",
        reasoning_content="",
        provider="nvidia",
        model="nvidia/nemotron-3.5-super-vl-120b-a12b",
        prompt_tokens=40,
        completion_tokens=15,
        total_tokens=55,
        latency_ms=95,
    )
    with patch("app.api.agents.ai_gateway.complete_chat", new=AsyncMock(return_value=fake_res)):
        ar = client.post(
            "/api/agents/run",
            headers=headers,
            json={
                "agent_name": "architect",
                "project_id": pid,
                "prompt": "Generate architecture",
                "save_as_artifact": True,
            },
        )
        assert ar.status_code == 200
        assert ar.json()["artifact_id"] is not None


def test_usage_analytics_budgets_rate_limits_and_csv(client_and_db):
    client, _, tmp_path = client_and_db
    headers = _register_and_auth(client, "analyticsuser")
    ws = tmp_path / "analytics_ws"
    ws.mkdir()
    proj = client.post(
        "/api/projects",
        headers=headers,
        json={"name": "Analytics Project", "root_directory": str(ws)},
    ).json()
    pid = proj["id"]

    # 1. Completed request with real usage + reasoning_tokens
    res1 = GatewayResult(
        content="ok",
        reasoning_content="thought",
        provider="nvidia",
        model="nvidia/nemotron-3.5-super-vl-120b-a12b",
        prompt_tokens=600,
        completion_tokens=400,
        reasoning_tokens=150,
        total_tokens=1000,
        usage_available=True,
        retry_count=1,
        http_status=200,
        latency_ms=310,
    )
    with patch("app.api.chat.ai_gateway.complete_chat", new=AsyncMock(return_value=res1)):
        r1 = client.post(
            "/api/chat",
            headers=headers,
            json={"project_id": pid, "message": "Hello", "mode": "architect"},
        )
        assert r1.status_code == 200

    # 2. Streaming request where provider omitted usage -> marked unavailable, NOT fabricated
    async def no_usage_stream(**_kwargs):
        yield {"type": "delta", "text": "Streaming without usage"}
        yield {
            "type": "done",
            "content": "Streaming without usage",
            "reasoning_content": "",
            "provider": "nvidia",
            "model": "nvidia/nemotron-3.5-super-vl-120b-a12b",
            "prompt_tokens": 0,
            "completion_tokens": 0,
            "reasoning_tokens": 0,
            "total_tokens": 0,
            "usage_available": False,
            "retry_count": 0,
            "http_status": 200,
            "latency_ms": 80,
        }

    with patch("app.api.chat.ai_gateway.stream_chat", side_effect=no_usage_stream):
        r2 = client.post(
            "/api/chat/stream",
            headers=headers,
            json={"project_id": pid, "message": "Stream check", "mode": "general"},
        )
        assert r2.status_code == 200

    # 3. Simulated 429 rate-limit error recorded
    from app.services.ai_gateway import ProviderRequestError

    with patch(
        "app.api.chat.ai_gateway.complete_chat",
        new=AsyncMock(
            side_effect=ProviderRequestError("Rate limit 429", http_status=429, is_rate_limit=True, retry_count=2)
        ),
    ):
        r3 = client.post(
            "/api/chat",
            headers=headers,
            json={"project_id": pid, "message": "Trigger 429", "mode": "general"},
        )
        assert r3.status_code == 502

    # Verify all 10 endpoints
    sum_resp = client.get("/api/usage/summary", headers=headers).json()
    assert sum_resp["total_requests"] == 3
    assert sum_resp["successful_requests"] == 2
    assert sum_resp["failed_requests"] == 1
    assert sum_resp["usage_unavailable_requests"] == 1
    assert sum_resp["prompt_tokens"] == 600
    assert sum_resp["completion_tokens"] == 400
    assert sum_resp["reasoning_tokens"] == 150
    assert sum_resp["total_tokens"] == 1000
    assert sum_resp["estimated_cost_usd"] is None

    daily = client.get("/api/usage/daily", headers=headers).json()
    assert len(daily["series"]) == 1
    assert daily["series"][0]["total_tokens"] == 1000

    monthly = client.get("/api/usage/monthly", headers=headers).json()
    assert len(monthly["series"]) == 1

    models = client.get("/api/usage/models", headers=headers).json()
    assert models["models"][0]["model"] == "nvidia/nemotron-3.5-super-vl-120b-a12b"

    projs = client.get("/api/usage/projects", headers=headers).json()
    assert projs["projects"][0]["project_name"] == "Analytics Project"

    hist = client.get("/api/usage/history?q=architect&sort_by=total_tokens&sort_dir=desc", headers=headers).json()
    assert hist["total"] == 1
    assert hist["items"][0]["agent_mode"] == "architect"

    rl = client.get("/api/usage/rate-limits", headers=headers).json()
    assert rl["http_429_count"] == 1
    assert rl["total_retries"] == 3
    assert rl["configured_rpm_limit"] is None

    # Budget configuration & alert thresholds (>=100% triggers alert; guard blocks ONLY if enforce_guard=True)
    b_get = client.get("/api/usage/budget", headers=headers).json()
    assert b_get["monthly_token_budget"] == 2_000_000

    b_put = client.put(
        "/api/usage/budget",
        headers=headers,
        json={"monthly_token_budget": 1000, "enforce_guard": False, "configured_rpm_limit": 40},
    ).json()
    assert b_put["status_level"] == "exceeded"
    assert any(a["code"] == "budget_100" for a in b_put["alerts"])
    assert b_put["configured_rpm_limit"] == 40

    # Without enforce_guard, request is NOT blocked
    with patch("app.api.chat.ai_gateway.complete_chat", new=AsyncMock(return_value=res1)):
        ok_without_guard = client.post(
            "/api/chat",
            headers=headers,
            json={"project_id": pid, "message": "Should pass", "mode": "general"},
        )
        assert ok_without_guard.status_code == 200

    # With enforce_guard=True, request IS blocked
    client.put("/api/usage/budget", headers=headers, json={"enforce_guard": True})
    blocked_with_guard = client.post(
        "/api/chat",
        headers=headers,
        json={"project_id": pid, "message": "Should block", "mode": "general"},
    )
    assert blocked_with_guard.status_code == 429

    # CSV export
    csv_resp = client.get("/api/usage/export", headers=headers)
    assert csv_resp.status_code == 200
    assert "text/csv" in csv_resp.headers["content-type"]
    assert "Analytics Project" in csv_resp.text
