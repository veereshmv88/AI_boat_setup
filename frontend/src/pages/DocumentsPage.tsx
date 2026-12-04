import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, Sparkles, Trash2, Upload } from "lucide-react";
import { apiRequest } from "@/services/api";
import { useAppStore } from "@/stores/authStore";
import type { DocumentItem } from "@/types";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import { Badge, Button, Card } from "@/components/ui";

export function DocumentsPage() {
  const queryClient = useQueryClient();
  const { activeProjectId } = useAppStore();
  const [selectedDoc, setSelectedDoc] = useState<DocumentItem | null>(null);
  const [analysisText, setAnalysisText] = useState("");
  const [uploadError, setUploadError] = useState("");

  const { data: documents = [] } = useQuery({
    queryKey: ["documents", activeProjectId],
    queryFn: () =>
      apiRequest<DocumentItem[]>(
        activeProjectId
          ? `/api/files?project_id=${activeProjectId}`
          : "/api/files"
      ),
  });

  const uploadMutation = useMutation({
    mutationFn: async (file: File) => {
      if (!activeProjectId) {
        throw new Error("Select a project in the sidebar before uploading documents.");
      }
      const fd = new FormData();
      fd.append("project_id", String(activeProjectId));
      fd.append("file", file);
      return apiRequest<DocumentItem>("/api/files/upload", {
        method: "POST",
        body: fd,
      });
    },
    onSuccess: () => {
      setUploadError("");
      queryClient.invalidateQueries({ queryKey: ["documents"] });
    },
    onError: (err) => {
      setUploadError(err instanceof Error ? err.message : "Upload failed");
    },
  });

  const analyzeMutation = useMutation({
    mutationFn: (docId: number) =>
      apiRequest<{ analysis: string }>(`/api/files/${docId}/analyze`, {
        method: "POST",
      }),
    onSuccess: (res) => {
      setAnalysisText(res.analysis);
      queryClient.invalidateQueries({ queryKey: ["documents"] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (docId: number) =>
      apiRequest(`/api/files/${docId}`, { method: "DELETE" }),
    onSuccess: () => {
      setSelectedDoc(null);
      setAnalysisText("");
      queryClient.invalidateQueries({ queryKey: ["documents"] });
    },
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-serif text-2xl md:text-3xl font-normal text-ink tracking-tight">Document Intelligence</h1>
          <p className="text-sm text-muted">
            Upload PDF, DOCX, PPTX, XLSX, Markdown, source code, or diagram images for chunked retrieval and requirement extraction.
          </p>
        </div>

        <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-md bg-accent text-white text-sm font-medium cursor-pointer hover:bg-accent-hover">
          <Upload className="w-4 h-4" />
          Upload Document
          <input
            type="file"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) uploadMutation.mutate(f);
              e.target.value = "";
            }}
          />
        </label>
      </div>

      {!activeProjectId && (
        <Card className="p-4 border-l-4 border-l-amber-500 text-xs text-amber-800">
          Select an active project in the left sidebar to upload and bind documents to that project's isolated knowledge base.
        </Card>
      )}

      {uploadError && (
        <Card className="p-3 bg-red-500/10 border-red-500/30 text-xs text-red-700 dark:text-red-300">
          {uploadError}
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="p-3 space-y-2 h-fit">
          <h2 className="text-xs font-semibold text-ink px-1">
            Project Documents ({documents.length})
          </h2>
          {documents.length === 0 ? (
            <p className="text-xs text-muted p-2">No documents uploaded yet.</p>
          ) : (
            <div className="space-y-1.5">
              {documents.map((d) => (
                <div
                  key={d.id}
                  onClick={() => {
                    setSelectedDoc(d);
                    setAnalysisText(d.analysis?.markdown || "");
                  }}
                  className={`p-2.5 rounded-md border cursor-pointer flex items-start justify-between gap-2 ${
                    selectedDoc?.id === d.id
                      ? "border-accent bg-accent-soft"
                      : "border-border hover:bg-subtle"
                  }`}
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-ink truncate flex items-center gap-1.5">
                      <FileText className="w-3.5 h-3.5 text-accent shrink-0" />
                      {d.original_filename}
                    </div>
                    <div className="text-[11px] text-muted mt-0.5">
                      {(d.file_size / 1024).toFixed(1)} KB · {d.chunk_count} chunks
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(ev) => {
                      ev.stopPropagation();
                      deleteMutation.mutate(d.id);
                    }}
                    className="text-muted hover:text-red-600"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card className="lg:col-span-2 p-5 space-y-4">
          {!selectedDoc ? (
            <div className="py-16 text-center text-sm text-muted">
              Select an uploaded document to preview extracted content and run AI hackathon requirement analysis.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
                <div>
                  <h2 className="text-sm font-semibold text-ink">
                    {selectedDoc.original_filename}
                  </h2>
                  <div className="flex items-center gap-2 mt-1">
                    <Badge>{selectedDoc.content_type}</Badge>
                    <Badge tone="green">{selectedDoc.chunk_count} chunks</Badge>
                  </div>
                </div>
                <Button
                  size="sm"
                  disabled={analyzeMutation.isPending}
                  onClick={() => analyzeMutation.mutate(selectedDoc.id)}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {analyzeMutation.isPending
                    ? "Analyzing..."
                    : "Analyze Requirements & Roadmap"}
                </Button>
              </div>

              {selectedDoc.summary && (
                <div>
                  <div className="text-xs font-medium text-muted mb-1">
                    Extracted Excerpt
                  </div>
                  <pre className="p-3 rounded bg-subtle border border-border text-xs font-mono whitespace-pre-wrap max-h-40 overflow-y-auto">
                    {selectedDoc.summary}
                  </pre>
                </div>
              )}

              {analyzeMutation.error && (
                <div className="p-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300">
                  {analyzeMutation.error instanceof Error
                    ? analyzeMutation.error.message
                    : "Analysis failed"}
                </div>
              )}

              {analysisText && (
                <div className="pt-2 border-t border-border">
                  <MarkdownRenderer content={analysisText} />
                </div>
              )}
            </>
          )}
        </Card>
      </div>
    </div>
  );
}
