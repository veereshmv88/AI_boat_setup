export interface User {
  id: number;
  email: string;
  username: string;
  full_name: string;
  is_active: boolean;
  created_at: string;
}

export interface Project {
  id: number;
  owner_id: number;
  name: string;
  description: string;
  problem_statement: string;
  tech_stack: string[];
  status: string;
  root_directory: string | null;
  memory_summary: string;
  created_at: string;
  updated_at: string;
}

export interface Conversation {
  id: number;
  project_id: number | null;
  user_id: number;
  title: string;
  mode: string;
  model: string;
  created_at: string;
  updated_at: string;
  message_count: number;
}

export interface Message {
  id: number;
  conversation_id: number;
  role: "user" | "assistant" | "system";
  content: string;
  reasoning_content?: string | null;
  mode?: string | null;
  model?: string | null;
  tokens_prompt: number;
  tokens_completion: number;
  latency_ms: number;
  attachments: Array<{ filename: string; content_type: string; document_id?: number }>;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface AgentInfo {
  id: string;
  name: string;
  role: string;
  description: string;
  artifact_type: string | null;
}

export interface AgentRun {
  id: number;
  project_id: number | null;
  agent_name: string;
  input_prompt: string;
  output_content: string;
  status: string;
  tokens_used: number;
  latency_ms: number;
  error_message?: string | null;
  created_at: string;
  completed_at?: string | null;
}

export interface ProjectArtifact {
  id: number;
  project_id: number;
  artifact_type: string;
  title: string;
  content: string;
  version: number;
  created_by_agent: string;
  created_at: string;
  updated_at: string;
}

export interface TechnicalDecision {
  id: number;
  project_id: number;
  title: string;
  context: string;
  decision: string;
  consequences: string;
  status: string;
  created_at: string;
}

export interface TaskItem {
  id: number;
  project_id: number;
  title: string;
  description: string;
  status: string;
  priority: string;
  complexity: string;
  milestone: string;
  dependencies: string[];
  assigned_agent?: string | null;
  created_at: string;
  updated_at: string;
}

export interface DocumentItem {
  id: number;
  project_id: number;
  original_filename: string;
  content_type: string;
  file_size: number;
  page_count?: number;
  processing_status?: string;
  ocr_confidence?: number | null;
  processing_error?: string | null;
  chunk_count: number;
  image_count?: number;
  table_count?: number;
  summary: string;
  analysis?: { markdown?: string; model?: string };
  created_at: string;
}

export interface DocumentPageItem {
  id: number;
  document_id: number;
  page_number: number;
  extracted_text: string;
  ocr_text: string;
  ocr_confidence?: number | null;
  tables: string[][][];
  has_images: boolean;
  is_scanned: boolean;
  needs_vision: boolean;
  vision_description: string;
}

export interface DocumentImageItem {
  id: number;
  document_id: number;
  page_number?: number | null;
  mime_type: string;
  width: number;
  height: number;
  ocr_text: string;
  ocr_confidence?: number | null;
  vision_description: string;
  is_blurry: boolean;
  preview_url: string;
}

export interface DocumentSearchHit {
  chunk_id: number;
  document_id: number;
  filename: string;
  page_number?: number | null;
  chunk_type: string;
  content: string;
  score: number;
}

export interface ApprovalItem {
  id: number;
  project_id: number | null;
  conversation_id: number | null;
  action_type: string;
  title: string;
  description: string;
  files_affected: string[];
  command_preview?: string | null;
  expected_result: string;
  risk_level: "low" | "medium" | "high" | string;
  status: "pending" | "approved" | "rejected" | "executed" | "failed" | string;
  execution_output?: string | null;
  reviewed_at?: string | null;
  created_at: string;
}

export interface WorkspacePermission {
  id: number;
  project_id: number;
  directory_path: string;
  allow_read: boolean;
  allow_write: boolean;
  allow_execute: boolean;
  allow_git: boolean;
  is_active: boolean;
  created_at: string;
}

export interface SettingsData {
  nvidia_base_url: string;
  has_nvidia_api_key: boolean;
  nvidia_api_key_masked: string;
  nvidia_model: string;
  has_gemini_api_key?: boolean;
  gemini_api_key_masked?: string;
  ollama_base_url: string;
  ollama_model: string;
  ollama_enabled: boolean;
  max_context_tokens: number;
  max_response_tokens: number;
  verified_models: Array<{
    id: string;
    name: string;
    supports_vision?: boolean;
    supports_reasoning?: boolean;
    recommended?: boolean;
  }>;
  preferences: Record<string, unknown>;
}

export interface UsageSummary {
  total_requests: number;
  successful_requests?: number;
  failed_requests?: number;
  error_requests: number;
  prompt_tokens: number;
  completion_tokens: number;
  reasoning_tokens?: number;
  total_tokens: number;
  avg_latency_ms: number;
  budget?: {
    monthly_token_budget: number;
    tokens_consumed: number;
    remaining_budget: number;
    usage_percentage: number;
    status_level: string;
    status_label: string;
    disclaimer: string;
  };
}
