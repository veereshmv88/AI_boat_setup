import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Camera as CameraIcon,
  Check,
  Code2,
  Copy,
  Eye,
  FileText,
  Image as ImageIcon,
  MessageSquare,
  PenLine,
  Plus,
  RefreshCw,
  Square,
  Trash2,
  X,
} from "lucide-react";
import { apiRequest, streamChat } from "@/services/api";
import { Capacitor } from "@capacitor/core";
import { Camera, CameraResultType, CameraSource } from "@capacitor/camera";
import { useAppStore } from "@/stores/authStore";
import type {
  ApprovalItem,
  Conversation,
  DocumentItem,
  Message,
} from "@/types";
import { ApprovalCard } from "@/components/ApprovalCard";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import { TomMark } from "@/components/TomMark";
import { Badge, Button } from "@/components/ui";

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
  const [provider] = useState<"nvidia" | "ollama">("nvidia");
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
  const [artifactViewMode, setArtifactViewMode] = useState<"preview" | "code">("preview");
  const [artifactCopied, setArtifactCopied] = useState(false);
  const [editingMsgId, setEditingMsgId] = useState<number | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [selectionMenu, setSelectionMenu] = useState<{
    text: string;
    x: number;
    y: number;
  } | null>(null);
  const [inputMenu, setInputMenu] = useState<{
    x: number;
    y: number;
    target: HTMLTextAreaElement;
    selectedText: string;
  } | null>(null);
  const [quotedContext, setQuotedContext] = useState("");
  const [showScrollDown, setShowScrollDown] = useState(false);
  const [mobileAttachMenuOpen, setMobileAttachMenuOpen] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const skipNextFetchRef = useRef(false);
  const userScrolledUpRef = useRef(false);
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

  const { data: conversations = [] } = useQuery({
    queryKey: ["conversations"],
    queryFn: () => apiRequest<Conversation[]>("/api/conversations"),
  });

  const activeConversationTitle =
    (conversationId ? conversations.find((c) => c.id === conversationId)?.title : null) ||
    "Pikachu";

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
    if (userScrolledUpRef.current) return;
    bottomRef.current?.scrollIntoView({ behavior: isStreaming ? "auto" : "smooth" });
  }, [messages, streamingContent, isStreaming]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => {
      for (const el of [mobileInputRef.current, desktopInputRef.current]) {
        if (!el || el.offsetParent === null) continue;
        if (!input) {
          el.style.height = "";
          continue;
        }
        el.style.height = "auto";
        const nextH = Math.min(el.scrollHeight, 220);
        if (nextH > 0) el.style.height = `${nextH}px`;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [input, messages.length]);

  useEffect(() => {
    if (!selectionMenu && !inputMenu && !mobileAttachMenuOpen) return;
    const closeMenu = () => {
      setSelectionMenu(null);
      setInputMenu(null);
      setMobileAttachMenuOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setSelectionMenu(null);
        setInputMenu(null);
        setMobileAttachMenuOpen(false);
      }
    };
    window.addEventListener("click", closeMenu);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("click", closeMenu);
      window.removeEventListener("keydown", handleKey);
    };
  }, [selectionMenu, inputMenu, mobileAttachMenuOpen]);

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

  const handleCameraCapture = async () => {
    if (!Capacitor.isNativePlatform()) {
      cameraInputRef.current?.click();
      return;
    }
    try {
      const photo = await Camera.getPhoto({
        quality: 90,
        allowEditing: false,
        resultType: CameraResultType.Base64,
        source: CameraSource.Camera,
      });
      if (!photo.base64String) return;
      const fmt = (photo.format || "jpeg").toLowerCase();
      const mime = fmt === "jpg" ? "image/jpeg" : `image/${fmt}`;
      const binary = atob(photo.base64String);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      const file = new File(
        [bytes],
        `camera-photo-${Date.now()}.${fmt === "jpeg" ? "jpg" : fmt}`,
        { type: mime }
      );
      await uploadFilesToDocuments([file]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || "");
      if (/cancel/i.test(msg)) return;
      setErrorMsg(msg || "Could not capture photo from camera.");
    }
  };

  const handleRemoveDocument = async (docId: number) => {
    setSelectedDocIds((prev) => prev.filter((id) => id !== docId));
    await apiRequest(`/api/documents/${docId}`, { method: "DELETE" });
    queryClient.invalidateQueries({ queryKey: ["documents"] });
  };

  const sendMessage = async (opts?: {
    regenerate?: boolean;
    overridePrompt?: string;
    editMessageId?: number;
  }) => {
    if (isStreaming) return;
    const rawBase = (opts?.overridePrompt ?? input).trim();
    const hasPendingAttachments = inlineAttachments.length > 0 || selectedDocIds.length > 0;
    if (!rawBase && !hasPendingAttachments && !opts?.regenerate) return;
    const baseText =
      rawBase || (hasPendingAttachments ? "Please analyze and explain the attached image or document." : "");
    userScrolledUpRef.current = false;
    const text =
      !opts?.regenerate && !opts?.editMessageId && quotedContext
        ? `Regarding:\n> ${quotedContext.replace(/\n/g, "\n> ")}\n\n${baseText}`
        : baseText;

    setErrorMsg("");
    setIsStreaming(true);
    setStreamingContent("");
    setEditingMsgId(null);
    if (!opts?.regenerate) {
      setQuotedContext("");
      setSelectionMenu(null);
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
      setMessages((prev) => {
        if (opts?.editMessageId) {
          const idx = prev.findIndex((m) => m.id === opts.editMessageId);
          const base = idx >= 0 ? prev.slice(0, idx) : prev;
          return [...base, optimisticUser];
        }
        return [...prev, optimisticUser];
      });
      if (!opts?.overridePrompt) setInput("");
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
          edit_message_id: opts?.editMessageId,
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
      setSelectedDocIds([]);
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

  const openArtifact = useCallback((title: string, lang: string, code: string) => {
    setArtifact({ title, lang, code });
  }, []);

  const renderedMessages = useMemo(
    () =>
      messages.map((m, idx) =>
        m.role === "user" ? (
          <div key={m.id} className="group flex justify-end w-full">
            {editingMsgId === m.id ? (
              <div className="w-full max-w-[85%] rounded-xl border border-accent bg-surface p-3 space-y-2">
                <textarea
                  rows={3}
                  value={editDraft}
                  onChange={(e) => setEditDraft(e.target.value)}
                  className="w-full bg-transparent text-sm text-ink focus:outline-none resize-y"
                  autoFocus
                />
                <div className="flex justify-end gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setEditingMsgId(null)}
                  >
                    Cancel
                  </Button>
                  <Button
                    size="sm"
                    onClick={() =>
                      sendMessage({
                        overridePrompt: editDraft,
                        editMessageId: m.id,
                      })
                    }
                  >
                    Save & Resend
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex items-start gap-1.5 max-w-[82%]">
                {!isStreaming && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingMsgId(m.id);
                      setEditDraft(m.content);
                    }}
                    title="Edit and resend message"
                    className="opacity-0 group-hover:opacity-100 p-1.5 rounded-lg text-muted hover:text-ink hover:bg-subtle transition-opacity mt-1"
                  >
                    <PenLine className="w-3.5 h-3.5" />
                  </button>
                )}
                <div className="rounded-xl bg-subtle px-4 py-2.5 text-[16.5px] text-ink leading-relaxed break-words overflow-hidden select-text">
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
            )}
          </div>
        ) : (
          <div key={m.id} className="group w-full min-w-0 max-w-full space-y-1.5 select-text">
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
        )
      ),
    [messages, editingMsgId, editDraft, isStreaming, copiedId, openArtifact]
  );

  const firstName = (user?.full_name || user?.username || "Engineer").split(" ")[0];
  const isEmptyState = messages.length === 0 && !isStreaming;

  const openInputContextMenu = (e: React.MouseEvent<HTMLTextAreaElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    const selectedText = el.value.slice(start, end);
    setSelectionMenu(null);
    setInputMenu({
      x: Math.min(e.clientX, window.innerWidth - 170),
      y: Math.min(e.clientY, window.innerHeight - 175),
      target: el,
      selectedText,
    });
  };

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
    <div className="bg-surface border border-border rounded-[26px] px-3 py-2 shadow-composer transition-shadow focus-within:border-accent/50">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".pdf,.png,.jpg,.jpeg,.docx,.pptx,.xlsx,.txt,.md,.json,.py,.ts,.tsx,.js,.csv"
        className="hidden"
        onChange={handleFileAttach}
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={handleFileAttach}
      />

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
      <div className="md:hidden relative flex items-end gap-2">
        {mobileAttachMenuOpen && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute bottom-12 left-0 z-30 w-48 rounded-2xl border border-border bg-surface shadow-lg p-1.5 space-y-0.5"
          >
            <button
              type="button"
              onClick={() => {
                setMobileAttachMenuOpen(false);
                void handleCameraCapture();
              }}
              className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm text-ink hover:bg-subtle transition-colors text-left"
            >
              <CameraIcon className="w-4 h-4 text-muted" />
              <span>Camera</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileAttachMenuOpen(false);
                fileInputRef.current?.click();
              }}
              className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-sm text-ink hover:bg-subtle transition-colors text-left"
            >
              <ImageIcon className="w-4 h-4 text-muted" />
              <span>Photos &amp; Files</span>
            </button>
          </div>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setMobileAttachMenuOpen((v) => !v);
          }}
          title="Add photo, camera, or file"
          aria-label="Add photo, camera, or file"
          aria-expanded={mobileAttachMenuOpen}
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
          onContextMenu={openInputContextMenu}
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
            disabled={!input.trim() && inlineAttachments.length === 0 && selectedDocIds.length === 0}
            onClick={() => sendMessage()}
            title="Send message"
            className="w-9 h-9 rounded-full bg-ink text-canvas flex items-center justify-center disabled:opacity-30 transition-opacity shrink-0"
          >
            <ArrowUp className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Desktop Claude-style compact single-row composer (same size as Image 1) */}
      <div className="hidden md:flex items-end gap-2">
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          title="Attach PDF, image, or paste screenshot (Ctrl+V)"
          className="w-8 h-8 rounded-full flex items-center justify-center text-muted hover:text-ink hover:bg-subtle transition-colors shrink-0 mb-0.5"
        >
          <Plus className="w-4 h-4" />
        </button>

        <textarea
          ref={desktopInputRef}
          rows={1}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onPaste={handlePaste}
          onContextMenu={openInputContextMenu}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              if (!isStreaming) sendMessage();
            }
          }}
          placeholder="Write a message..."
          className="flex-1 resize-none bg-transparent text-[15px] text-ink placeholder:text-muted/75 focus:outline-none py-1.5 max-h-[200px] overflow-y-auto leading-snug"
        />

        <div className="flex items-center gap-1.5 shrink-0 mb-0.5">
          {isStreaming ? (
            <button
              type="button"
              onClick={handleStop}
              title="Stop generating"
              className="w-8 h-8 rounded-full bg-ink text-canvas flex items-center justify-center hover:opacity-85 transition-opacity"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              disabled={!input.trim() && inlineAttachments.length === 0 && selectedDocIds.length === 0}
              onClick={() => sendMessage()}
              title="Send message"
              className="w-8 h-8 rounded-full bg-ink text-canvas flex items-center justify-center disabled:opacity-30 transition-opacity"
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
          <div className="hidden lg:flex px-5 py-2.5 items-center justify-between bg-canvas/95 backdrop-blur-sm shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[13.5px] font-medium text-ink truncate">
                {activeConversationTitle}
              </span>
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
            <div
              ref={messagesAreaRef}
              onContextMenu={(e) => {
                const sel = window.getSelection();
                const txt = sel?.toString().trim() || "";
                if (
                  txt &&
                  messagesAreaRef.current &&
                  sel?.anchorNode &&
                  messagesAreaRef.current.contains(sel.anchorNode)
                ) {
                  e.preventDefault();
                  setSelectionMenu({
                    text: txt.slice(0, 1500),
                    x: Math.min(e.clientX, window.innerWidth - 190),
                    y: Math.min(e.clientY, window.innerHeight - 100),
                  });
                } else {
                  setSelectionMenu(null);
                }
              }}
              onScroll={(e) => {
                const el = e.currentTarget;
                const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
                userScrolledUpRef.current = distFromBottom > 60;
                setShowScrollDown(distFromBottom > 180);
                if (selectionMenu) setSelectionMenu(null);
              }}
              className="flex-1 overflow-y-auto overflow-x-hidden px-3.5 md:px-6 py-4 md:py-6 relative select-text"
            >
              <div className="w-full max-w-[740px] mx-auto space-y-6 select-text">
                {renderedMessages}

                {isStreaming && (
                  <div className="w-full min-w-0 space-y-2">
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

            <div className="px-4 md:px-6 pb-3 pt-2 bg-canvas shrink-0 relative">
              {showScrollDown && (
                <button
                  type="button"
                  onClick={() => {
                    userScrolledUpRef.current = false;
                    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
                  }}
                  title="Scroll to bottom"
                  className="absolute -top-11 left-1/2 -translate-x-1/2 w-8 h-8 rounded-full border border-border bg-surface text-ink shadow-md flex items-center justify-center hover:bg-subtle transition-colors"
                >
                  <ArrowDown className="w-4 h-4" />
                </button>
              )}
              <div className="max-w-[740px] mx-auto">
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
              {(artifact.lang === "html" || artifact.lang === "svg") && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    setArtifactViewMode((v) => (v === "preview" ? "code" : "preview"))
                  }
                >
                  {artifactViewMode === "preview" ? (
                    <>
                      <Code2 className="w-3.5 h-3.5" /> Code
                    </>
                  ) : (
                    <>
                      <Eye className="w-3.5 h-3.5" /> Preview
                    </>
                  )}
                </Button>
              )}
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
            ) : (artifact.lang === "html" || artifact.lang === "svg") &&
              artifactViewMode === "preview" ? (
              <iframe
                title={artifact.title}
                sandbox="allow-scripts"
                srcDoc={
                  artifact.lang === "svg"
                    ? `<!doctype html><html><body style="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#fff;">${artifact.code}</body></html>`
                    : artifact.code
                }
                className="w-full h-full min-h-[420px] rounded-lg border border-border bg-white"
              />
            ) : (
              <pre className="text-xs font-mono text-ink leading-relaxed whitespace-pre-wrap">
                {artifact.code}
              </pre>
            )}
          </div>
        </aside>
      )}
      {selectionMenu && (
        <div
          style={{ left: selectionMenu.x, top: selectionMenu.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-44 rounded-xl border border-border bg-surface shadow-lg py-1 text-xs text-ink"
        >
          <button
            type="button"
            onClick={async () => {
              await navigator.clipboard.writeText(selectionMenu.text);
              setSelectionMenu(null);
            }}
            className="w-full px-3 py-2 text-left hover:bg-subtle flex items-center gap-2"
          >
            <Copy className="w-3.5 h-3.5 text-muted" />
            <span>Copy</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setQuotedContext(selectionMenu.text);
              setSelectionMenu(null);
              window.getSelection()?.removeAllRanges();
              mobileInputRef.current?.focus();
              desktopInputRef.current?.focus();
            }}
            className="w-full px-3 py-2 text-left hover:bg-subtle flex items-center gap-2 font-medium text-accent"
          >
            <MessageSquare className="w-3.5 h-3.5" />
            <span>Ask about this</span>
          </button>
        </div>
      )}
      {inputMenu && (
        <div
          style={{ left: inputMenu.x, top: inputMenu.y }}
          onClick={(e) => e.stopPropagation()}
          className="fixed z-50 w-40 rounded-xl border border-border bg-surface shadow-lg py-1 text-xs text-ink"
        >
          <button
            type="button"
            disabled={!inputMenu.selectedText}
            onClick={async () => {
              const el = inputMenu.target;
              const start = el.selectionStart ?? 0;
              const end = el.selectionEnd ?? 0;
              if (inputMenu.selectedText) {
                await navigator.clipboard.writeText(inputMenu.selectedText);
                const nextVal = el.value.slice(0, start) + el.value.slice(end);
                setInput(nextVal);
              }
              setInputMenu(null);
              el.focus();
            }}
            className="w-full px-3 py-2 text-left hover:bg-subtle disabled:opacity-40"
          >
            Cut
          </button>
          <button
            type="button"
            disabled={!inputMenu.selectedText && !input}
            onClick={async () => {
              const txtToCopy = inputMenu.selectedText || input;
              if (txtToCopy) {
                await navigator.clipboard.writeText(txtToCopy);
              }
              setInputMenu(null);
              inputMenu.target.focus();
            }}
            className="w-full px-3 py-2 text-left hover:bg-subtle disabled:opacity-40"
          >
            Copy
          </button>
          <button
            type="button"
            onClick={async () => {
              const el = inputMenu.target;
              const start = el.selectionStart ?? el.value.length;
              const end = el.selectionEnd ?? el.value.length;
              setInputMenu(null);
              try {
                if (navigator.clipboard.read) {
                  const items = await navigator.clipboard.read();
                  const imgFiles: File[] = [];
                  for (const item of items) {
                    const imgType = item.types.find((t) => t.startsWith("image/"));
                    if (imgType) {
                      const blob = await item.getType(imgType);
                      const ext = imgType.split("/")[1] || "png";
                      imgFiles.push(
                        new File([blob], `pasted-image-${Date.now()}.${ext}`, {
                          type: imgType,
                        })
                      );
                    }
                  }
                  if (imgFiles.length > 0) {
                    void uploadFilesToDocuments(imgFiles);
                    el.focus();
                    return;
                  }
                }
              } catch {
                // fallback to readText below
              }
              try {
                const clipText = await navigator.clipboard.readText();
                if (clipText) {
                  const nextVal = el.value.slice(0, start) + clipText + el.value.slice(end);
                  setInput(nextVal);
                }
              } catch {
                // ignore clipboard permission errors
              }
              el.focus();
            }}
            className="w-full px-3 py-2 text-left hover:bg-subtle font-medium text-accent"
          >
            Paste
          </button>
          <button
            type="button"
            disabled={!input}
            onClick={() => {
              const el = inputMenu.target;
              setInputMenu(null);
              el.focus();
              el.select();
            }}
            className="w-full px-3 py-2 text-left hover:bg-subtle disabled:opacity-40"
          >
            Select All
          </button>
        </div>
      )}
      {errorMsg && !isStreaming && (
        <div
          onClick={() => setErrorMsg("")}
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl border border-border bg-surface p-5 shadow-xl space-y-4"
          >
            <div className="space-y-1.5">
              <h3 className="text-sm font-semibold text-ink">Failed to generate response</h3>
              <p className="text-xs text-red-600 dark:text-red-400 break-words">
                {errorMsg}
              </p>
            </div>
            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setErrorMsg("")}>
                Dismiss
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  setErrorMsg("");
                  void sendMessage({ regenerate: true });
                }}
              >
                <RefreshCw className="w-3.5 h-3.5" /> Retry
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
