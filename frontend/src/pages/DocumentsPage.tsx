import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FileText,
  Image as ImageIcon,
  RefreshCw,
  Search,
  Sparkles,
  Table2,
  Trash2,
  Upload,
} from "lucide-react";
import { apiRequest } from "@/services/api";
import { useAppStore } from "@/stores/authStore";
import type {
  DocumentImageItem,
  DocumentItem,
  DocumentPageItem,
  DocumentSearchHit,
  Project,
} from "@/types";
import { Badge, Button, Card, Input, Select } from "@/components/ui";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";

export function DocumentsPage() {
  const queryClient = useQueryClient();
  const { activeProjectId, setActiveProjectId } = useAppStore();
  const [selectedDocId, setSelectedDocId] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchHits, setSearchHits] = useState<DocumentSearchHit[]>([]);
  const [err, setErr] = useState("");
  const [analysisText, setAnalysisText] = useState("");

  const { data: projects = [] } = useQuery({
    queryKey: ["projects"],
    queryFn: () => apiRequest<Project[]>("/api/projects"),
  });

  const targetProjectId = activeProjectId ?? projects[0]?.id ?? null;

  const { data: documents = [] } = useQuery({
    queryKey: ["documents", targetProjectId],
    queryFn: () =>
      apiRequest<DocumentItem[]>(
        targetProjectId
          ? `/api/documents?project_id=${targetProjectId}`
          : "/api/documents"
      ),
    refetchInterval: (q) => {
      const list = (q.state.data as DocumentItem[] | undefined) || [];
      return list.some(
        (d) =>
          d.processing_status &&
          !["completed", "failed"].includes(d.processing_status)
      )
        ? 1500
        : false;
    },
  });

  const activeDoc =
    documents.find((d) => d.id === selectedDocId) ?? documents[0] ?? null;

  const { data: pages = [] } = useQuery({
    queryKey: ["document-pages", activeDoc?.id],
    enabled: Boolean(activeDoc?.id),
    queryFn: () =>
      apiRequest<DocumentPageItem[]>(`/api/documents/${activeDoc!.id}/pages`),
  });

  const { data: images = [] } = useQuery({
    queryKey: ["document-images", activeDoc?.id],
    enabled: Boolean(activeDoc?.id),
    queryFn: () =>
      apiRequest<DocumentImageItem[]>(`/api/documents/${activeDoc!.id}/images`),
  });

  const handleUpload = async (fileList: FileList | null) => {
    if (!fileList?.length) return;
    setErr("");
    setUploading(true);
    try {
      const fd = new FormData();
      if (targetProjectId) fd.append("project_id", String(targetProjectId));
      fd.append("background", "true");
      Array.from(fileList).forEach((f) => fd.append("files", f));
      const uploaded = await apiRequest<DocumentItem[]>("/api/documents/upload", {
        method: "POST",
        body: fd,
      });
      if (uploaded[0]) setSelectedDocId(uploaded[0].id);
      queryClient.invalidateQueries({ queryKey: ["documents"] });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Upload failed.");
    } finally {
      setUploading(false);
    }
  };

  const reprocessMutation = useMutation({
    mutationFn: (docId: number) =>
      apiRequest<DocumentItem>(`/api/documents/${docId}/reprocess`, {
        method: "POST",
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["documents"] });
      queryClient.invalidateQueries({ queryKey: ["document-pages"] });
      queryClient.invalidateQueries({ queryKey: ["document-images"] });
    },
  });

  const analyzeMutation = useMutation({
    mutationFn: (docId: number) =>
      apiRequest<{ analysis: string }>(`/api/files/${docId}/analyze`, {
        method: "POST",
      }),
    onSuccess: (data) => setAnalysisText(data.analysis),
    onError: (e) => setErr(e instanceof Error ? e.message : "Analysis failed."),
  });

  const deleteMutation = useMutation({
    mutationFn: (docId: number) =>
      apiRequest(`/api/documents/${docId}`, { method: "DELETE" }),
    onSuccess: () => {
      setSelectedDocId(null);
      queryClient.invalidateQueries({ queryKey: ["documents"] });
    },
  });

  const handleSearch = async () => {
    if (!targetProjectId || !searchQuery.trim()) return;
    const hits = await apiRequest<DocumentSearchHit[]>("/api/documents/search", {
      method: "POST",
      body: JSON.stringify({
        project_id: targetProjectId,
        query: searchQuery.trim(),
        limit: 8,
      }),
    });
    setSearchHits(hits);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-serif text-2xl md:text-3xl font-normal text-ink tracking-tight">
            Document Intelligence
          </h1>
          <p className="text-sm text-muted">
            Multimodal extraction for PDFs, scanned PDFs, images, tables, OCR, and NVIDIA vision analysis.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={targetProjectId ?? ""}
            onChange={(e) =>
              setActiveProjectId(e.target.value ? Number(e.target.value) : null)
            }
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>

          <label className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-accent text-white text-sm font-medium cursor-pointer hover:bg-accent-hover">
            <Upload className="w-4 h-4" />
            {uploading ? "Uploading..." : "Upload Files"}
            <input
              type="file"
              multiple
              className="hidden"
              disabled={uploading}
              accept=".pdf,.png,.jpg,.jpeg,.docx,.pptx,.xlsx,.txt,.md,.json,.py,.ts,.tsx,.js,.csv"
              onChange={(e) => {
                handleUpload(e.target.files);
                e.target.value = "";
              }}
            />
          </label>
        </div>
      </div>

      {err && (
        <Card className="p-3 bg-red-500/10 border-red-500/30 text-xs text-red-700 dark:text-red-300">
          {err}
        </Card>
      )}

      {/* Full-text FTS5 Search */}
      <Card className="p-4 space-y-3">
        <div className="flex gap-2">
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleSearch()}
            placeholder="Search across project PDFs, tables, OCR text, and image descriptions..."
          />
          <Button variant="secondary" onClick={handleSearch}>
            <Search className="w-4 h-4" /> Search
          </Button>
        </div>
        {searchHits.length > 0 && (
          <div className="space-y-2 pt-2 border-t border-border">
            {searchHits.map((hit) => (
              <div
                key={hit.chunk_id}
                className="p-2.5 rounded-lg bg-subtle/50 border border-border text-xs space-y-1"
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium text-ink">
                    {hit.filename}
                    {hit.page_number ? ` · Page ${hit.page_number}` : ""}
                  </span>
                  <Badge>{hit.chunk_type}</Badge>
                </div>
                <p className="text-muted line-clamp-3">{hit.content}</p>
              </div>
            ))}
          </div>
        )}
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Document List */}
        <Card className="p-4 space-y-3">
          <h2 className="font-serif text-lg font-medium text-ink">
            Documents ({documents.length})
          </h2>
          {documents.length === 0 ? (
            <p className="text-xs text-muted py-6 text-center">
              Upload PDFs, screenshots, diagrams, or docs to extract pages, tables, and OCR.
            </p>
          ) : (
            <div className="space-y-2">
              {documents.map((d) => (
                <div
                  key={d.id}
                  onClick={() => {
                    setSelectedDocId(d.id);
                    setAnalysisText("");
                  }}
                  className={`p-3 rounded-xl border cursor-pointer transition-colors ${
                    activeDoc?.id === d.id
                      ? "border-accent bg-accent-soft/40"
                      : "border-border hover:bg-subtle/60"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="w-4 h-4 text-accent shrink-0" />
                      <span className="text-xs font-medium text-ink truncate">
                        {d.original_filename}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        deleteMutation.mutate(d.id);
                      }}
                      className="text-muted hover:text-red-600"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 mt-2">
                    <Badge
                      tone={
                        d.processing_status === "failed"
                          ? "red"
                          : d.processing_status === "completed"
                            ? "green"
                            : "amber"
                      }
                    >
                      {d.processing_status || "completed"}
                    </Badge>
                    <Badge>{d.page_count ?? 1}p</Badge>
                    <Badge>{d.chunk_count} chunks</Badge>
                    {d.ocr_confidence != null && (
                      <Badge>OCR {d.ocr_confidence}%</Badge>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        {/* Document Inspector (Pages, Tables, Images, Vision) */}
        <Card className="p-5 lg:col-span-2 space-y-4">
          {!activeDoc ? (
            <p className="text-xs text-muted py-12 text-center">
              Select a document on the left to inspect extracted pages, tables, OCR text, and image descriptions.
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-border">
                <div>
                  <h2 className="font-serif text-lg font-medium text-ink">
                    {activeDoc.original_filename}
                  </h2>
                  <p className="text-xs text-muted">
                    {activeDoc.content_type} · {(activeDoc.file_size / 1024).toFixed(1)} KB ·{" "}
                    {activeDoc.page_count ?? 1} page(s) · {activeDoc.table_count ?? 0} table(s) ·{" "}
                    {activeDoc.image_count ?? 0} image(s)
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={reprocessMutation.isPending}
                    onClick={() => reprocessMutation.mutate(activeDoc.id)}
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Reprocess
                  </Button>
                  <Button
                    size="sm"
                    disabled={analyzeMutation.isPending}
                    onClick={() => analyzeMutation.mutate(activeDoc.id)}
                  >
                    <Sparkles className="w-3.5 h-3.5" /> AI Summary
                  </Button>
                </div>
              </div>

              {analysisText && (
                <div className="p-4 rounded-xl bg-subtle/40 border border-border">
                  <MarkdownRenderer content={analysisText} />
                </div>
              )}

              {images.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-ink flex items-center gap-1.5">
                    <ImageIcon className="w-3.5 h-3.5 text-accent" /> Images & Visual Analysis ({images.length})
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {images.map((im) => (
                      <div
                        key={im.id}
                        className="p-3 rounded-xl border border-border bg-subtle/30 space-y-2 text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-ink">
                            {im.page_number ? `Page ${im.page_number}` : "Image"} ({im.width}×{im.height})
                          </span>
                          <div className="flex gap-1">
                            {im.ocr_confidence != null && (
                              <Badge>OCR {im.ocr_confidence}%</Badge>
                            )}
                            {im.is_blurry && <Badge tone="amber">Blurry</Badge>}
                          </div>
                        </div>
                        {im.vision_description && (
                          <p className="text-ink/85 leading-relaxed">
                            {im.vision_description}
                          </p>
                        )}
                        {im.ocr_text && (
                          <pre className="p-2 rounded bg-surface border border-border font-mono text-[11px] whitespace-pre-wrap max-h-28 overflow-y-auto">
                            {im.ocr_text}
                          </pre>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-2">
                <div className="text-xs font-semibold text-ink">
                  Extracted Pages ({pages.length})
                </div>
                <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                  {pages.map((p) => (
                    <div
                      key={p.id}
                      className="p-3 rounded-xl border border-border bg-subtle/25 space-y-2 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-ink">
                          Page {p.page_number}
                        </span>
                        <div className="flex gap-1">
                          {p.is_scanned && <Badge tone="amber">Scanned / OCR</Badge>}
                          {p.tables.length > 0 && (
                            <Badge tone="green">
                              <Table2 className="w-3 h-3 mr-1" /> {p.tables.length} table(s)
                            </Badge>
                          )}
                        </div>
                      </div>
                      {(p.extracted_text || p.ocr_text) && (
                        <p className="text-ink/85 whitespace-pre-wrap leading-relaxed">
                          {p.extracted_text || p.ocr_text}
                        </p>
                      )}
                      {p.vision_description && (
                        <div className="p-2 rounded bg-surface border border-border text-muted">
                          <strong className="text-ink">Visual summary:</strong>{" "}
                          {p.vision_description}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
