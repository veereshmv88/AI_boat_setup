import React, { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowUp,
  BookOpen,
  Check,
  Code2,
  Copy,
  FileText,
  PenLine,
  Plus,
  RefreshCw,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { apiRequest, streamChat } from "@/services/api";
import { useAppStore } from "@/stores/authStore";
import type {
  ApprovalItem,
  Conversation,
  DocumentItem,
  Message,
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
    label: "Write & edit",
    mode: "general",
    prompt: "Help me draft a clear, concise summary or email about ",
    icon: PenLine,
  },
  {
    label: "Explain a concept",
    mode: "general",
    prompt: "Explain how transformers and attention mechanisms work in simple terms.",
    icon: BookOpen,
  },
  {
    label: "Code & debug",
    mode: "general",
    prompt: "Help me write or debug a function and explain any edge cases.",
    icon: Code2,
  },
  {
    label: "Analyze a document",
    mode: "general",
    prompt: "Summarize the key points, tables, and takeaways from my uploaded documents.",
    icon: FileText,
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
  const [isStreaming, setIsStreaming] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [selectedDocIds, setSelectedDocIds] = useState<number[]>([]);
  const [localPreviews, setLocalPreviews] = useState<Record<number, string>>({});
  const [uploadingCount, setUploadingCount] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [inlineAttachments, setInlineAttachments] = useState<
    Array<{ filename: string; content_type: string; text_excerpt?: string; image_base64?: string }>
  >([]);
  const [pendingApprovals, setPendingApprovals] = useState<ApprovalItem[]>([]);
  const [artifact, setArtifact] = useState<ActiveArtifact | null>(null);
  const [artifactCopied, setArtifactCopied] = useState(false);
  const [selectedExcerpt, setSelectedExcerpt] = useState("");
  const [selectionCopied, setSelectionCopied] = useState(false);
  const [quotedContext, setQuotedContext] = useState("");

  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const skipNextFetchRef = useRef(false);
  const messagesAreaRef = useRef<HTMLDivElement | null>(null);
  const mobileInputRef = useRef<HTMLTextAreaElement | null>(null);
  const desktopInputRef = useRef<HTMLTextAreaElement | null>(null);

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

  const { data: projectDocs = [] } = useQuery({
    queryKey: ["documents", effectiveProjectId],
    queryFn: () =>
      apiRequest<DocumentItem[]>(
        effectiveProjectId
          ? `/api/documents?project_id=${effectiveProjectId}`
          : "/api/documents"
      ),
    refetchInterval: (query) => {
      const docs = (query.state.data as DocumentItem[] | undefined) || [];
      const hasInFlight = docs.some(
        (d) => d.processing_status && !["completed", "failed"].includes(d.processing_status)
      );
      return hasInFlight ? 1500 : false;
    },
  });

  useEffect(() => {
    if (!conversationId) {
      setMessages([]);
      return;
    }
    if (skipNextFetchRef.current) {
      skipNextFetchRef.current = false;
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

  useEffect(() => {
    for (const el of [mobileInputRef.current, desktopInputRef.current]) {
      if (!el) continue;
      el.style.height = "auto";
      const nextH = Math.min(el.scrollHeight, 220);
      if (nextH > 0) el.style.height = `${nextH}px`;
    }
  }, [input, messages.length]);

  useEffect(() => {
    const handleSelection = () => {
      const sel = window.getSelection();
      const txt = sel?.toString().trim() || "";
      if (!txt || !messagesAreaRef.current || !sel?.anchorNode) {
        setSelectedExcerpt("");
        return;
      }
      if (messagesAreaRef.current.contains(sel.anchorNode)) {
        setSelectedExcerpt(txt.slice(0, 1500));
      } else {
        setSelectedExcerpt("");
      }
    };
    document.addEventListener("selectionchange", handleSelection);
    return () => document.removeEventListener("selectionchange", handleSelection);
  }, []);

  const startNewChat = () => {
    setConversationId(null);
    setMessages([]);
    setPendingApprovals([]);
    setArtifact(null);
    setErrorMsg("");
    setSearchParams({});
  };

  const uploadFilesToDocuments = async (fileList: FileList | File[]) => {
    const arr = Array.from(fileList);
    if (!arr.length) return;
    setErrorMsg("");
    setUploadingCount((c) => c + arr.length);

    try {
      const fd = new FormData();
      if (effectiveProjectId) {
        fd.append("project_id", String(effectiveProjectId));
      }
      const hasOnlySmallOrImages = arr.every((f) => f.type.startsWith("image/") || f.size < 500_000);
      fd.append("background", hasOnlySmallOrImages ? "false" : "true");
      const previewPromises = arr.map(
        (file) =>
          new Promise<{ name: string; dataUrl?: string }>((resolve) => {
            if (file.type.startsWith("image/")) {
              const r = new FileReader();
              r.onload = () => resolve({ name: file.name, dataUrl: String(r.result || "") });
              r.onerror = () => resolve({ name: file.name });
              r.readAsDataURL(file);
            } else {
              resolve({ name: file.name });
            }
          })
      );
      for (const file of arr) {
        fd.append("files", file);
      }

      const uploaded = await apiRequest<DocumentItem[]>("/api/documents/upload", {
        method: "POST",
        body: fd,
      });
      const previews = await Promise.all(previewPromises);
      setLocalPreviews((prev) => {
        const next = { ...prev };
        uploaded.forEach((doc, idx) => {
          const p = previews[idx];
          if (p?.dataUrl) next[doc.id] = p.dataUrl;
        });
        return next;
      });
      setSelectedDocIds((prev) => [
        ...prev,
        ...uploaded.map((d) => d.id).filter((id) => !prev.includes(id)),
      ]);
      if (!effectiveProjectId && uploaded[0]?.project_id) {
        setActiveProjectId(uploaded[0].project_id);
      }
      queryClient.invalidateQueries({ queryKey: ["documents"] });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Document upload failed.");
    } finally {
      setUploadingCount((c) => Math.max(0, c - arr.length));
    }
  };

  const handleFileAttach = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.length) {
      await uploadFilesToDocuments(e.target.files);
    }
    e.target.value = "";
  };

  const handleRemoveDocument = async (docId: number) => {
    setSelectedDocIds((prev) => prev.filter((id) => id !== docId));
    await apiRequest(`/api/documents/${docId}`, { method: "DELETE" });
    queryClient.invalidateQueries({ queryKey: ["documents"] });
  };

  const sendMessage = async (opts?: { regenerate?: boolean; overridePrompt?: string }) => {
    const baseText = (opts?.overridePrompt ?? input).trim();
    if (!baseText && !opts?.regenerate) return;
    const text =
      !opts?.regenerate && quotedContext
        ? `Regarding:\n> ${quotedContext.replace(/\n/g, "\n> ")}\n\n${baseText}`
        : baseText;

    setErrorMsg("");
    setIsStreaming(true);
    setStreamingContent("");
    if (!opts?.regenerate) {
      setQuotedContext("");
      setSelectedExcerpt("");
    }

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
            if (ev.conversation_id !== conversationId) {
              skipNextFetchRef.current = true;
              setConversationId(ev.conversation_id);
            }
            if (!forcedProjectId) {
              setSearchParams({ conversation: String(ev.conversation_id) });
            }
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

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items || []);
    const pastedImages: File[] = [];
    for (const item of items) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const blob = item.getAsFile();
        if (blob) {
          const ext = item.type.split("/")[1]?.replace("jpeg", "jpg") || "png";
          const file = new File([blob], `screenshot_${Date.now()}.${ext}`, {
            type: item.type,
          });
          pastedImages.push(file);
        }
      }
    }
    if (pastedImages.length > 0) {
      e.preventDefault();
      void uploadFilesToDocuments(pastedImages);
    }
  };

  const composerCard = (
    <div className="bg-surface border border-border rounded-[26px] px-2.5 py-2 md:rounded-2xl md:p-3.5 shadow-composer transition-shadow focus-within:border-accent/50">
      {selectedExcerpt && (
        <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-accent/40 bg-accent/10 px-2.5 py-1.5 text-xs">
          <span className="truncate text-ink/90 flex-1">
            &ldquo;{selectedExcerpt}&rdquo;
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => {
                setQuotedContext(selectedExcerpt);
                setSelectedExcerpt("");
                window.getSelection()?.removeAllRanges();
                mobileInputRef.current?.focus();
                desktopInputRef.current?.focus();
              }}
              className="px-2 py-0.5 rounded-md bg-accent text-white font-medium hover:bg-accent-hover"
            >
              Ask about this
            </button>
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard.writeText(selectedExcerpt);
                setSelectionCopied(true);
                setTimeout(() => setSelectionCopied(false), 1500);
              }}
              className="px-2 py-0.5 rounded-md border border-border bg-surface text-ink hover:bg-subtle inline-flex items-center gap-1"
            >
              {selectionCopied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
              {selectionCopied ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
      )}

      {quotedContext && (
        <div className="mb-2 flex items-start justify-between gap-2 rounded-xl border border-border bg-subtle/70 px-2.5 py-1.5 text-xs">
          <div className="min-w-0 flex-1">
            <div className="text-[10px] font-medium text-accent uppercase tracking-wide">
              Selected context for next question
            </div>
            <div className="text-ink/85 line-clamp-2">{quotedContext}</div>
          </div>
          <button
            type="button"
            onClick={() => setQuotedContext("")}
            className="text-muted hover:text-ink p-0.5"
            title="Clear quoted text"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {(inlineAttachments.length > 0 || selectedDocIds.length > 0 || uploadingCount > 0) && (
        <div className="space-y-2 mb-2.5">
          <div className="flex flex-wrap items-center gap-2">
            {uploadingCount > 0 && (
              <Badge tone="amber">Uploading {uploadingCount} file(s)...</Badge>
            )}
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
              const status = d?.processing_status || "completed";
              const statusLabel: Record<string, string> = {
                uploading: "Uploading",
                validating: "Validating",
                extracting_text: "Extracting text",
                running_ocr: "Running OCR",
                analysing_images: "Analysing images",
                indexing: "Indexing",
                completed: "Completed",
                failed: "Failed",
              };
              const tone =
                status === "failed"
                  ? "red"
                  : status === "completed"
                    ? "green"
                    : "amber";
              return (
                <div
                  key={did}
                  className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg border border-border bg-subtle/60 text-xs"
                >
                  {localPreviews[did] && (
                    <img
                      src={localPreviews[did]}
                      alt={d?.original_filename || "preview"}
                      className="w-6 h-6 rounded object-cover border border-border"
                    />
                  )}
                  <div className="flex flex-col">
                    <span className="font-medium text-ink max-w-[160px] truncate">
                      {d?.original_filename || `Document #${did}`}
                    </span>
                    <span className="text-[10px] text-muted">
                      {statusLabel[status] || status}
                      {d?.page_count ? ` · ${d.page_count}p` : ""}
                      {d?.processing_error ? ` · ${d.processing_error.slice(0, 40)}` : ""}
                    </span>
                  </div>
                  <Badge tone={tone}>{statusLabel[status] || status}</Badge>
                  <button
                    type="button"
                    title="Detach from message"
                    onClick={() =>
                      setSelectedDocIds((prev) => prev.filter((id) => id !== did))
                    }
                    className="text-muted hover:text-ink"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Delete document permanently"
                    onClick={() => handleRemoveDocument(did)}
                    className="text-muted hover:text-red-600"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              );
            })}
          </div>

          {selectedDocIds.length > 0 && (
            <div className="hidden md:flex flex-wrap items-center gap-1.5">
              {[
                ["Summarize PDF", "Summarize the attached document(s) with key points and page citations."],
                ["Search documents", "Search the attached document(s) for key definitions, numbers, and constraints."],
                ["Extract tables", "Extract all tables from the attached document(s) in Markdown format with page numbers."],
                ["Explain diagrams", "Explain any charts, screenshots, or technical diagrams in the attached document(s)."],
              ].map(([label, promptText]) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => setInput(promptText)}
                  className="px-2.5 py-1 rounded-full border border-border bg-canvas hover:bg-subtle text-[11px] text-ink/80 transition-colors"
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Mobile Claude-style auto-expanding pill composer */}
      <div className="md:hidden flex items-end gap-2">
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          title="Attach PDF or image"
          className="w-9 h-9 rounded-full bg-subtle/80 flex items-center justify-center text-ink hover:bg-subtle shrink-0"
        >
          <Plus className="w-4 h-4" />
        </button>
        <textarea
          ref={mobileInputRef}
          rows={1}
          enterKeyHint="enter"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onPaste={handlePaste}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              if (!isStreaming) sendMessage();
            }
          }}
          placeholder="Ask Pikachu"
          className="flex-1 resize-none bg-transparent text-[15px] text-ink placeholder:text-muted/80 focus:outline-none py-1.5 max-h-[220px] overflow-y-auto leading-snug"
        />
        {isStreaming ? (
          <button
            type="button"
            onClick={handleStop}
            title="Stop generating"
            className="w-9 h-9 rounded-full bg-ink text-canvas flex items-center justify-center shrink-0"
          >
            <Square className="w-3.5 h-3.5 fill-current" />
          </button>
        ) : (
          <button
            type="button"
            disabled={!input.trim()}
            onClick={() => sendMessage()}
            title="Send message"
            className="w-9 h-9 rounded-full bg-ink text-canvas flex items-center justify-center disabled:opacity-30 transition-opacity shrink-0"
          >
            <ArrowUp className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Desktop composer */}
      <div className="hidden md:block">
      <textarea
        ref={desktopInputRef}
        rows={isEmptyState ? 3 : 2}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onPaste={handlePaste}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            if (!isStreaming) sendMessage();
          }
        }}
        placeholder="Write a message... (Enter to send, Shift+Enter for new line)"
        className="w-full resize-none bg-transparent text-[15px] text-ink placeholder:text-muted/75 focus:outline-none max-h-[220px] overflow-y-auto leading-relaxed"
      />

      <div className="flex flex-wrap items-center justify-between gap-2 pt-2.5 mt-1 border-t border-border/50">
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept=".pdf,.png,.jpg,.jpeg,.docx,.pptx,.xlsx,.txt,.md,.json,.py,.ts,.tsx,.js,.csv"
            className="hidden"
            onChange={handleFileAttach}
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            title="Attach PDF, image, or paste screenshot (Ctrl+V)"
            className="w-8 h-8 rounded-lg border border-border/80 flex items-center justify-center text-muted hover:text-ink hover:bg-subtle transition-colors"
          >
            <Plus className="w-4 h-4" />
          </button>

          {projectDocs.length > 0 && (
            <Select
              className="text-xs bg-subtle/60 border-transparent hover:border-border rounded-lg py-1.5 max-w-[160px]"
              value=""
              onChange={(e) => {
                const idVal = Number(e.target.value);
                if (idVal && !selectedDocIds.includes(idVal)) {
                  setSelectedDocIds((p) => [...p, idVal]);
                }
              }}
            >
              <option value="">+ Attach document</option>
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
    </div>
  );

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        if (e.dataTransfer.files?.length) {
          uploadFilesToDocuments(e.dataTransfer.files);
        }
      }}
      className={`flex h-full relative ${
        forcedProjectId ? "min-h-[620px] rounded-xl border border-border bg-canvas overflow-hidden" : ""
      }`}
    >
      {isDragging && (
        <div className="absolute inset-0 z-30 bg-canvas/85 backdrop-blur-sm border-2 border-dashed border-accent rounded-xl flex items-center justify-center pointer-events-none">
          <div className="text-center space-y-1">
            <div className="font-serif text-xl text-ink">Drop PDFs or images here</div>
            <div className="text-xs text-muted">
              Supports PDF, scanned PDF, PNG, JPG, JPEG, DOCX, PPTX, XLSX, and code files
            </div>
          </div>
        </div>
      )}
      {/* Main Chat Column */}
      <div className="flex-1 flex flex-col min-w-0 h-full">
        {!isEmptyState && (
          <div className="hidden lg:flex px-5 py-2.5 border-b border-border/80 items-center justify-between bg-canvas/95 backdrop-blur-sm shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <TomMark className="w-4 h-4 shrink-0" />
              <span className="text-sm font-medium text-ink truncate">
                Pikachu
              </span>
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
                  How can I help you today?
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
            <div ref={messagesAreaRef} className="flex-1 overflow-y-auto overflow-x-hidden px-3.5 md:px-6 py-4 md:py-6">
              <div className="w-full max-w-[760px] mx-auto space-y-6">
                {messages.map((m, idx) =>
                  m.role === "user" ? (
                    <div key={m.id} className="flex justify-end w-full">
                      <div className="max-w-[85%] rounded-2xl bg-subtle px-4 py-2.5 text-[15px] text-ink leading-relaxed break-words overflow-hidden">
                        <div className="whitespace-pre-wrap break-words">{m.content}</div>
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
                    <div key={m.id} className="group flex items-start gap-3.5 w-full min-w-0">
                      <div className="hidden md:flex w-7 h-7 rounded-full bg-surface border border-border items-center justify-center shrink-0 mt-0.5 p-1">
                        <TomMark className="w-full h-full" />
                      </div>
                      <div className="flex-1 min-w-0 max-w-full space-y-1.5">
                        <div className="hidden md:flex items-center gap-2 text-xs text-muted">
                          <span className="font-medium text-ink">Pikachu</span>
                          {m.latency_ms > 0 && (
                            <span className="text-[11px]">
                              · {m.tokens_completion} tok · {m.latency_ms}ms
                            </span>
                          )}
                        </div>

                        <MarkdownRenderer
                          content={m.content || "(Empty response)"}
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
                      {!streamingContent && (
                        <div className="inline-flex items-center gap-2 text-xs text-muted">
                          <span className="w-2 h-2 rounded-full bg-accent animate-pulse" />
                          <span>Thinking...</span>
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

            <div className="px-4 md:px-6 pb-3 pt-2 bg-canvas shrink-0">
              <div className="max-w-[760px] mx-auto">
                {composerCard}
              </div>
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
