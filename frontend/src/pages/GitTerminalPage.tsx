import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { GitBranch, GitCommit, Play, ShieldAlert, Terminal } from "lucide-react";
import { apiRequest } from "@/services/api";
import { useAppStore } from "@/stores/authStore";
import type { Project } from "@/types";
import { Badge, Button, Card, Input, Select } from "@/components/ui";

export function GitTerminalPage() {
  const queryClient = useQueryClient();
  const { activeProjectId, setActiveProjectId } = useAppStore();

  const [command, setCommand] = useState("git status");
  const [explanation, setExplanation] = useState("Inspect repository status");
  const [preview, setPreview] = useState<{
    command: string;
    working_directory: string;
    risk_level: string;
    requires_approval: boolean;
    is_blocked: boolean;
    block_reason: string;
    explanation: string;
  } | null>(null);
  const [execOutput, setExecOutput] = useState<{
    status: string;
    exit_code: number;
    stdout: string;
    stderr: string;
  } | null>(null);
  const [branchName, setBranchName] = useState("");
  const [commitMsg, setCommitMsg] = useState("");
  const [infoMsg, setInfoMsg] = useState("");
  const [errMsg, setErrMsg] = useState("");

  const { data: projects = [] } = useQuery({
    queryKey: ["projects"],
    queryFn: () => apiRequest<Project[]>("/api/projects"),
  });

  const targetProjectId = activeProjectId ?? projects[0]?.id ?? null;

  const { data: gitStatus, error: gitErr } = useQuery({
    queryKey: ["git-status", targetProjectId],
    enabled: Boolean(targetProjectId),
    retry: false,
    queryFn: () =>
      apiRequest<{
        branch: string;
        branches: string[];
        clean: boolean;
        changes: Array<{ status: string; path: string }>;
      }>(`/api/git/status?project_id=${targetProjectId}`),
  });

  const { data: gitDiff } = useQuery({
    queryKey: ["git-diff", targetProjectId],
    enabled: Boolean(targetProjectId && gitStatus),
    retry: false,
    queryFn: () =>
      apiRequest<{ diff: string }>(`/api/git/diff?project_id=${targetProjectId}`),
  });

  const handlePreview = async () => {
    if (!targetProjectId) return;
    setErrMsg("");
    setInfoMsg("");
    setExecOutput(null);
    try {
      const res = await apiRequest<typeof preview>("/api/terminal/preview", {
        method: "POST",
        body: JSON.stringify({
          project_id: targetProjectId,
          command,
          explanation,
        }),
      });
      setPreview(res);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : "Preview failed.");
    }
  };

  const handleExecuteOrApprove = async () => {
    if (!targetProjectId || !preview) return;
    setErrMsg("");
    setInfoMsg("");
    try {
      if (preview.requires_approval) {
        const req = await apiRequest<{ approval_id: number; risk_level: string }>(
          "/api/terminal/request-approval",
          {
            method: "POST",
            body: JSON.stringify({
              project_id: targetProjectId,
              command: preview.command,
              explanation: preview.explanation,
            }),
          }
        );
        setInfoMsg(
          `Approval request #${req.approval_id} (${req.risk_level} risk) created. Approve it on the Tasks & Approvals page to execute.`
        );
        queryClient.invalidateQueries({ queryKey: ["approvals"] });
      } else {
        const res = await apiRequest<NonNullable<typeof execOutput>>(
          "/api/terminal/execute",
          {
            method: "POST",
            body: JSON.stringify({
              project_id: targetProjectId,
              command: preview.command,
            }),
          }
        );
        setExecOutput(res);
        queryClient.invalidateQueries({ queryKey: ["audit"] });
      }
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : "Execution failed.");
    }
  };

  const handleBranch = async () => {
    if (!targetProjectId || !branchName.trim()) return;
    setErrMsg("");
    const res = await apiRequest<{ approval_id: number }>("/api/git/branch", {
      method: "POST",
      body: JSON.stringify({
        project_id: targetProjectId,
        branch_name: branchName.trim(),
        checkout: true,
      }),
    });
    setBranchName("");
    setInfoMsg(`Branch creation approval #${res.approval_id} queued in Tasks & Approvals.`);
    queryClient.invalidateQueries({ queryKey: ["approvals"] });
  };

  const handleCommit = async () => {
    if (!targetProjectId || !commitMsg.trim()) return;
    setErrMsg("");
    const res = await apiRequest<{ approval_id: number }>("/api/git/commit", {
      method: "POST",
      body: JSON.stringify({
        project_id: targetProjectId,
        message: commitMsg.trim(),
        stage_all: true,
      }),
    });
    setCommitMsg("");
    setInfoMsg(`Git commit approval #${res.approval_id} queued in Tasks & Approvals.`);
    queryClient.invalidateQueries({ queryKey: ["approvals"] });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-serif text-2xl md:text-3xl font-normal text-ink tracking-tight">Git Activity & Secure Terminal</h1>
          <p className="text-sm text-muted">
            Inspect repository diffs, queue approval-gated branches/commits, and preview PowerShell commands safely.
          </p>
        </div>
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
      </div>

      {infoMsg && (
        <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300">
          {infoMsg}
        </div>
      )}
      {errMsg && (
        <div className="p-3 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300">
          {errMsg}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Secure Terminal */}
        <Card className="p-4 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink">
            <Terminal className="w-4 h-4 text-accent" /> Controlled PowerShell Runner
          </div>
          <div className="space-y-2">
            <Input
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="e.g. pytest -q"
              className="font-mono text-xs"
            />
            <Input
              value={explanation}
              onChange={(e) => setExplanation(e.target.value)}
              placeholder="Explain what this command does..."
            />
            <Button size="sm" variant="secondary" onClick={handlePreview}>
              Preview & Classify Risk
            </Button>
          </div>

          {preview && (
            <div className="p-3 rounded border border-border bg-subtle/50 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-mono font-semibold text-ink">
                  {preview.command}
                </span>
                <Badge
                  tone={
                    preview.is_blocked || preview.risk_level === "high"
                      ? "red"
                      : preview.risk_level === "medium"
                        ? "amber"
                        : "green"
                  }
                >
                  {preview.is_blocked ? "BLOCKED" : `Risk: ${preview.risk_level}`}
                </Badge>
              </div>
              <div className="text-muted">CWD: {preview.working_directory}</div>
              <div>{preview.explanation}</div>
              {preview.is_blocked ? (
                <div className="flex items-center gap-1.5 text-red-700 font-medium">
                  <ShieldAlert className="w-4 h-4" /> {preview.block_reason}
                </div>
              ) : (
                <Button size="sm" onClick={handleExecuteOrApprove}>
                  <Play className="w-3.5 h-3.5" />
                  {preview.requires_approval
                    ? "Request Approval"
                    : "Run Low-Risk Command"}
                </Button>
              )}
            </div>
          )}

          {execOutput && (
            <div className="space-y-1 text-xs">
              <div className="font-medium text-ink">
                Output (exit code {execOutput.exit_code}, {execOutput.status})
              </div>
              <pre className="p-3 rounded-lg bg-subtle/70 border border-border font-mono overflow-auto max-h-60 text-ink">
                {execOutput.stdout || execOutput.stderr || "(no output)"}
              </pre>
            </div>
          )}
        </Card>

        {/* Git Operations */}
        <Card className="p-4 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink">
            <GitBranch className="w-4 h-4 text-accent" /> Git Inspection & Approval Actions
          </div>

          {gitErr || !gitStatus ? (
            <p className="text-xs text-muted">
              {(gitErr as Error)?.message || "Selected project directory is not a Git repository."}
            </p>
          ) : (
            <div className="space-y-4 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span>Current branch:</span>
                <Badge tone="green">{gitStatus.branch}</Badge>
                <span className="text-muted">
                  ({gitStatus.changes.length} pending change(s))
                </span>
              </div>

              {gitStatus.changes.length > 0 && (
                <div className="p-2.5 rounded border border-border bg-subtle/40 space-y-1 max-h-36 overflow-y-auto font-mono">
                  {gitStatus.changes.map((c, i) => (
                    <div key={i}>
                      <span className="text-accent mr-2">{c.status}</span>
                      {c.path}
                    </div>
                  ))}
                </div>
              )}

              <div className="flex gap-2">
                <Input
                  value={branchName}
                  onChange={(e) => setBranchName(e.target.value)}
                  placeholder="feature/new-branch"
                />
                <Button size="sm" variant="secondary" onClick={handleBranch}>
                  Create Branch
                </Button>
              </div>

              <div className="flex gap-2">
                <Input
                  value={commitMsg}
                  onChange={(e) => setCommitMsg(e.target.value)}
                  placeholder="Commit message (never auto-pushed)"
                />
                <Button size="sm" onClick={handleCommit}>
                  <GitCommit className="w-3.5 h-3.5" /> Request Commit
                </Button>
              </div>

              {gitDiff?.diff && (
                <div>
                  <div className="font-medium text-ink mb-1">Working Tree Diff</div>
                  <pre className="p-2.5 rounded bg-subtle border border-border font-mono overflow-auto max-h-48">
                    {gitDiff.diff}
                  </pre>
                </div>
              )}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
