/**
 * On-device local storage + direct NVIDIA API adapter for standalone mobile (Capacitor APK)
 * when no remote Pikachu backend server URL is configured.
 */

import type { StreamEvent } from "./api";
import { extractPdfTextClient, extractPptxTextClient } from "./clientDocExtractor";

const LOCAL_USERS_KEY = "pikachu_local_users_v1";
const LOCAL_CONVS_KEY = "pikachu_local_convs_v1";
const LOCAL_SETTINGS_KEY = "pikachu_local_settings_v1";
const LOCAL_BUDGET_KEY = "pikachu_local_budget_v1";
const LOCAL_DOCS_KEY = "pikachu_local_docs_v1";

const DEFAULT_MODELS = [
  {
    id: "nvidia/nemotron-3.5-super-vl-120b-a12b",
    name: "NVIDIA Nemotron 3.5 Super VL 120B",
    supports_vision: true,
    supports_reasoning: true,
    recommended: true,
  },
  {
    id: "nvidia/nemotron-3.5-lightning-30b-a3b",
    name: "NVIDIA Nemotron 3.5 Lightning 30B",
    supports_vision: false,
    supports_reasoning: true,
    recommended: false,
  },
  {
    id: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
    name: "NVIDIA Nemotron 3 Nano Omni 30B",
    supports_vision: true,
    supports_reasoning: true,
    recommended: false,
  },
];

interface LocalUser {
  id: number;
  email: string;
  username: string;
  full_name: string;
  password: string;
  is_active: boolean;
  created_at: string;
}

interface LocalMessage {
  id: number;
  conversation_id: number;
  role: "user" | "assistant";
  content: string;
  mode: string;
  model: string;
  tokens_prompt: number;
  tokens_completion: number;
  latency_ms: number;
  attachments: Array<{ filename: string; content_type: string }>;
  metadata: Record<string, unknown>;
  created_at: string;
}

interface LocalConversation {
  id: number;
  project_id: number | null;
  title: string;
  mode: string;
  model: string;
  is_pinned?: boolean;
  document_ids?: number[];
  created_at: string;
  updated_at: string;
  messages: LocalMessage[];
}

interface LocalSettings {
  nvidia_base_url: string;
  nvidia_api_key: string;
  nvidia_model: string;
  ollama_base_url: string;
  ollama_model: string;
  ollama_enabled: boolean;
  custom_instructions?: string;
}

interface LocalDoc {
  id: number;
  project_id: number;
  original_filename: string;
  content_type: string;
  file_size: number;
  page_count: number;
  processing_status: string;
  summary: string;
  extracted_text: string;
  data_url?: string;
  created_at: string;
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  localStorage.setItem(key, JSON.stringify(value));
}

async function compressImageToDataUrl(file: File): Promise<string> {
  const rawDataUrl = await new Promise<string>((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ""));
    r.onerror = () => resolve("");
    r.readAsDataURL(file);
  });
  if (!rawDataUrl || typeof document === "undefined") return rawDataUrl;

  return new Promise<string>((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 1280;
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const scale = Math.min(maxDim / width, maxDim / height);
        width = Math.max(1, Math.round(width * scale));
        height = Math.max(1, Math.round(height * scale));
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(rawDataUrl);
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      resolve(canvas.toDataURL("image/jpeg", 0.85));
    };
    img.onerror = () => resolve(rawDataUrl);
    img.src = rawDataUrl;
  });
}
function maskKey(secret: string): string {
  if (!secret) return "";
  if (secret.length <= 10) return "*".repeat(secret.length);
  return `${secret.slice(0, 6)}********${secret.slice(-4)}`;
}

function cleanChatTitle(raw: string): string {
  const line = (raw || "").trim().split(/\r?\n/)[0]?.trim().replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, "") || "";
  if (!line) return "New Chat";
  const filler = /^(?:for me|please|pls|kindly|hey|hi|hello|pikachu|can you|could you|would you|will you|give me|give one|tell me|show me|explain|describe|help me(?: with)?|i need|i want|how do i|how to|what is|what are|write a|write an|create a|create an|make a|make an|generate a|generate an)\b[\s:,-]*/i;
  let cleaned = line;
  for (let i = 0; i < 5; i++) {
    const next = cleaned.replace(filler, "").replace(/^[\s"'`“”‘’:-]+/, "");
    if (next === cleaned || !next) break;
    cleaned = next;
  }
  cleaned = cleaned.replace(/\s+/g, " ").replace(/[ .?!,:;]+$/, "");
  if (!cleaned) cleaned = line;
  if (cleaned[0] && cleaned[0] === cleaned[0].toLowerCase()) {
    cleaned = cleaned[0].toUpperCase() + cleaned.slice(1);
  }
  return cleaned.length > 48 ? `${cleaned.slice(0, 48).trim()}...` : cleaned;
}

function getSettingsState(): LocalSettings {
  return readJson<LocalSettings>(LOCAL_SETTINGS_KEY, {
    nvidia_base_url: "https://integrate.api.nvidia.com/v1",
    nvidia_api_key: "",
    nvidia_model: "nvidia/nemotron-3.5-super-vl-120b-a12b",
    ollama_base_url: "http://localhost:11434/v1",
    ollama_model: "llama3.2",
    ollama_enabled: false,
  });
}

function getBudgetState() {
  return readJson(LOCAL_BUDGET_KEY, {
    monthly_token_budget: 1000000,
    tokens_consumed: 0,
    remaining_budget: 1000000,
    usage_percentage: 0,
    status_level: "normal",
    status_label: "Normal",
    enforce_guard: false,
    rate_limit_error_threshold: 5,
    configured_rpm_limit: null as number | null,
  });
}

export async function handleLocalApiRequest<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const method = (options.method || "GET").toUpperCase();
  const url = new URL(path, "http://local.app");
  const pathname = url.pathname;
  const bodyObj =
    typeof options.body === "string" && options.body
      ? (JSON.parse(options.body) as Record<string, unknown>)
      : {};

  // Auth: Register
  if (pathname === "/api/auth/register" && method === "POST") {
    const users = readJson<LocalUser[]>(LOCAL_USERS_KEY, []);
    const email = String(bodyObj.email || "").trim().toLowerCase();
    const username = String(bodyObj.username || email.split("@")[0] || "user").trim();
    const full_name = String(bodyObj.full_name || username).trim();
    const password = String(bodyObj.password || "");
    if (!email || !password) {
      throw new Error("Please enter email and password.");
    }
    const existing = users.find((u) => u.email === email || u.username === username);
    if (existing) {
      throw new Error("Account already exists on this device. Please sign in.");
    }
    const user: LocalUser = {
      id: Date.now(),
      email,
      username,
      full_name,
      password,
      is_active: true,
      created_at: new Date().toISOString(),
    };
    users.push(user);
    writeJson(LOCAL_USERS_KEY, users);
    const { password: _p, ...safeUser } = user;
    return { access_token: `local-device-${user.id}`, user: safeUser } as T;
  }

  // Auth: Login
  if (pathname === "/api/auth/login" && method === "POST") {
    const users = readJson<LocalUser[]>(LOCAL_USERS_KEY, []);
    const ident = String(bodyObj.username_or_email || "").trim().toLowerCase();
    const password = String(bodyObj.password || "");
    const match = users.find(
      (u) =>
        (u.email === ident || u.username.toLowerCase() === ident) &&
        u.password === password
    );
    if (!match) {
      throw new Error("Invalid credentials on this device.");
    }
    const { password: _p, ...safeUser } = match;
    return { access_token: `local-device-${match.id}`, user: safeUser } as T;
  }

  // Settings
  if (pathname === "/api/settings" && method === "GET") {
    const s = getSettingsState();
    return {
      nvidia_base_url: s.nvidia_base_url,
      has_nvidia_api_key: Boolean(s.nvidia_api_key),
      nvidia_api_key_masked: maskKey(s.nvidia_api_key),
      nvidia_model: s.nvidia_model,
      ollama_base_url: s.ollama_base_url,
      ollama_model: s.ollama_model,
      ollama_enabled: s.ollama_enabled,
      max_context_tokens: 16000,
      max_response_tokens: 4096,
      verified_models: DEFAULT_MODELS,
      preferences: {
        theme: "dark",
        stream: true,
        custom_instructions: s.custom_instructions || "",
      },
    } as T;
  }

  if (pathname === "/api/settings/provider" && method === "PUT") {
    const s = getSettingsState();
    const prefs =
      bodyObj.preferences && typeof bodyObj.preferences === "object"
        ? (bodyObj.preferences as Record<string, unknown>)
        : null;
    const next: LocalSettings = {
      nvidia_base_url: String(bodyObj.nvidia_base_url || s.nvidia_base_url).trim(),
      nvidia_api_key:
        typeof bodyObj.nvidia_api_key === "string" && bodyObj.nvidia_api_key.trim()
          ? bodyObj.nvidia_api_key.trim()
          : s.nvidia_api_key,
      nvidia_model: String(bodyObj.nvidia_model || s.nvidia_model).trim(),
      ollama_base_url: String(bodyObj.ollama_base_url || s.ollama_base_url).trim(),
      ollama_model: String(bodyObj.ollama_model || s.ollama_model).trim(),
      ollama_enabled:
        typeof bodyObj.ollama_enabled === "boolean"
          ? bodyObj.ollama_enabled
          : s.ollama_enabled,
      custom_instructions:
        prefs && typeof prefs.custom_instructions === "string"
          ? prefs.custom_instructions.trim().slice(0, 2000)
          : s.custom_instructions || "",
    };
    writeJson(LOCAL_SETTINGS_KEY, next);
    return { ok: true } as T;
  }

  if (pathname === "/api/settings/test-provider" && method === "POST") {
    const s = getSettingsState();
    if (!s.nvidia_api_key) {
      return { ok: false, message: "Please enter and save your NVIDIA API key first." } as T;
    }
    try {
      const resp = await fetch(`${s.nvidia_base_url.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${s.nvidia_api_key}`,
        },
        body: JSON.stringify({
          model: String(bodyObj.model || s.nvidia_model),
          messages: [{ role: "user", content: "Reply with: Connected" }],
          max_tokens: 12,
        }),
      });
      if (!resp.ok) {
        return {
          ok: false,
          message:
            resp.status === 401 || resp.status === 403
              ? "Authentication failed (401/403). Please verify your NVIDIA API key."
              : `Provider returned HTTP ${resp.status}`,
        } as T;
      }
      const data = await resp.json();
      const reply = data?.choices?.[0]?.message?.content || "Connected";
      return { ok: true, message: "Connection successful!", sample_reply: String(reply) } as T;
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? err.message : "Network error reaching NVIDIA API.",
      } as T;
    }
  }

  // Budget / Limits
  if (pathname === "/api/usage/budget" && method === "GET") {
    return getBudgetState() as T;
  }

  if (pathname === "/api/usage/budget" && method === "PUT") {
    const cur = getBudgetState();
    const limit = Number(bodyObj.monthly_token_budget || cur.monthly_token_budget);
    const consumed = cur.tokens_consumed || 0;
    const pct = limit > 0 ? Math.round((consumed / limit) * 100) : 0;
    const updated = {
      ...cur,
      monthly_token_budget: limit,
      remaining_budget: Math.max(0, limit - consumed),
      usage_percentage: pct,
      enforce_guard:
        typeof bodyObj.enforce_guard === "boolean" ? bodyObj.enforce_guard : cur.enforce_guard,
      rate_limit_error_threshold: Number(
        bodyObj.rate_limit_error_threshold || cur.rate_limit_error_threshold
      ),
      configured_rpm_limit: bodyObj.clear_rpm_limit
        ? null
        : bodyObj.configured_rpm_limit !== undefined
          ? Number(bodyObj.configured_rpm_limit)
          : cur.configured_rpm_limit,
    };
    writeJson(LOCAL_BUDGET_KEY, updated);
    return updated as T;
  }

  // Conversations
  if (pathname === "/api/conversations" && method === "GET") {
    const qParam = (url.searchParams.get("q") || "").trim().toLowerCase();
    let convs = readJson<LocalConversation[]>(LOCAL_CONVS_KEY, []);
    if (qParam) {
      convs = convs.filter(
        (c) =>
          c.title.toLowerCase().includes(qParam) ||
          c.messages.some((m) => m.content.toLowerCase().includes(qParam))
      );
    }
    convs = [...convs].sort((a, b) => (a.is_pinned ? 0 : 1) - (b.is_pinned ? 0 : 1));
    return convs.map(({ messages: _m, ...c }) => c) as T;
  }

  const convMatch = pathname.match(/^\/api\/conversations\/(\d+)$/);
  if (convMatch) {
    const cid = Number(convMatch[1]);
    const convs = readJson<LocalConversation[]>(LOCAL_CONVS_KEY, []);
    if (method === "GET") {
      const found = convs.find((c) => c.id === cid);
      if (!found) throw new Error("Conversation not found.");
      return found as T;
    }
    if (method === "PATCH") {
      const idx = convs.findIndex((c) => c.id === cid);
      if (idx === -1) throw new Error("Conversation not found.");
      const updated = { ...convs[idx], updated_at: new Date().toISOString() };
      if ("title" in bodyObj) {
        const newTitle = String(bodyObj.title || "").trim().slice(0, 120);
        if (!newTitle) throw new Error("Title cannot be empty.");
        updated.title = newTitle;
      }
      if ("is_pinned" in bodyObj) {
        updated.is_pinned = Boolean(bodyObj.is_pinned);
      }
      convs[idx] = updated;
      writeJson(LOCAL_CONVS_KEY, convs);
      const { messages: _m, ...rest } = updated;
      return rest as T;
    }
    if (method === "DELETE") {
      writeJson(
        LOCAL_CONVS_KEY,
        convs.filter((c) => c.id !== cid)
      );
      return undefined as T;
    }
  }

  // Local Documents (images & text files)
  if (pathname === "/api/documents" && method === "GET") {
    return readJson<LocalDoc[]>(LOCAL_DOCS_KEY, []) as T;
  }

  if (pathname === "/api/documents/upload" && method === "POST" && options.body instanceof FormData) {
    const docs = readJson<LocalDoc[]>(LOCAL_DOCS_KEY, []);
    const files = options.body.getAll("files") as File[];
    const created: LocalDoc[] = [];
    for (const file of files) {
      const lowerName = file.name.toLowerCase();
      const isImg = file.type.startsWith("image/");
      const isPdf = lowerName.endsWith(".pdf") || file.type === "application/pdf";
      const isPptx = lowerName.endsWith(".pptx");
      const dataUrl = isImg ? await compressImageToDataUrl(file) : undefined;

      let textBody = "";
      let pageCount = 1;
      if (isPdf) {
        const res = await extractPdfTextClient(file).catch(() => ({ text: "", pageCount: 1 }));
        textBody = res.text;
        pageCount = res.pageCount;
      } else if (isPptx) {
        const res = await extractPptxTextClient(file).catch(() => ({ text: "", pageCount: 1 }));
        textBody = res.text;
        pageCount = res.pageCount;
      } else if (!isImg && file.size < 400_000) {
        textBody = await file.text().catch(() => "");
      }

      const doc: LocalDoc = {
        id: Date.now() + Math.floor(Math.random() * 1000),
        project_id: 1,
        original_filename: file.name,
        content_type: file.type || "application/octet-stream",
        file_size: file.size,
        page_count: pageCount,
        processing_status: "completed",
        summary: textBody
          ? textBody.slice(0, 220)
          : isImg
            ? "Image ready for visual analysis"
            : file.name,
        extracted_text: textBody,
        data_url: dataUrl,
        created_at: new Date().toISOString(),
      };
      docs.unshift(doc);
      created.push(doc);
    }
    writeJson(LOCAL_DOCS_KEY, docs.slice(0, 40));
    return created as T;
  }

  const docDelMatch = pathname.match(/^\/api\/documents\/(\d+)$/);
  if (docDelMatch && method === "DELETE") {
    const did = Number(docDelMatch[1]);
    const docs = readJson<LocalDoc[]>(LOCAL_DOCS_KEY, []);
    writeJson(
      LOCAL_DOCS_KEY,
      docs.filter((d) => d.id !== did)
    );
    return undefined as T;
  }

  const docStatusMatch = pathname.match(/^\/api\/documents\/(\d+)\/status$/);
  if (docStatusMatch && method === "GET") {
    const did = Number(docStatusMatch[1]);
    const docs = readJson<LocalDoc[]>(LOCAL_DOCS_KEY, []);
    const doc = docs.find((d) => d.id === did);
    return (
      doc || {
        id: did,
        project_id: 1,
        original_filename: "document",
        processing_status: "completed",
        page_count: 1,
      }
    ) as T;
  }

  return [] as unknown as T;
}

function isImageGenerationIntent(prompt: string): boolean {
  if (
    /\b(?:dfa|nfa|automata|state\s+diagram|state\s+machine|flowchart|sequence\s+diagram|class\s+diagram|er\s+diagram|entity\s+relationship|tree|graph|circuit|uml|svg|diagram|chart|plot|block\s+diagram|venn)\b/i.test(
      prompt
    )
  ) {
    return false;
  }
  return (
    /(?:create|generate|make|draw|design|render|paint|produce|sketch)\s+(?:me\s+)?(?:an?\s+)?(?:image|picture|photo|illustration|artwork|logo|poster|banner|icon|wallpaper|sketch|cartoon|portrait)/i.test(
      prompt
    ) || /^(?:draw|imagine|paint)\s+/i.test(prompt.trim())
  );
}

async function generateImageWithNvidia(
  apiKey: string,
  baseUrl: string,
  prompt: string
): Promise<string> {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  const headers: Record<string, string> = {
    Authorization: `Bearer ${apiKey}`,
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  const models = [
    "black-forest-labs/flux.1-schnell",
    "black-forest-labs/flux.1-dev",
    "stabilityai/stable-diffusion-3.5-large",
  ];
  let lastErr = "";

  for (const modelName of models) {
    const resp = await fetch(`${cleanBase}/images/generations`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: modelName,
        prompt: prompt.slice(0, 1000),
        size: "1024x1024",
        response_format: "b64_json",
      }),
    });
    if (resp.status === 404 || resp.status === 405 || resp.status === 422) {
      lastErr = `${modelName}: HTTP ${resp.status}`;
      continue;
    }
    if (!resp.ok) {
      const txt = await resp.text().catch(() => "");
      lastErr = `NVIDIA image API error (${resp.status}): ${txt.slice(0, 180)}`;
      continue;
    }
    const data = await resp.json();
    const item = data?.data?.[0];
    if (item?.b64_json) {
      return `![Generated image](data:image/png;base64,${item.b64_json})`;
    }
    if (item?.url) {
      return `![Generated image](${item.url})`;
    }
  }

  for (const modelName of models) {
    const resp = await fetch(`https://ai.api.nvidia.com/v1/genai/${modelName}`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        prompt: prompt.slice(0, 1000),
        width: 1024,
        height: 1024,
        steps: modelName.includes("schnell") ? 4 : 25,
      }),
    });
    if (resp.status === 404 || resp.status === 405 || resp.status === 422) {
      lastErr = `${modelName}: HTTP ${resp.status}`;
      continue;
    }
    if (!resp.ok) {
      const txt = await resp.text().catch(() => "");
      lastErr = `NVIDIA genai API error (${resp.status}): ${txt.slice(0, 180)}`;
      continue;
    }
    const data = await resp.json();
    const b64 = data?.artifacts?.[0]?.base64 || data?.image;
    if (b64) {
      return `![Generated image](data:image/png;base64,${b64})`;
    }
  }

  throw new Error(lastErr || "NVIDIA image generation did not return an image.");
}

async function generateImageWithPollinations(prompt: string): Promise<string> {
  const encoded = encodeURIComponent(prompt.trim().slice(0, 900));
  const url = `https://image.pollinations.ai/prompt/${encoded}?width=1024&height=1024&nologo=true&model=flux`;
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Pollinations image service returned HTTP ${resp.status}`);
  }
  const blob = await resp.blob();
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () =>
      typeof reader.result === "string"
        ? resolve(reader.result)
        : reject(new Error("Failed to read generated image."));
    reader.onerror = () => reject(new Error("Failed to read generated image."));
    reader.readAsDataURL(blob);
  });
  return `![Generated image](${dataUrl})`;
}

function buildLiveClockContext(): string {
  const now = new Date();
  const yesterday = new Date(now.getTime() - 86400000);
  const tomorrow = new Date(now.getTime() + 86400000);
  const fmtDate = (d: Date) =>
    d.toLocaleDateString("en-US", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    });
  const isoDate = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const timeStr = now.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
  return (
    "Live System Clock (use these exact dates/times whenever asked about today, tomorrow, yesterday, or current time):\n" +
    `- Today: ${fmtDate(now)} (${isoDate(now)})\n` +
    `- Current Local Time: ${timeStr}\n` +
    `- Yesterday: ${fmtDate(yesterday)} (${isoDate(yesterday)})\n` +
    `- Tomorrow: ${fmtDate(tomorrow)} (${isoDate(tomorrow)})`
  );
}

function stripHtmlText(rawHtml: string): string {
  return rawHtml
    .replace(/<(?:script|style|noscript)[^>]*>[\s\S]*?<\/(?:script|style|noscript)>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

async function fetchLiveWebContext(query: string): Promise<string> {
  const q = query.trim();
  const liveRe =
    /(?:https?:\/\/|\b(?:today|tomorrow|tmr|yesterday|latest|current|currently|now|live|news|headline|headlines|politic\w*|election\w*|price|weather|forecast|temperature|score|stock|bitcoin|crypto|gold|silver|dollar|rupee|202[5-9]|recent|recently|who is|ceo|president|prime minister|release|version|update|match|cricket|football|winner|rate|exchange|search|internet|web)\b)/i;
  if (!q || !liveRe.test(q)) {
    return "";
  }
  const blocks: string[] = [];
  const encoded = encodeURIComponent(q.slice(0, 240));
  const withTimeout = (url: string, init?: RequestInit) =>
    Promise.race([
      fetch(url, init),
      new Promise<Response>((_, reject) => setTimeout(() => reject(new Error("timeout")), 7000)),
    ]);

  // 1. Read any URLs pasted by the user
  const urls = q.match(/https?:\/\/[^\s<>'"`]+/gi)?.slice(0, 2) || [];
  for (const url of urls) {
    try {
      const page = await withTimeout(url);
      if (page.ok) {
        const text = stripHtmlText(await page.text()).slice(0, 3500);
        if (text) blocks.push(`[Fetched Web Page: ${url}]\n${text}`);
      }
    } catch {
      // ignore URL fetch errors
    }
  }

  // 2. Live Google News RSS for news/political/current-events queries
  if (/\b(?:news|headline|headlines|politic\w*|election\w*|breaking|yesterday|today|latest|match|cricket|football|market|budget|parliament|government)\b/i.test(q)) {
    try {
      const newsQ = q
        .replace(
          /\b(?:what is|what's|tell me|give me|show me|yesterday's|yesterday|today's|today|tmr|tomorrow's|tomorrow|latest|recent|news|headline|headlines|in|of|for|the|about|on)\b/gi,
          " "
        )
        .replace(/['’]s\b/g, "")
        .replace(/\s+/g, " ")
        .trim();
      const rssUrl = newsQ
        ? `https://news.google.com/rss/search?q=${encodeURIComponent(`${newsQ} when:2d`.slice(0, 160))}&hl=en-IN&gl=IN&ceid=IN:en`
        : "https://news.google.com/rss?hl=en-IN&gl=IN&ceid=IN:en";
      const rss = await withTimeout(rssUrl);
      if (rss.ok) {
        const xml = await rss.text();
        const doc = new DOMParser().parseFromString(xml, "text/xml");
        const items = Array.from(doc.querySelectorAll("item")).slice(0, 8);
        const newsLines: string[] = [];
        for (const item of items) {
          const title = item.querySelector("title")?.textContent?.trim() || "";
          const pub = item.querySelector("pubDate")?.textContent?.trim() || "";
          const src = item.querySelector("source")?.textContent?.trim() || "";
          if (title) {
            const meta = [src, pub].filter(Boolean).join(" | ");
            newsLines.push(`- ${title}${meta ? ` (${meta})` : ""}`);
          }
        }
        if (newsLines.length) {
          blocks.push(`Live News Headlines:\n${newsLines.join("\n")}`);
        }
      }
    } catch {
      // ignore RSS errors
    }
  }

  // 3. DuckDuckGo HTML web search
  try {
    const ddgHtml = await withTimeout("https://html.duckduckgo.com/html/", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `q=${encoded}`,
    });
    if (ddgHtml.ok) {
      const htmlText = await ddgHtml.text();
      const titleMatches = Array.from(
        htmlText.matchAll(/class="result__a"[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)
      ).slice(0, 6);
      const snipMatches = Array.from(
        htmlText.matchAll(/class="result__snippet"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/g)
      );
      const webLines: string[] = [];
      titleMatches.forEach((m, idx) => {
        const href = m[1] || "";
        const tClean = stripHtmlText(m[2] || "");
        const sClean = snipMatches[idx] ? stripHtmlText(snipMatches[idx][1] || "") : "";
        if (tClean) {
          webLines.push(`- ${tClean}${sClean ? `: ${sClean}` : ""}${href ? ` [${href}]` : ""}`);
        }
      });
      if (webLines.length) {
        blocks.push(`Live Web Search Results:\n${webLines.join("\n")}`);
      }
    }
  } catch {
    // ignore DuckDuckGo errors
  }

  // 4. Wikipedia fallback if no results yet
  if (!blocks.length) {
    try {
      const wikiResp = await withTimeout(
        `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encoded}&utf8=&format=json&srlimit=3&origin=*`
      );
      if (wikiResp.ok) {
        const w = await wikiResp.json();
        const hits = w?.query?.search || [];
        const wikiLines: string[] = [];
        for (const h of hits.slice(0, 3)) {
          const title = String(h?.title || "");
          const snip = stripHtmlText(String(h?.snippet || ""));
          if (title && snip) {
            wikiLines.push(`- Wikipedia [${title}]: ${snip}`);
          }
        }
        if (wikiLines.length) {
          blocks.push(`Wikipedia Search Results:\n${wikiLines.join("\n")}`);
        }
      }
    } catch {
      // ignore web lookup errors
    }
  }

  return blocks.join("\n\n");
}

export async function handleLocalStreamChat(
  body: Record<string, unknown>,
  onEvent: (ev: StreamEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const s = getSettingsState();
  if (!s.nvidia_api_key) {
    onEvent({
      type: "error",
      message: "NVIDIA API key is not configured. Open Settings and add your nvapi-... key.",
    });
    return;
  }

  const convs = readJson<LocalConversation[]>(LOCAL_CONVS_KEY, []);
  const requestedCid = body.conversation_id ? Number(body.conversation_id) : null;
  let conv = requestedCid ? convs.find((c) => c.id === requestedCid) : undefined;
  const userText = String(body.message || "");
  const chosenModel = String(body.model || s.nvidia_model);
  const nowIso = new Date().toISOString();

  if (!conv) {
    conv = {
      id: Date.now(),
      project_id: null,
      title: cleanChatTitle(userText),
      mode: "general",
      model: chosenModel,
      created_at: nowIso,
      updated_at: nowIso,
      messages: [],
    };
    convs.unshift(conv);
  }

  const userMsg: LocalMessage = {
    id: Date.now(),
    conversation_id: conv.id,
    role: "user",
    content: userText,
    mode: "general",
    model: chosenModel,
    tokens_prompt: 0,
    tokens_completion: 0,
    latency_ms: 0,
    attachments: [],
    metadata: {},
    created_at: nowIso,
  };
  if (body.edit_message_id && conv.messages.length) {
    const editId = Number(body.edit_message_id);
    const idx = conv.messages.findIndex((m) => m.id === editId);
    if (idx >= 0) {
      conv.messages = conv.messages.slice(0, idx);
    }
  }
  if (!body.regenerate_last) {
    conv.messages.push(userMsg);
  } else if (conv.messages.length && conv.messages[conv.messages.length - 1].role === "assistant") {
    conv.messages.pop();
  }
  conv.updated_at = nowIso;
  writeJson(LOCAL_CONVS_KEY, convs);
  onEvent({ type: "meta", conversation_id: conv.id });

  // Build OpenAI-compatible payload:
  // - Only send raw image_url parts on the turn where the user actually attached them (requestedDocIds).
  //   Earlier image transcriptions are already in conversation history, so we never re-trigger image transcription on unrelated follow-ups.
  const requestedDocIds = Array.isArray(body.document_ids) ? (body.document_ids as number[]) : [];
  if (requestedDocIds.length > 0) {
    conv.document_ids = Array.from(new Set([...(conv.document_ids || []), ...requestedDocIds]));
  }
  const allDocs = readJson<LocalDoc[]>(LOCAL_DOCS_KEY, []);
  const currentTurnDocs = allDocs.filter((d) => requestedDocIds.includes(d.id));
  const imageDocs = currentTurnDocs.filter((d) => d.data_url);
  const hasImage = imageDocs.length > 0;
  const textDocIds = requestedDocIds.length > 0 ? requestedDocIds : conv.document_ids || [];
  const attachedDocs = allDocs.filter((d) => textDocIds.includes(d.id) && d.extracted_text);

  // Automatic image generation (NVIDIA NIM first, then free Pollinations.ai fallback)
  if (!hasImage && isImageGenerationIntent(userText)) {
    const startedAtImg = Date.now();
    let imgReply = "";
    let imgModel = "black-forest-labs/flux.1-schnell";
    let nvErr = "";

    if (s.nvidia_api_key) {
      try {
        imgReply = await generateImageWithNvidia(s.nvidia_api_key, s.nvidia_base_url, userText);
      } catch (nvError) {
        nvErr = nvError instanceof Error ? nvError.message : "NVIDIA image generation failed.";
      }
    }

    if (!imgReply) {
      try {
        imgReply = await generateImageWithPollinations(userText);
        imgModel = "pollinations/flux";
      } catch (polError) {
        const polMsg = polError instanceof Error ? polError.message : "Image generation failed.";
        onEvent({
          type: "error",
          message: nvErr ? `Image generation failed.\n- NVIDIA: ${nvErr}\n- Pollinations: ${polMsg}` : polMsg,
        });
        return;
      }
    }

    onEvent({ type: "delta", text: imgReply });
    const latencyImg = Date.now() - startedAtImg;
    conv.messages.push({
      id: Date.now() + 1,
      conversation_id: conv.id,
      role: "assistant",
      content: imgReply,
      mode: "general",
      model: imgModel,
      tokens_prompt: 0,
      tokens_completion: 0,
      latency_ms: latencyImg,
      attachments: [],
      metadata: {},
      created_at: new Date().toISOString(),
    });
    writeJson(LOCAL_CONVS_KEY, convs);
    onEvent({ type: "done", completion_tokens: 0, latency_ms: latencyImg });
    return;
  }
  const effectiveModel =
    hasImage && !chosenModel.includes("-vl-") && !chosenModel.includes("omni")
      ? "nvidia/nemotron-3.5-super-vl-120b-a12b"
      : chosenModel;

  const docTextContext = attachedDocs
    .filter((d) => d.extracted_text)
    .map((d) => `[Document: ${d.original_filename}]\n${d.extracted_text.slice(0, 24000)}`)
    .join("\n\n");

  const priorMessages = conv.messages.slice(-61, -1).map((m) => ({
    role: m.role,
    content: m.content,
  }));

  const liveClock = buildLiveClockContext();
  const liveWeb = await fetchLiveWebContext(userText);

  const apiMessages: Array<Record<string, unknown>> = [
    {
      role: "system",
      content:
        "Your name is Pikachu, an advanced, deeply knowledgeable, and thorough AI assistant. Do NOT repeat 'I'm Pikachu' at the start of every reply. " +
        "You CAN generate images directly in chat when asked to create, draw, or generate an image — never say you cannot generate images. " +
        "When asked to draw a technical diagram, DFA, NFA, state machine, graph, tree, circuit, or architecture drawing (or when the user says 'draw' for a topic in the conversation), output a clean, self-contained ```svg code block so it renders directly inline. " +
        "Follow these strict SVG geometry and styling rules: " +
        "use viewBox='0 0 760 300'; align main states horizontally on y=145 (210px apart, r=38); " +
        "every arrow must touch the exact circle border with zero gaps using <marker id='arrow' viewBox='0 0 10 10' refX='9' refY='5' markerWidth='7' markerHeight='7' orient='auto'><path d='M 0 1 L 10 5 L 0 9 z' fill='#9ca3af'/></marker>; " +
        "self-loops use M (cx-14),(cy-35) C (cx-28),(cy-92) (cx+28),(cy-92) (cx+14),(cy-35); " +
        "use filled state circles with centered white text (start fill='#4b5563', middle fill='#0f6b58', final fill='#4338ca' with inner ring r=32) and stroke='#9ca3af' arrows. " +
        "Always read the ENTIRE conversation history carefully and maintain full continuity: when the user asks follow-ups like 'continue', 'give next content', 'next', or replies with a short confirmation like 'ok', 'yes', 'sure', or 'go ahead', immediately fulfill the exact offer or topic from your previous message — never ignore your own offer or re-transcribe earlier images. " +
        "When a user asks a new question on a new topic, answer it directly on its own merits without forcing unrelated ties back to an earlier image or question. " +
        "Provide comprehensive, advanced, well-structured, and deeply detailed explanations with clear examples, edge cases, and practical depth rather than shallow summaries. " +
        "When images are attached, carefully read and transcribe all visible text, numbers, tables, diagrams, and details accurately without guessing unreadable parts.\n\n" +
        liveClock +
        (s.custom_instructions
          ? `\n\nUser Custom Instructions (follow these preferences in your responses):\n${s.custom_instructions.slice(0, 2000)}`
          : "") +
        (liveWeb ? `\n\n${liveWeb}` : "") +
        (docTextContext ? `\n\nAttached document content:\n${docTextContext}` : ""),
    },
    ...priorMessages,
  ];

  const enrichedUserText = liveWeb
    ? `${userText}\n\n[Live Internet & News Context retrieved right now — use these real-time results directly in your answer with dates and sources:]\n${liveWeb}`
    : userText;

  if (imageDocs.length > 0) {
    apiMessages.push({
      role: "user",
      content: [
        { type: "text", text: enrichedUserText },
        ...imageDocs.map((img) => ({
          type: "image_url",
          image_url: { url: img.data_url! },
        })),
      ],
    });
  } else {
    apiMessages.push({ role: "user", content: enrichedUserText });
  }

  const startedAt = Date.now();
  const resp = await fetch(`${s.nvidia_base_url.replace(/\/+$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${s.nvidia_api_key}`,
    },
    body: JSON.stringify({
      model: effectiveModel,
      messages: apiMessages,
      temperature: 0.5,
      max_tokens: 16384,
      stream: false,
    }),
    signal,
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    onEvent({
      type: "error",
      message:
        resp.status === 401 || resp.status === 403
          ? "NVIDIA API authentication failed. Please check your API key in Settings."
          : errText || `Request failed (${resp.status})`,
    });
    return;
  }

  const json = await resp.json();
  const fullReply = String(json?.choices?.[0]?.message?.content || "").trim();
  if (fullReply) {
    onEvent({ type: "delta", text: fullReply });
  }

  const latency = Date.now() - startedAt;
  const estTokens = Number(json?.usage?.total_tokens) || Math.max(1, Math.round(fullReply.length / 4));
  const assistantMsg: LocalMessage = {
    id: Date.now() + 1,
    conversation_id: conv.id,
    role: "assistant",
    content: fullReply || "(No response returned)",
    mode: "general",
    model: effectiveModel,
    tokens_prompt: 0,
    tokens_completion: estTokens,
    latency_ms: latency,
    attachments: [],
    metadata: {},
    created_at: new Date().toISOString(),
  };
  conv.messages.push(assistantMsg);
  writeJson(LOCAL_CONVS_KEY, convs);

  const budget = getBudgetState();
  budget.tokens_consumed = (budget.tokens_consumed || 0) + estTokens;
  budget.remaining_budget = Math.max(0, budget.monthly_token_budget - budget.tokens_consumed);
  budget.usage_percentage =
    budget.monthly_token_budget > 0
      ? Math.round((budget.tokens_consumed / budget.monthly_token_budget) * 100)
      : 0;
  writeJson(LOCAL_BUDGET_KEY, budget);

  onEvent({ type: "done", completion_tokens: estTokens, latency_ms: latency });
}
