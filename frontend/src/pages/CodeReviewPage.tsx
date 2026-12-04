import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { apiRequest } from "@/services/api";
import { useAppStore } from "@/stores/authStore";
import type { AgentRun, Project } from "@/types";
import { Button, Card, Select, Textarea } from "@/components/ui";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";

export function CodeReviewPage() {
  const { activeProjectId, setActiveProjectId } = useAppStore();
  const [selectedFiles, setSelectedFiles] = useState<string[]>([]);
  const [agent, setAgent] = useState<"reviewer" | "security">("reviewer");
  const [focusPrompt, setFocusPrompt] = useState(
    "Review the selected files for bugs, architectural issues, security risks, and concrete improvements."
  );
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState("");
  const [err, setErr] = useState("");

  const { data: projects = [] } = useQuery({
    queryKey: ["projects"],
    queryFn: () => apiRequest<Project[]>("/api/projects"),
  });

  const targetProjectId = activeProjectId ?? projects[0]?.id ?? null;

  const { data: tree } = useQuery({
    queryKey: ["workspace-inspect", targetProjectId],
    enabled: Boolean(targetProjectId),
    queryFn: () =>
      apiRequest<{
        entries: Array<{ path: string; type: string }>;
      }>("/api/workspace/inspect", {
        method: "POST",
        body: JSON.stringify({
          project_id: targetProjectId,
          relative_path: ".",
          max_depth: 4,
        }),
      }),
  });

  const files = (tree?.entries ?? []).filter((e) => e.type === "file");

  const toggleFile = (path: string) => {
    setSelectedFiles((prev) =>
      prev.includes(path) ? prev.filter((p) => p !== path) : [...prev, path]
    );
  };

  const runReview = async () => {
    if (!targetProjectId) return;
    setRunning(true);
    setErr("");
    try {
      const res = await apiRequest<{ run: AgentRun }>("/api/agents/run", {
        method: "POST",
        body: JSON.stringify({
          agent_name: agent,
          project_id: targetProjectId,
          prompt: focusPrompt,
          selected_files: selectedFiles,
          save_as_artifact: true,
        }),
      });
      setResult(res.run.output_content);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Review failed.");
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-serif text-2xl md:text-3xl font-normal text-ink tracking-tight">Code & Security Review</h1>
          <p className="text-sm text-muted">
            Select authorized workspace source files and audit them with Agent 7 (Code Reviewer) or Agent 8 (Security Engineer).
          </p>
        </div>
        <Select
          value={targetProjectId ?? ""}
          onChange={(e) => {
            setSelectedFiles([]);
            setActiveProjectId(e.target.value ? Number(e.target.value) : null);
          }}
        >
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <Card className="p-4 space-y-3 max-h-[540px] overflow-y-auto">
          <div className="text-xs font-semibold text-ink">
            Select Files ({selectedFiles.length} selected)
          </div>
          {files.length === 0 ? (
            <p className="text-xs text-muted">
              No source files found in this project's workspace yet.
            </p>
          ) : (
            <div className="space-y-1">
              {files.map((f) => (
                <label
                  key={f.path}
                  className="flex items-center gap-2 text-xs font-mono px-2 py-1 rounded hover:bg-subtle cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={selectedFiles.includes(f.path)}
                    onChange={() => toggleFile(f.path)}
                  />
                  <span className="truncate">{f.path}</span>
                </label>
              ))}
            </div>
          )}
        </Card>

        <Card className="p-4 lg:col-span-2 space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant={agent === "reviewer" ? "primary" : "secondary"}
              onClick={() => setAgent("reviewer")}
            >
              <ShieldCheck className="w-3.5 h-3.5" /> Code Reviewer
            </Button>
            <Button
              size="sm"
              variant={agent === "security" ? "primary" : "secondary"}
              onClick={() => setAgent("security")}
            >
              <ShieldAlert className="w-3.5 h-3.5" /> Security Engineer
            </Button>
          </div>

          <Textarea
            rows={3}
            value={focusPrompt}
            onChange={(e) => setFocusPrompt(e.target.value)}
          />

          <Button onClick={runReview} disabled={running || !targetProjectId}>
            {running ? "Analyzing..." : "Run Review"}
          </Button>

          {err && (
            <div className="p-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300">
              {err}
            </div>
          )}

          {result && (
            <div className="pt-3 border-t border-border">
              <MarkdownRenderer content={result} />
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
