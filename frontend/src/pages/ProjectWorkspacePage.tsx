import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/services/api";
import { useAppStore } from "@/stores/authStore";
import type {
  DocumentItem,
  Project,
  ProjectArtifact,
  TaskItem,
  TechnicalDecision,
} from "@/types";
import { ChatPage } from "@/pages/ChatPage";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import { Badge, Button, Card, Input, Textarea } from "@/components/ui";

type TabId =
  | "overview"
  | "chat"
  | "architecture"
  | "tasks"
  | "documents"
  | "database"
  | "apis"
  | "files"
  | "git";

const TABS: Array<{ id: TabId; label: string }> = [
  { id: "overview", label: "Overview" },
  { id: "chat", label: "AI Chat" },
  { id: "architecture", label: "Architecture" },
  { id: "tasks", label: "Tasks" },
  { id: "documents", label: "Documents" },
  { id: "database", label: "Database" },
  { id: "apis", label: "APIs" },
  { id: "files", label: "Files" },
  { id: "git", label: "Git History" },
];

export function ProjectWorkspacePage() {
  const { id } = useParams();
  const projectId = Number(id);
  const queryClient = useQueryClient();
  const setActiveProjectId = useAppStore((s) => s.setActiveProjectId);

  const [tab, setTab] = useState<TabId>("overview");
  const [selectedFile, setSelectedFile] = useState<string>("");
  const [fileContent, setFileContent] = useState<string>("");
  const [decisionTitle, setDecisionTitle] = useState("");
  const [decisionText, setDecisionText] = useState("");
  const [newTaskTitle, setNewTaskTitle] = useState("");

  useEffect(() => {
    if (projectId) setActiveProjectId(projectId);
  }, [projectId, setActiveProjectId]);

  const { data: project } = useQuery({
    queryKey: ["project", projectId],
    queryFn: () => apiRequest<Project>(`/api/projects/${projectId}`),
    enabled: Boolean(projectId),
  });

  const { data: artifacts = [] } = useQuery({
    queryKey: ["artifacts", projectId],
    queryFn: () => apiRequest<ProjectArtifact[]>(`/api/projects/${projectId}/artifacts`),
    enabled: Boolean(projectId),
  });

  const { data: decisions = [] } = useQuery({
    queryKey: ["decisions", projectId],
    queryFn: () => apiRequest<TechnicalDecision[]>(`/api/projects/${projectId}/decisions`),
    enabled: Boolean(projectId),
  });

  const { data: tasks = [] } = useQuery({
    queryKey: ["tasks", projectId],
    queryFn: () => apiRequest<TaskItem[]>(`/api/tasks?project_id=${projectId}`),
    enabled: Boolean(projectId),
  });

  const { data: docs = [] } = useQuery({
    queryKey: ["documents", projectId],
    queryFn: () => apiRequest<DocumentItem[]>(`/api/files?project_id=${projectId}`),
    enabled: Boolean(projectId),
  });

  const { data: workspaceTree, refetch: refetchFiles } = useQuery({
    queryKey: ["workspace-tree", projectId],
    queryFn: () =>
      apiRequest<{
        root_directory: string;
        total_files: number;
        entries: Array<{ path: string; name: string; type: string; size?: number }>;
      }>("/api/workspace/inspect", {
        method: "POST",
        body: JSON.stringify({ project_id: projectId, relative_path: ".", max_depth: 3 }),
      }),
    enabled: Boolean(projectId) && tab === "files",
  });

  const { data: gitLog } = useQuery({
    queryKey: ["git-log", projectId],
    queryFn: () =>
      apiRequest<{
        commits: Array<{ short_hash: string; author: string; date: string; message: string }>;
      }>(`/api/git/log?project_id=${projectId}`),
    enabled: Boolean(projectId) && tab === "git",
    retry: false,
  });

  const generateArtifactMutation = useMutation({
    mutationFn: (agentName: string) =>
      apiRequest("/api/agents/run", {
        method: "POST",
        body: JSON.stringify({
          agent_name: agentName,
          project_id: projectId,
          prompt: `Generate a complete ${agentName} specification for project "${project?.name}". Problem statement: ${project?.problem_statement || project?.description}`,
          save_as_artifact: true,
        }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["artifacts", projectId] });
    },
  });

  const addDecisionMutation = useMutation({
    mutationFn: () =>
      apiRequest(`/api/projects/${projectId}/decisions`, {
        method: "POST",
        body: JSON.stringify({ title: decisionTitle, decision: decisionText }),
      }),
    onSuccess: () => {
      setDecisionTitle("");
      setDecisionText("");
      queryClient.invalidateQueries({ queryKey: ["decisions", projectId] });
    },
  });

  const addTaskMutation = useMutation({
    mutationFn: () =>
      apiRequest("/api/tasks", {
        method: "POST",
        body: JSON.stringify({ project_id: projectId, title: newTaskTitle }),
      }),
    onSuccess: () => {
      setNewTaskTitle("");
      queryClient.invalidateQueries({ queryKey: ["tasks", projectId] });
    },
  });

  const openFile = async (relPath: string) => {
    setSelectedFile(relPath);
    const res = await apiRequest<{ content: string }>("/api/workspace/read", {
      method: "POST",
      body: JSON.stringify({ project_id: projectId, relative_path: relPath }),
    });
    setFileContent(res.content);
  };

  if (!project) {
    return <div className="text-sm text-muted">Loading project workspace...</div>;
  }

  const renderArtifactTab = (artifactType: string, agentName: string, title: string) => {
    const matching = artifacts.filter((a) => a.artifact_type === artifactType);
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-ink">{title}</h2>
          <Button
            size="sm"
            disabled={generateArtifactMutation.isPending}
            onClick={() => generateArtifactMutation.mutate(agentName)}
          >
            {generateArtifactMutation.isPending ? "Generating..." : `Generate with ${agentName}`}
          </Button>
        </div>
        {matching.length === 0 ? (
          <Card className="p-6 text-sm text-muted">
            No {title.toLowerCase()} artifact saved yet. Click Generate to build one with NVIDIA Nemotron.
          </Card>
        ) : (
          matching.map((art) => (
            <Card key={art.id} className="p-5 space-y-2">
              <div className="flex items-center justify-between border-b border-border pb-2">
                <span className="text-sm font-semibold text-ink">{art.title}</span>
                <Badge tone="green">v{art.version}</Badge>
              </div>
              <MarkdownRenderer content={art.content} />
            </Card>
          ))
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="font-serif text-2xl md:text-3xl font-normal text-ink tracking-tight">{project.name}</h1>
            <Badge tone="green">{project.status}</Badge>
          </div>
          <p className="text-xs text-muted font-mono mt-0.5">
            {project.root_directory}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {project.tech_stack.map((t) => (
            <Badge key={t}>{t}</Badge>
          ))}
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 border-b border-border overflow-x-auto">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3 py-2 text-xs font-medium border-b-2 whitespace-nowrap transition-colors ${
              tab === t.id
                ? "border-accent text-accent"
                : "border-transparent text-muted hover:text-ink"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "overview" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card className="p-4 space-y-3">
            <h2 className="text-sm font-semibold text-ink">Problem Statement & Scope</h2>
            <p className="text-sm text-ink/80 whitespace-pre-wrap">
              {project.problem_statement || project.description || "No problem statement added yet."}
            </p>
          </Card>

          <Card className="p-4 space-y-3">
            <h2 className="text-sm font-semibold text-ink">Technical Decisions (ADR)</h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (decisionTitle && decisionText) addDecisionMutation.mutate();
              }}
              className="space-y-2"
            >
              <Input
                placeholder="Decision title"
                value={decisionTitle}
                onChange={(e) => setDecisionTitle(e.target.value)}
              />
              <Textarea
                rows={2}
                placeholder="Chosen approach and rationale..."
                value={decisionText}
                onChange={(e) => setDecisionText(e.target.value)}
              />
              <Button size="sm" type="submit">Record Decision</Button>
            </form>
            <div className="space-y-2 pt-2">
              {decisions.map((d) => (
                <div key={d.id} className="p-2.5 rounded border border-border text-xs">
                  <div className="font-semibold text-ink">{d.title}</div>
                  <div className="text-muted mt-0.5">{d.decision}</div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {tab === "chat" && <ChatPage forcedProjectId={projectId} />}
      {tab === "architecture" && renderArtifactTab("architecture", "architect", "System Architecture")}
      {tab === "database" && renderArtifactTab("database", "database", "Database Design")}
      {tab === "apis" && renderArtifactTab("api_spec", "backend", "API Specifications")}

      {tab === "tasks" && (
        <Card className="p-4 space-y-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (newTaskTitle.trim()) addTaskMutation.mutate();
            }}
            className="flex gap-2"
          >
            <Input
              placeholder="Add project task..."
              value={newTaskTitle}
              onChange={(e) => setNewTaskTitle(e.target.value)}
            />
            <Button type="submit">Add</Button>
          </form>
          <div className="divide-y divide-border">
            {tasks.map((t) => (
              <div key={t.id} className="py-2.5 flex items-center justify-between text-xs">
                <div>
                  <div className="font-medium text-ink">{t.title}</div>
                  <div className="text-muted">{t.milestone}</div>
                </div>
                <Badge tone={t.status === "done" ? "green" : "amber"}>{t.status}</Badge>
              </div>
            ))}
          </div>
        </Card>
      )}

      {tab === "documents" && (
        <Card className="p-4 space-y-2">
          {docs.length === 0 ? (
            <p className="text-sm text-muted">No documents uploaded to this project yet.</p>
          ) : (
            docs.map((d) => (
              <div key={d.id} className="p-3 rounded border border-border text-xs">
                <div className="font-semibold text-ink">{d.original_filename}</div>
                <div className="text-muted mt-1">{d.summary}</div>
              </div>
            ))
          )}
        </Card>
      )}

      {tab === "files" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <Card className="p-3 space-y-2 max-h-[540px] overflow-y-auto">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-ink">Workspace Files</span>
              <Button size="sm" variant="ghost" onClick={() => refetchFiles()}>
                Refresh
              </Button>
            </div>
            <div className="space-y-1">
              {workspaceTree?.entries.map((e) => (
                <button
                  key={e.path}
                  type="button"
                  disabled={e.type === "dir"}
                  onClick={() => openFile(e.path)}
                  className={`w-full text-left px-2 py-1 rounded text-xs font-mono truncate ${
                    selectedFile === e.path
                      ? "bg-accent-soft text-accent"
                      : "hover:bg-subtle text-ink/80"
                  }`}
                >
                  {e.type === "dir" ? `📁 ${e.path}` : e.path}
                </button>
              ))}
            </div>
          </Card>
          <Card className="lg:col-span-2 p-4">
            <div className="text-xs font-mono text-muted pb-2 border-b border-border mb-2">
              {selectedFile || "Select a file to inspect"}
            </div>
            <pre className="text-xs font-mono overflow-auto max-h-[480px] whitespace-pre-wrap">
              {fileContent}
            </pre>
          </Card>
        </div>
      )}

      {tab === "git" && (
        <Card className="p-4 space-y-2">
          <h2 className="text-sm font-semibold text-ink">Recent Commits</h2>
          {!gitLog?.commits?.length ? (
            <p className="text-xs text-muted">
              No Git commit history found (or workspace is not a Git repository).
            </p>
          ) : (
            <div className="divide-y divide-border">
              {gitLog.commits.map((c) => (
                <div key={c.short_hash} className="py-2 text-xs flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <span className="font-mono text-accent mr-2">{c.short_hash}</span>
                    <span className="text-ink font-medium">{c.message}</span>
                  </div>
                  <span className="text-muted shrink-0">{c.author}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
