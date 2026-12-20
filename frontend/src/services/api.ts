import { useAppStore } from "@/stores/authStore";
import { handleLocalApiRequest, handleLocalStreamChat } from "./localDevice";

const API_BASE_KEY = "pikachu_api_base_url";

export function isLocalDeviceMode(): boolean {
  if (getApiBaseUrl()) return false;
  if (typeof window !== "undefined") {
    const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } })
      .Capacitor;
    if (cap?.isNativePlatform?.()) return true;
  }
  return false;
}

export function getApiBaseUrl(): string {
  try {
    return (localStorage.getItem(API_BASE_KEY) || "").replace(/\/+$/, "");
  } catch {
    return "";
  }
}

export function setApiBaseUrl(url: string): void {
  try {
    const cleaned = url.trim().replace(/\/+$/, "");
    if (cleaned) {
      localStorage.setItem(API_BASE_KEY, cleaned);
    } else {
      localStorage.removeItem(API_BASE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function resolveApiUrl(path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const base = getApiBaseUrl();
  return base ? `${base}${path}` : path;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  if (isLocalDeviceMode()) {
    return handleLocalApiRequest<T>(path, options);
  }
  const token = useAppStore.getState().token;
  const headers = new Headers(options.headers || {});
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (!(options.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  let resp: Response;
  try {
    resp = await fetch(resolveApiUrl(path), { ...options, headers });
  } catch (err) {
    if (err instanceof TypeError) {
      throw new ApiError(
        "Cannot connect to the Pikachu server. If you set a Custom Server URL, clear it or restart the Pikachu app.",
        0
      );
    }
    throw err;
  }
  const isAuthEndpoint =
    path.startsWith("/api/auth/login") || path.startsWith("/api/auth/register");
  if (resp.status === 401 && !isAuthEndpoint) {
    useAppStore.getState().clearAuth();
  }
  if (resp.status === 204) {
    return undefined as T;
  }

  const text = await resp.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { detail: text };
  }

  if (!resp.ok) {
    const detail =
      typeof data === "object" && data && "detail" in data
        ? String((data as { detail: unknown }).detail)
        : `Request failed with status ${resp.status}`;
    throw new ApiError(detail, resp.status);
  }
  return data as T;
}

export interface StreamEvent {
  type: "meta" | "delta" | "reasoning" | "done" | "error";
  conversation_id?: number;
  text?: string;
  message?: string;
  prompt_tokens?: number;
  completion_tokens?: number;
  latency_ms?: number;
  approvals_created?: Array<{
    id: number;
    title: string;
    description: string;
    risk_level: string;
    status: string;
    files_affected: string[];
    command_preview?: string | null;
    expected_result: string;
  }>;
}

export async function streamChat(
  body: Record<string, unknown>,
  onEvent: (ev: StreamEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  if (isLocalDeviceMode()) {
    return handleLocalStreamChat(body, onEvent, signal);
  }
  const token = useAppStore.getState().token;
  let resp: Response;
  try {
    resp = await fetch(resolveApiUrl("/api/chat/stream"), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (err instanceof TypeError) {
      throw new ApiError(
        "Cannot connect to the Pikachu server. Please restart the Pikachu app or check your Server URL.",
        0
      );
    }
    throw err;
  }

  if (!resp.ok || !resp.body) {
    const errText = await resp.text();
    throw new ApiError(errText || `Stream failed (${resp.status})`, resp.status);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split("\n\n");
    buffer = parts.pop() || "";
    for (const part of parts) {
      const line = part
        .split("\n")
        .find((l) => l.startsWith("data: "));
      if (!line) continue;
      const jsonStr = line.slice(6).trim();
      if (!jsonStr) continue;
      try {
        onEvent(JSON.parse(jsonStr) as StreamEvent);
      } catch {
        // Ignore malformed partial chunk
      }
    }
  }
}
