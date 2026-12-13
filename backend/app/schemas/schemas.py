"""Pydantic request and response schemas."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field, field_validator


# --- Auth ---
class UserRegisterRequest(BaseModel):
    email: str = Field(..., min_length=3, max_length=255)
    username: str = Field(..., min_length=2, max_length=100)
    password: str = Field(..., min_length=6, max_length=128)
    full_name: str = Field(default="", max_length=150)

    @field_validator("email")
    @classmethod
    def validate_email(cls, v: str) -> str:
        v = v.strip().lower()
        if "@" not in v or "." not in v.split("@")[-1]:
            raise ValueError("Invalid email address")
        return v


class UserLoginRequest(BaseModel):
    username_or_email: str = Field(..., min_length=2, max_length=255)
    password: str = Field(..., min_length=1, max_length=128)


class UserResponse(BaseModel):
    id: int
    email: str
    username: str
    full_name: str
    is_active: bool
    created_at: datetime

    model_config = {"from_attributes": True}


class AuthTokenResponse(BaseModel):
    access_token: str
    token_type: str = "bearer"
    user: UserResponse


# --- Projects ---
class ProjectCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    description: str = Field(default="")
    problem_statement: str = Field(default="")
    tech_stack: List[str] = Field(default_factory=list)
    status: str = Field(default="active")
    root_directory: Optional[str] = Field(default=None)
    allow_write: bool = Field(default=True)
    allow_execute: bool = Field(default=True)


class ProjectUpdateRequest(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    description: Optional[str] = None
    problem_statement: Optional[str] = None
    tech_stack: Optional[List[str]] = None
    status: Optional[str] = None
    root_directory: Optional[str] = None
    memory_summary: Optional[str] = None


class ProjectResponse(BaseModel):
    id: int
    owner_id: int
    name: str
    description: str
    problem_statement: str
    tech_stack: List[str]
    status: str
    root_directory: Optional[str]
    memory_summary: str
    created_at: datetime
    updated_at: datetime


class ProjectArtifactCreateRequest(BaseModel):
    artifact_type: str = Field(..., min_length=1, max_length=64)
    title: str = Field(..., min_length=1, max_length=255)
    content: str = Field(..., min_length=1)
    created_by_agent: str = Field(default="user")


class ProjectArtifactResponse(BaseModel):
    id: int
    project_id: int
    artifact_type: str
    title: str
    content: str
    version: int
    created_by_agent: str
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class TechnicalDecisionCreateRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=255)
    context: str = Field(default="")
    decision: str = Field(..., min_length=1)
    consequences: str = Field(default="")
    status: str = Field(default="accepted")


class TechnicalDecisionResponse(BaseModel):
    id: int
    project_id: int
    title: str
    context: str
    decision: str
    consequences: str
    status: str
    created_at: datetime

    model_config = {"from_attributes": True}


# --- Chat & Conversations ---
class ChatAttachment(BaseModel):
    document_id: Optional[int] = None
    filename: str
    content_type: str = "text/plain"
    text_excerpt: Optional[str] = None
    image_base64: Optional[str] = None


class ChatRequest(BaseModel):
    conversation_id: Optional[int] = None
    project_id: Optional[int] = None
    message: str = Field(..., min_length=1)
    mode: str = Field(default="general")
    model: Optional[str] = None
    provider: Optional[str] = None  # "nvidia" or "ollama"
    attachments: List[ChatAttachment] = Field(default_factory=list)
    document_ids: List[int] = Field(default_factory=list)
    regenerate_last: bool = Field(default=False)
    edit_message_id: Optional[int] = None


class MessageResponse(BaseModel):
    id: int
    conversation_id: int
    role: str
    content: str
    reasoning_content: Optional[str] = None
    mode: Optional[str] = None
    model: Optional[str] = None
    tokens_prompt: int = 0
    tokens_completion: int = 0
    latency_ms: int = 0
    attachments: List[Dict[str, Any]] = Field(default_factory=list)
    metadata: Dict[str, Any] = Field(default_factory=dict)
    created_at: datetime


class ConversationResponse(BaseModel):
    id: int
    project_id: Optional[int]
    user_id: int
    title: str
    mode: str
    model: str
    created_at: datetime
    updated_at: datetime
    message_count: int = 0
    is_pinned: bool = False


class ConversationDetailResponse(ConversationResponse):
    messages: List[MessageResponse] = Field(default_factory=list)


# --- Agents ---
class AgentRunRequest(BaseModel):
    agent_name: str = Field(..., min_length=1, max_length=64)
    project_id: Optional[int] = None
    prompt: str = Field(..., min_length=1)
    model: Optional[str] = None
    provider: Optional[str] = None
    save_as_artifact: bool = Field(default=False)
    selected_files: List[str] = Field(default_factory=list)


class AgentRunResponse(BaseModel):
    id: int
    project_id: Optional[int]
    agent_name: str
    input_prompt: str
    output_content: str
    status: str
    tokens_used: int
    latency_ms: int
    error_message: Optional[str] = None
    created_at: datetime
    completed_at: Optional[datetime] = None

    model_config = {"from_attributes": True}


# --- Tasks ---
class TaskCreateRequest(BaseModel):
    project_id: int
    title: str = Field(..., min_length=1, max_length=255)
    description: str = Field(default="")
    status: str = Field(default="todo")
    priority: str = Field(default="medium")
    complexity: str = Field(default="medium")
    milestone: str = Field(default="MVP")
    dependencies: List[str] = Field(default_factory=list)
    assigned_agent: Optional[str] = None


class TaskUpdateRequest(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    status: Optional[str] = None
    priority: Optional[str] = None
    complexity: Optional[str] = None
    milestone: Optional[str] = None
    dependencies: Optional[List[str]] = None
    assigned_agent: Optional[str] = None


class TaskResponse(BaseModel):
    id: int
    project_id: int
    title: str
    description: str
    status: str
    priority: str
    complexity: str
    milestone: str
    dependencies: List[str]
    assigned_agent: Optional[str]
    created_at: datetime
    updated_at: datetime


# --- Workspace & Files ---
class WorkspacePermissionCreateRequest(BaseModel):
    project_id: int
    directory_path: str = Field(..., min_length=1)
    allow_read: bool = True
    allow_write: bool = False
    allow_execute: bool = False
    allow_git: bool = True


class WorkspacePermissionResponse(BaseModel):
    id: int
    project_id: int
    directory_path: str
    allow_read: bool
    allow_write: bool
    allow_execute: bool
    allow_git: bool
    is_active: bool
    created_at: datetime

    model_config = {"from_attributes": True}


class WorkspaceInspectRequest(BaseModel):
    project_id: int
    relative_path: str = Field(default=".")
    max_depth: int = Field(default=3, ge=1, le=6)


class WorkspaceSearchRequest(BaseModel):
    project_id: int
    query: str = Field(..., min_length=1, max_length=200)
    relative_path: str = Field(default=".")
    case_sensitive: bool = False


class WorkspaceFileReadRequest(BaseModel):
    project_id: int
    relative_path: str = Field(..., min_length=1)


class WorkspaceFileWriteRequest(BaseModel):
    project_id: int
    relative_path: str = Field(..., min_length=1)
    content: str
    reason: str = Field(default="Update file in project workspace")
    approval_id: Optional[int] = None


class WorkspaceFileCompareRequest(BaseModel):
    project_id: int
    relative_path: str = Field(..., min_length=1)
    proposed_content: str


# --- Approvals ---
class ApprovalDecisionRequest(BaseModel):
    comment: Optional[str] = None


class ApprovalResponse(BaseModel):
    id: int
    project_id: Optional[int]
    conversation_id: Optional[int]
    action_type: str
    title: str
    description: str
    files_affected: List[str]
    command_preview: Optional[str]
    expected_result: str
    risk_level: str
    status: str
    execution_output: Optional[str]
    reviewed_at: Optional[datetime]
    created_at: datetime


# --- Terminal ---
class TerminalPreviewRequest(BaseModel):
    project_id: int
    command: str = Field(..., min_length=1, max_length=2000)
    working_directory: Optional[str] = None
    explanation: str = Field(default="")


class TerminalExecuteRequest(BaseModel):
    project_id: int
    command: str = Field(..., min_length=1, max_length=2000)
    working_directory: Optional[str] = None
    approval_id: Optional[int] = None


# --- Git ---
class GitBranchCreateRequest(BaseModel):
    project_id: int
    branch_name: str = Field(..., min_length=1, max_length=120)
    checkout: bool = True
    approval_id: Optional[int] = None


class GitCommitRequest(BaseModel):
    project_id: int
    message: str = Field(..., min_length=1, max_length=500)
    files: List[str] = Field(default_factory=list)
    stage_all: bool = False
    approval_id: Optional[int] = None


# --- Settings ---
class ProviderSettingsUpdateRequest(BaseModel):
    nvidia_base_url: Optional[str] = None
    nvidia_api_key: Optional[str] = None
    nvidia_model: Optional[str] = None
    ollama_base_url: Optional[str] = None
    ollama_model: Optional[str] = None
    ollama_enabled: Optional[bool] = None
    max_context_tokens: Optional[int] = Field(default=None, ge=1000, le=128000)
    max_response_tokens: Optional[int] = Field(default=None, ge=128, le=16384)
    preferences: Optional[Dict[str, Any]] = None


class ProviderTestRequest(BaseModel):
    provider: str = Field(default="nvidia")
    model: Optional[str] = None
