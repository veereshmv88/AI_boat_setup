import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import {
  Activity,
  AlertCircle,
  Bot,
  CheckSquare,
  FolderKanban,
  MessageSquarePlus,
  Plus,
  Server,
} from "lucide-react";
import { apiRequest } from "@/services/api";
import { useAppStore } from "@/stores/authStore";
import type {
  ApprovalItem,
  Conversation,
  Project,
  SettingsData,
  TaskItem,
  UsageSummary,
} from "@/types";
import { Badge, Button, Card } from "@/components/ui";
import { TomMark } from "@/components/TomMark";

export function DashboardPage() {
  const { user, setActiveProjectId } = useAppStore();
  const navigate = useNavigate();

  const { data: projects = [] } = useQuery({
    queryKey: ["projects"],
    queryFn: () => apiRequest<Project[]>("/api/projects"),
  });

  const { data: conversations = [] } = useQuery({
    queryKey: ["conversations"],
    queryFn: () => apiRequest<Conversation[]>("/api/conversations"),
  });

  const { data: tasks = [] } = useQuery({
    queryKey: ["tasks"],
    queryFn: () => apiRequest<TaskItem[]>("/api/tasks"),
  });

  const { data: approvals = [] } = useQuery({
    queryKey: ["approvals"],
    queryFn: () => apiRequest<ApprovalItem[]>("/api/approvals"),
  });

  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: () => apiRequest<SettingsData>("/api/settings"),
  });

  const { data: usage } = useQuery({
    queryKey: ["usage-summary"],
    queryFn: () => apiRequest<UsageSummary>("/api/usage/summary"),
  });

  const { data: audit } = useQuery({
    queryKey: ["audit"],
    queryFn: () =>
      apiRequest<{
        tool_executions: Array<{
          id: number;
          tool_name: string;
          command_or_args: string;
          status: string;
          created_at: string;
        }>;
      }>("/api/audit"),
  });

  const pendingApprovals = approvals.filter((a) => a.status === "pending");
  const activeTasks = tasks.filter((t) => t.status !== "done");

  return (
    <div className="space-y-7">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <TomMark className="w-8 h-8 shrink-0" />
          <div>
            <h1 className="font-serif text-2xl md:text-3xl font-normal text-ink tracking-tight">
              Good to see you, {user?.full_name || user?.username}
            </h1>
            <p className="text-sm text-muted mt-0.5">
              TOM Engineering Workspace · Isolated project memory & approval-gated local tools
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" onClick={() => navigate("/projects")}>
            <Plus className="w-4 h-4" /> New Project
          </Button>
          <Button onClick={() => navigate("/chat")}>
            <MessageSquarePlus className="w-4 h-4" /> Chat with TOM
          </Button>
        </div>
      </div>

      {/* Status Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>AI Provider</span>
            <Server className="w-4 h-4 text-accent" />
          </div>
          <div className="mt-2 flex items-center gap-2">
            <span className="text-sm font-semibold text-ink">NVIDIA Nemotron</span>
            <Badge tone={settings?.has_nvidia_api_key ? "green" : "amber"}>
              {settings?.has_nvidia_api_key ? "Ready" : "Key Needed"}
            </Badge>
          </div>
          <div className="text-xs text-muted mt-1 truncate font-mono">
            {settings?.nvidia_model || "nvidia/nemotron-3.5-super-vl-120b-a12b"}
          </div>
        </Card>

        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>Projects</span>
            <FolderKanban className="w-4 h-4 text-muted" />
          </div>
          <div className="mt-2 font-serif text-3xl text-ink">{projects.length}</div>
          <div className="text-xs text-muted mt-1">
            {conversations.length} persistent TOM chats
          </div>
        </Card>

        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>Tasks & Approvals</span>
            <CheckSquare className="w-4 h-4 text-muted" />
          </div>
          <div className="mt-2 font-serif text-3xl text-ink">
            {activeTasks.length}
          </div>
          <div className="text-xs text-muted mt-1">
            {pendingApprovals.length} pending approvals
          </div>
        </Card>

        <Card className="p-4">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>Tokens Used (30d)</span>
            <Activity className="w-4 h-4 text-muted" />
          </div>
          <div className="mt-2 font-serif text-3xl text-ink">
            {(usage?.total_tokens ?? 0).toLocaleString()}
          </div>
          <div className="text-xs text-muted mt-1">
            In: {(usage?.prompt_tokens ?? 0).toLocaleString()} · Out:{" "}
            {(usage?.completion_tokens ?? 0).toLocaleString()} ·{" "}
            {usage?.total_requests ?? 0} reqs
          </div>
          {usage?.budget && (
            <div className="mt-2 pt-2 border-t border-border/70 space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-muted">Local budget</span>
                <Link to="/usage" className="text-accent hover:underline">
                  {usage.budget.usage_percentage}% · Analytics →
                </Link>
              </div>
              <div className="h-1.5 rounded-full bg-subtle overflow-hidden">
                <div
                  className="h-full bg-accent rounded-full"
                  style={{ width: `${Math.min(100, usage.budget.usage_percentage)}%` }}
                />
              </div>
            </div>
          )}
        </Card>
      </div>

      {pendingApprovals.length > 0 && (
        <Card className="p-4 border-l-4 border-l-accent flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <AlertCircle className="w-5 h-5 text-accent shrink-0" />
            <div>
              <div className="text-sm font-medium text-ink">
                {pendingApprovals.length} autonomous action(s) awaiting approval
              </div>
              <div className="text-xs text-muted">
                Review affected files and command previews before execution.
              </div>
            </div>
          </div>
          <Button size="sm" onClick={() => navigate("/tasks")}>
            Review Queue
          </Button>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="p-5 lg:col-span-2 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="font-serif text-lg font-medium text-ink">Projects</h2>
            <Link to="/projects" className="text-xs text-accent hover:underline">
              View all
            </Link>
          </div>
          {projects.length === 0 ? (
            <div className="py-8 text-center text-sm text-muted border border-dashed border-border rounded-xl">
              No projects yet. Create a new project or import an existing local folder.
            </div>
          ) : (
            <div className="divide-y divide-border">
              {projects.slice(0, 5).map((p) => (
                <div
                  key={p.id}
                  className="py-3 flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <Link
                      to={`/projects/${p.id}`}
                      onClick={() => setActiveProjectId(p.id)}
                      className="text-sm font-medium text-ink hover:text-accent"
                    >
                      {p.name}
                    </Link>
                    <p className="text-xs text-muted truncate">
                      {p.description || p.problem_statement || p.root_directory}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <Badge tone="amber">{p.status}</Badge>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setActiveProjectId(p.id);
                        navigate(`/projects/${p.id}`);
                      }}
                    >
                      Open
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <div className="space-y-4">
          <Card className="p-5 space-y-3">
            <h2 className="font-serif text-lg font-medium text-ink">Quick Actions</h2>
            <div className="grid grid-cols-2 gap-2">
              <Button variant="secondary" size="sm" onClick={() => navigate("/agents")}>
                <Bot className="w-3.5 h-3.5 text-accent" /> Run Agent
              </Button>
              <Button variant="secondary" size="sm" onClick={() => navigate("/documents")}>
                Upload Docs
              </Button>
              <Button variant="secondary" size="sm" onClick={() => navigate("/review")}>
                Code Review
              </Button>
              <Button variant="secondary" size="sm" onClick={() => navigate("/git")}>
                Git & Terminal
              </Button>
            </div>
          </Card>

          <Card className="p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-serif text-lg font-medium text-ink">Recent TOM Chats</h2>
              <Link to="/chat" className="text-xs text-accent hover:underline">
                Open TOM
              </Link>
            </div>
            {conversations.length === 0 ? (
              <p className="text-xs text-muted">No conversations recorded yet.</p>
            ) : (
              <div className="space-y-2">
                {conversations.slice(0, 5).map((c) => (
                  <Link
                    key={c.id}
                    to={`/chat?conversation=${c.id}`}
                    className="block p-2.5 rounded-lg border border-border hover:bg-subtle/70 transition-colors"
                  >
                    <div className="text-xs font-medium text-ink truncate">
                      {c.title}
                    </div>
                    <div className="text-[11px] text-muted flex items-center justify-between mt-0.5">
                      <span>{c.mode}</span>
                      <span>{c.message_count} msgs</span>
                    </div>
                  </Link>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>

      <Card className="p-5 space-y-3">
        <h2 className="font-serif text-lg font-medium text-ink">Recent Workspace Activity</h2>
        {!audit?.tool_executions?.length ? (
          <p className="text-xs text-muted">No tool executions logged yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted border-b border-border">
                  <th className="pb-2 font-medium">Tool</th>
                  <th className="pb-2 font-medium">Target / Command</th>
                  <th className="pb-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {audit.tool_executions.slice(0, 6).map((ex) => (
                  <tr key={ex.id}>
                    <td className="py-2 font-mono text-ink">{ex.tool_name}</td>
                    <td className="py-2 text-muted truncate max-w-md font-mono">
                      {ex.command_or_args}
                    </td>
                    <td className="py-2">
                      <Badge tone={ex.status === "completed" ? "green" : "amber"}>
                        {ex.status}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
