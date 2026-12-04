import React, { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUp,
  Bot,
  Check,
  Code2,
  Copy,
  FileText,
  Layers,
  Paperclip,
  Plus,
  RefreshCw,
  ShieldCheck,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { apiRequest, streamChat } from "@/services/api";
import { useAppStore } from "@/stores/authStore";
import type {
  AgentInfo,
  ApprovalItem,
  Conversation,
  DocumentItem,
  Message,
  Project,
  SettingsData,
} from "@/types";
import { ApprovalCard } from "@/components/ApprovalCard";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import { TomMark } from "@/components/TomMark";
import { Badge, Button, Select } from "@/components/ui";

interface ActiveArtifact {
  title: string;
  lang: string;
  code: string;
}

const QUICK_STARTERS = [
  {
    label: "Architect a system",
    mode: "architect",
    prompt: "Design a clean system architecture with a Mermaid diagram and component trade-offs for this project.",
    icon: Layers,
  },
  {
    label: "Plan MVP tasks",
    mode: "planner",
    prompt: "Break down the project requirements into prioritized MVP milestones, tasks, and dependencies.",
    icon: FileText,
  },
  {
    label: "Review project code",
    mode: "reviewer",
    prompt: "Review the current project structure and code for bugs, security risks, and maintainability improvements.",
    icon: ShieldCheck,
  },
  {
    label: "Autonomous build plan",
    mode: "autonomous",
    prompt: "Inspect the current workspace and prepare a step-by-step autonomous plan to scaffold the next feature.",
    icon: Bot,
  },
];

export function ChatPage({ forcedProjectId }: { forcedProjectId?: number }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const { user, activeProjectId, setActiveProjectId } = useAppStore();
  const effectiveProjectId = forcedProjectId ?? activeProjectId;

  const [conversationId, setConversationId] = useState<number | null>(() => {
    const q = searchParams.get("conversation");
    return q ? Number(q) : null;
  });
  const [mode, setMode] = useState("general");
  const [provider, setProvider] = useState<"nvidia" | "ollama">("nvidia");
  const [model, setModel] = useState("");
  const [input, setInput] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [streamingContent, setStreamingContent] = useState("");
  const [streamingReasoning, setStreamingReasoning] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [selectedDocIds, setSelectedDocIds] = useState<number[]>([]);
  const [inlineAttachments, setInlineAttachments] = useState<
    Array<{ filename: string; content_type: string; text_excerpt?: string; image_base64?: string }>
  >([]);
  const [pendingApprovals, setPendingApprovals] = useState<ApprovalItem[]>([]);
  const [artifact, setArtifact] = useState<ActiveArtifact | null>(null);
  const [artifactCopied, setArtifactCopied] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const q = searchParams.get("conversation");
    const nextId = q ? Number(q) : null;
    if (nextId !== conversationId) {
      setConversationId(nextId);
    }
  }, [searchParams]);

  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: () => apiRequest<SettingsData>("/api/settings"),
  });

  const { data: agents = [] } = useQuery({
    queryKey: ["agents"],
    queryFn: () => apiRequest<AgentInfo[]>("/api/agents"),
  });

  const { data: projects = [] } = useQuery({
    queryKey: ["projects"],
    queryFn: () => apiRequest<Project[]>("/api/projects"),
  });

  const { data: projectDocs = [] } = useQuery({
    queryKey: ["documents", effectiveProjectId],
    enabled: Boolean(effectiveProjectId),
    queryFn: () =>
      apiRequest<DocumentItem[]>(`/api/files?project_id=${effectiveProjectId}`),
  });

  useEffect(() => {
    setSelectedDocIds([]);
  }, [effectiveProjectId]);

  useEffect(() => {
    if (settings && !model) {
      setModel(
        provider === "ollama" ? settings.ollama_model : settings.nvidia_model
      );
    }
  }, [settings, provider, model]);

  useEffect(() => {
    if (!conversationId) {
      setMessages([]);
      return;
    }
    apiRequest<Conversation & { messages: Message[] }>(
      `/api/conversations/${conversationId}`
    )
      .then((conv) => {
        setMessages(conv.messages || []);
        if (conv.mode) setMode(conv.mode);
        if (conv.model) setModel(conv.model);
      })
      .catch(() => {
        setMessages([]);
      });
  }, [conversationId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, streamingContent]);

  const startNewChat = () => {
    setConversationId(null);
    setMessages([]);
    setPendingApprovals([]);
    setArtifact(null);
    setErrorMsg("");
    setSearchParams({});
  };

  const handleFileAttach = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.type.startsWith("image/")) {
      const reader = new FileReader();
      reader.onload = () => {
        setInlineAttachments((prev) => [
          ...prev,
          {
            filename: file.name,
            content_type: file.type,
            image_base64: String(reader.result || ""),
          },
        ]);
      };
      reader.readAsDataURL(file);
    } else {
      const txt = await file.text();
      setInlineAttachments((prev) => [
        ...prev,
        {
          filename: file.name,
          content_type: file.type || "text/plain",
          text_excerpt: txt.slice(0, 12000),
        },
      ]);
    }
    e.target.value = "";
  };

  const sendMessage = async (opts?: { regenerate?: boolean; overridePrompt?: string }) => {
    const text = (opts?.overridePrompt ?? input).trim();
    if (!text && !opts?.regenerate) return;

    setErrorMsg("");
    setIsStreaming(true);
    setStreamingContent("");
    setStreamingReasoning("");

    const promptToSend = opts?.regenerate
      ? [...messages].reverse().find((m) => m.role === "user")?.content || text
      : text;

    if (!opts?.regenerate) {
      const optimisticUser: Message = {
        id: Date.now(),
        conversation_id: conversationId ?? 0,
        role: "user",
        content: promptToSend,
        mode,
        model,
        tokens_prompt: 0,
        tokens_completion: 0,
        latency_ms: 0,
        attachments: inlineAttachments.map((a) => ({
          filename: a.filename,
          content_type: a.content_type,
        })),
        metadata: {},
        created_at: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, optimisticUser]);
      setInput("");
    } else {
      setMessages((prev) =>
        prev.length && prev[prev.length - 1].role === "assistant"
          ? prev.slice(0, -1)
          : prev
      );
    }

    const controller = new AbortController();
    abortRef.current = controller;
    let activeConvId = conversationId;

    try {
      await streamChat(
        {
          conversation_id: conversationId,
          project_id: effectiveProjectId,
          message: promptToSend,
          mode,
          model: model || undefined,
          provider,
          attachments: inlineAttachments,
          document_ids: selectedDocIds,
          regenerate_last: Boolean(opts?.regenerate),
        },
        (ev) => {
          if (ev.type === "meta" && ev.conversation_id) {
            activeConvId = ev.conversation_id;
            setConversationId(ev.conversation_id);
            if (!forcedProjectId) {
              setSearchParams({ conversation: String(ev.conversation_id) });
            }
          } else if (ev.type === "reasoning" && ev.text) {
            setStreamingReasoning((prev) => prev + ev.text);
          } else if (ev.type === "delta" && ev.text) {
            setStreamingContent((prev) => prev + ev.text);
          } else if (ev.type === "done") {
            if (ev.approvals_created?.length) {
              setPendingApprovals((prev) => [
                ...prev,
                ...ev.approvals_created!.map((a) => ({
                  ...a,
                  project_id: effectiveProjectId,
                  conversation_id: activeConvId,
                  action_type: "autonomous_plan",
                  created_at: new Date().toISOString(),
                })),
              ]);
            }
          } else if (ev.type === "error") {
            setErrorMsg(ev.message || "Model request failed.");
          }
        },
        controller.signal
      );

      setInlineAttachments([]);
      if (activeConvId) {
        const refreshed = await apiRequest<Conversation & { messages: Message[] }>(
          `/api/conversations/${activeConvId}`
        );
        setMessages(refreshed.messages || []);
        queryClient.invalidateQueries({ queryKey: ["conversations"] });
        queryClient.invalidateQueries({ queryKey: ["usage-summary"] });
        queryClient.invalidateQueries({ queryKey: ["approvals"] });
      }
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setErrorMsg(err instanceof Error ? err.message : "Streaming error.");
      }
    } finally {
      setIsStreaming(false);
      setStreamingContent("");
      setStreamingReasoning("");
      abortRef.current = null;
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
    setIsStreaming(false);
  };

  const handleCopyMessage = async (msg: Message) => {
    await navigator.clipboard.writeText(msg.content);
    setCopiedId(msg.id);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const handleDeleteConv = async (id: number) => {
    await apiRequest(`/api/conversations/${id}`, { method: "DELETE" });
    startNewChat();
    queryClient.invalidateQueries({ queryKey: ["conversations"] });
  };

  const openArtifact = (title: string, lang: string, code: string) => {
    setArtifact({ title, lang, code });
  };

  const firstName = (user?.full_name || user?.username || "Engineer").split(" ")[0];
  const isEmptyState = messages.length === 0 && !isStreaming;

  const composerCard = (
    <div className="bg-surface border border-border rounded-2xl shadow-composer p-3.5 transition-shadow focus-within:border-accent/50">
      {(inlineAttachments.length > 0 || selectedDocIds.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5 mb-2.5">
          {inlineAttachments.map((a, idx) => (
            <Badge key={idx} tone="blue" className="gap-1">
              {a.filename}
              <button
                type="button"
                onClick={() =>
                  setInlineAttachments((prev) => prev.filter((_, i) => i !== idx))
                }
              >
                <X className="w-3 h-3" />
              </button>
            </Badge>
          ))}
          {selectedDocIds.map((did) => {
            const d = projectDocs.find((x) => x.id === did);
            return (
              <Badge key={did} tone="amber" className="gap-1">
                Doc: {d?.original_filename || did}
                <button
                  type="button"
                  onClick={() =>
                    setSelectedDocIds((prev) => prev.filter((id) => id !== did))
                  }
                >
                  <X className="w-3 h-3" />
                </button>
              </Badge>
            );
          })}
        </div>
      )}

      <textarea
        rows={isEmptyState ? 3 : 2}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (!isStreaming) sendMessage();
          }
        }}
        placeholder="How can TOM help you today?"
        className="w-full resize-none bg-transparent text-[15px] text-ink placeholder:text-muted/75 focus:outline-none leading-relaxed"
      />

      <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 mt-1 border-t border-border/50">
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            onChange={handleFileAttach}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="Attach file or image"
            className="w-8 h-8 rounded-lg border border-border/80 flex items-center justify-center text-muted hover:text-ink hover:bg-subtle transition-colors"
          >
            <Paperclip className="w-4 h-4" />
          </button>

          {!forcedProjectId && (
            <Select
              className="text-xs bg-subtle/60 border-transparent hover:border-border rounded-lg py-1.5"
              value={effectiveProjectId ?? ""}
              onChange={(e) =>
                setActiveProjectId(e.target.value ? Number(e.target.value) : null)
              }
            >
              <option value="">General context</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          )}

          <Select
            className="text-xs bg-subtle/60 border-transparent hover:border-border rounded-lg py-1.5"
            value={mode}
            onChange={(e) => setMode(e.target.value)}
          >
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>

          {projectDocs.length > 0 && (
            <Select
              className="text-xs bg-subtle/60 border-transparent hover:border-border rounded-lg py-1.5 max-w-[140px]"
              value=""
              onChange={(e) => {
                const idVal = Number(e.target.value);
                if (idVal && !selectedDocIds.includes(idVal)) {
                  setSelectedDocIds((p) => [...p, idVal]);
                }
              }}
            >
              <option value="">+ Project doc</option>
              {projectDocs.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.original_filename}
                </option>
              ))}
            </Select>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Select
            className="text-xs bg-transparent border-transparent hover:bg-subtle rounded-lg py-1.5 max-w-[190px] text-muted"
            value={provider === "ollama" ? "ollama" : model}
            onChange={(e) => {
              if (e.target.value === "ollama") {
                setProvider("ollama");
                if (settings) setModel(settings.ollama_model);
              } else {
                setProvider("nvidia");
                setModel(e.target.value);
              }
            }}
          >
            {(settings?.verified_models ?? []).map((m) => (
              <option key={m.id} value={m.id}>
                {m.name.replace("NVIDIA ", "")}
              </option>
            ))}
            {settings?.ollama_enabled && (
              <option value="ollama">Ollama ({settings.ollama_model})</option>
            )}
          </Select>

          {isStreaming ? (
            <button
              type="button"
              onClick={handleStop}
              title="Stop generating"
              className="w-8 h-8 rounded-lg bg-ink text-white flex items-center justify-center hover:bg-ink/85 transition-colors"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              disabled={!input.trim()}
              onClick={() => sendMessage()}
              title="Send message"
              className="w-8 h-8 rounded-lg bg-accent text-white flex items-center justify-center hover:bg-accent-hover disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
            >
              <ArrowUp className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <div
      className={`flex h-full ${
        forcedProjectId ? "min-h-[620px] rounded-xl border border-border bg-canvas overflow-hidden" : ""
      }`}
    >
      {/* Main Chat Column */}
      <div className="flex-1 flex flex-col min-w-0 h-full">
        {!isEmptyState && (
          <div className="px-5 py-2.5 border-b border-border/80 flex items-center justify-between bg-canvas/95 backdrop-blur-sm shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <TomMark className="w-4 h-4 shrink-0" />
              <span className="text-sm font-medium text-ink truncate">
                TOM AI
              </span>
              <Badge tone="amber">
                {agents.find((a) => a.id === mode)?.name || mode}
              </Badge>
            </div>
            <div className="flex items-center gap-1.5">
              <Button size="sm" variant="ghost" onClick={startNewChat}>
                <Plus className="w-3.5 h-3.5" /> New chat
              </Button>
              {conversationId && (
                <button
                  type="button"
                  onClick={() => handleDeleteConv(conversationId)}
                  title="Delete conversation"
                  className="p-1.5 rounded-lg text-muted hover:text-red-600 hover:bg-subtle"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        )}

        {isEmptyState ? (
          <div className="flex-1 overflow-y-auto flex flex-col items-center justify-center px-4 py-8">
            <div className="w-full max-w-[740px] space-y-6">
              <div className="flex flex-col items-center text-center space-y-3">
                <TomMark className="w-12 h-12" />
                <h1 className="font-serif text-[32px] md:text-[38px] font-normal text-ink tracking-tight leading-tight">
                  Back at it, {firstName}
                </h1>
                <p className="text-sm text-muted">
                  TOM AI · Central AI Engineering Assistant powered by NVIDIA Nemotron
                </p>
              </div>

              {composerCard}

              <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                {QUICK_STARTERS.map((s) => {
                  const Icon = s.icon;
                  return (
                    <button
                      key={s.label}
                      type="button"
                      onClick={() => {
                        setMode(s.mode);
                        setInput(s.prompt);
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-border bg-surface/70 hover:bg-subtle text-xs text-ink/80 transition-colors"
                    >
                      <Icon className="w-3.5 h-3.5 text-accent" />
                      {s.label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="flex-1 overflow-y-auto px-4 md:px-6 py-6">
              <div className="max-w-[760px] mx-auto space-y-7">
                {messages.map((m, idx) =>
                  m.role === "user" ? (
                    <div key={m.id} className="flex justify-end">
                      <div className="max-w-[82%] rounded-2xl bg-subtle px-4 py-3 text-[15px] text-ink leading-relaxed">
                        <div className="whitespace-pre-wrap">{m.content}</div>
                        {m.attachments?.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1">
                            {m.attachments.map((a, i) => (
                              <Badge key={i}>{a.filename}</Badge>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div key={m.id} className="group flex items-start gap-3.5">
                      <div className="w-7 h-7 rounded-full bg-surface border border-border flex items-center justify-center shrink-0 mt-0.5 p-1">
                        <TomMark className="w-full h-full" />
                      </div>
                      <div className="flex-1 min-w-0 space-y-2">
                        <div className="flex items-center gap-2 text-xs text-muted">
                          <span className="font-medium text-ink">TOM AI</span>
                          <span>·</span>
                          <span>{m.mode || "general"}</span>
                          {m.latency_ms > 0 && (
                            <span className="text-[11px]">
                              · {m.tokens_completion} tok · {m.latency_ms}ms
                            </span>
                          )}
                        </div>

                        {m.reasoning_content && (
                          <details className="text-xs text-muted bg-subtle/60 px-3 py-2 rounded-xl border border-border">
                            <summary className="cursor-pointer font-medium">
                              Thinking process
                            </summary>
                            <pre className="mt-2 whitespace-pre-wrap font-mono text-[11px] leading-relaxed">
                              {m.reasoning_content}
                            </pre>
                          </details>
                        )}

                        <MarkdownRenderer
                          content={m.content || m.reasoning_content || "(Empty response)"}
                          onOpenArtifact={openArtifact}
                        />

                        <div className="flex items-center gap-2 pt-1 opacity-75 group-hover:opacity-100 transition-opacity">
                          <button
                            type="button"
                            onClick={() => handleCopyMessage(m)}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-muted hover:bg-subtle hover:text-ink"
                          >
                            {copiedId === m.id ? (
                              <>
                                <Check className="w-3.5 h-3.5 text-accent" /> Copied
                              </>
                            ) : (
                              <>
                                <Copy className="w-3.5 h-3.5" /> Copy
                              </>
                            )}
                          </button>
                          {idx === messages.length - 1 && !isStreaming && (
                            <button
                              type="button"
                              onClick={() => sendMessage({ regenerate: true })}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs text-muted hover:bg-subtle hover:text-ink"
                            >
                              <RefreshCw className="w-3.5 h-3.5" /> Retry
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                )}

                {isStreaming && (
                  <div className="flex items-start gap-3.5">
                    <div className="w-7 h-7 rounded-full bg-surface border border-border flex items-center justify-center shrink-0 mt-0.5 p-1">
                      <TomMark className="w-full h-full animate-pulse" />
                    </div>
                    <div className="flex-1 min-w-0 space-y-2">
                      <div className="text-xs font-medium text-accent">
                        TOM AI is thinking ({provider.toUpperCase()})...
                      </div>
                      {streamingReasoning && (
                        <div className="text-[11px] font-mono text-muted bg-subtle/70 p-2.5 rounded-xl border border-border">
                          {streamingReasoning}
                        </div>
                      )}
                      {streamingContent && (
                        <MarkdownRenderer
                          content={streamingContent}
                          onOpenArtifact={openArtifact}
                        />
                      )}
                    </div>
                  </div>
                )}

                {pendingApprovals.map((ap) => (
                  <ApprovalCard key={ap.id} approval={ap} />
                ))}

                {errorMsg && (
                  <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-2">
                    <span>{errorMsg}</span>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => sendMessage({ regenerate: true })}
                    >
                      Retry
                    </Button>
                  </div>
                )}

                <div ref={bottomRef} />
              </div>
            </div>

            <div className="px-4 md:px-6 pb-4 pt-2 bg-canvas shrink-0">
              <div className="max-w-[760px] mx-auto">{composerCard}</div>
            </div>
          </>
        )}
      </div>

      {/* Claude-style Artifact Split Pane */}
      {artifact && (
        <aside className="hidden md:flex w-[44%] max-w-[600px] border-l border-border bg-surface flex-col h-full">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between">
            <div className="flex items-center gap-2 min-w-0">
              <Code2 className="w-4 h-4 text-accent shrink-0" />
              <span className="text-sm font-medium text-ink truncate">
                {artifact.title}
              </span>
              <Badge>{artifact.lang}</Badge>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="secondary"
                onClick={async () => {
                  await navigator.clipboard.writeText(artifact.code);
                  setArtifactCopied(true);
                  setTimeout(() => setArtifactCopied(false), 1500);
                }}
              >
                {artifactCopied ? (
                  <Check className="w-3.5 h-3.5 text-accent" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {artifactCopied ? "Copied" : "Copy"}
              </Button>
              <button
                type="button"
                onClick={() => setArtifact(null)}
                className="p-1.5 rounded-lg text-muted hover:bg-subtle hover:text-ink"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
          <div className="flex-1 overflow-auto p-4 bg-canvas/70">
            {artifact.lang === "mermaid" ? (
              <MarkdownRenderer content={`\`\`\`mermaid\n${artifact.code}\n\`\`\``} />
            ) : (
              <pre className="text-xs font-mono text-ink leading-relaxed whitespace-pre-wrap">
                {artifact.code}
              </pre>
            )}
          </div>
        </aside>
      )}
    </div>
  );
}
