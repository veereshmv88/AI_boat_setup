import React, { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { apiRequest } from "@/services/api";
import { useAppStore } from "@/stores/authStore";
import type { ApprovalItem, Project, TaskItem } from "@/types";
import { ApprovalCard } from "@/components/ApprovalCard";
import { Badge, Button, Card, Input, Select, Textarea } from "@/components/ui";

export function TasksPage() {
  const queryClient = useQueryClient();
  const { activeProjectId, setActiveProjectId } = useAppStore();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState("medium");
  const [milestone, setMilestone] = useState("MVP");

  const { data: projects = [] } = useQuery({
    queryKey: ["projects"],
    queryFn: () => apiRequest<Project[]>("/api/projects"),
  });

  const targetProjectId = activeProjectId ?? projects[0]?.id ?? null;

  const { data: tasks = [] } = useQuery({
    queryKey: ["tasks", targetProjectId],
    queryFn: () =>
      apiRequest<TaskItem[]>(
        targetProjectId ? `/api/tasks?project_id=${targetProjectId}` : "/api/tasks"
      ),
  });

  const { data: approvals = [] } = useQuery({
    queryKey: ["approvals", targetProjectId],
    queryFn: () =>
      apiRequest<ApprovalItem[]>(
        targetProjectId
          ? `/api/approvals?project_id=${targetProjectId}`
          : "/api/approvals"
      ),
  });

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetProjectId || !title.trim()) return;
    await apiRequest("/api/tasks", {
      method: "POST",
      body: JSON.stringify({
        project_id: targetProjectId,
        title,
        description,
        priority,
        milestone,
      }),
    });
    setTitle("");
    setDescription("");
    queryClient.invalidateQueries({ queryKey: ["tasks"] });
  };

  const handleStatusChange = async (taskId: number, status: string) => {
    await apiRequest(`/api/tasks/${taskId}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    });
    queryClient.invalidateQueries({ queryKey: ["tasks"] });
  };

  const pendingApprovals = approvals.filter((a) => a.status === "pending");
  const pastApprovals = approvals.filter((a) => a.status !== "pending");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-serif text-2xl md:text-3xl font-normal text-ink tracking-tight">Tasks & Approvals</h1>
          <p className="text-sm text-muted">
            Manage project milestones and approve or reject autonomous workspace operations.
          </p>
        </div>
        <Select
          value={targetProjectId ?? ""}
          onChange={(e) =>
            setActiveProjectId(e.target.value ? Number(e.target.value) : null)
          }
        >
          <option value="">All Projects</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
      </div>

      {/* Pending Approvals */}
      <div className="space-y-3">
        <h2 className="text-sm font-semibold text-ink">
          Pending Approval Queue ({pendingApprovals.length})
        </h2>
        {pendingApprovals.length === 0 ? (
          <Card className="p-4 text-xs text-muted">
            No pending approvals. Medium and high-risk actions proposed by agents appear here before running.
          </Card>
        ) : (
          <div className="space-y-3">
            {pendingApprovals.map((ap) => (
              <ApprovalCard key={ap.id} approval={ap} />
            ))}
          </div>
        )}
      </div>

      {/* Create Task + Task Board */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="p-4 space-y-3 h-fit">
          <h2 className="text-sm font-semibold text-ink">New Engineering Task</h2>
          <form onSubmit={handleCreateTask} className="space-y-2.5">
            <Input
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Implement JWT middleware"
            />
            <Textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Acceptance criteria..."
            />
            <div className="grid grid-cols-2 gap-2">
              <Select
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
              >
                <option value="low">Low Priority</option>
                <option value="medium">Medium Priority</option>
                <option value="high">High Priority</option>
                <option value="critical">Critical</option>
              </Select>
              <Input
                value={milestone}
                onChange={(e) => setMilestone(e.target.value)}
                placeholder="Milestone"
              />
            </div>
            <Button
              type="submit"
              size="sm"
              className="w-full"
              disabled={!targetProjectId}
            >
              <Plus className="w-3.5 h-3.5" /> Add Task
            </Button>
          </form>
        </Card>

        <Card className="p-4 lg:col-span-2 space-y-3">
          <h2 className="text-sm font-semibold text-ink">
            Project Tasks ({tasks.length})
          </h2>
          {tasks.length === 0 ? (
            <p className="text-xs text-muted">No tasks added yet.</p>
          ) : (
            <div className="divide-y divide-border">
              {tasks.map((t) => (
                <div
                  key={t.id}
                  className="py-3 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="text-sm font-medium text-ink">{t.title}</div>
                    {t.description && (
                      <div className="text-xs text-muted">{t.description}</div>
                    )}
                    <div className="flex items-center gap-1.5 pt-1">
                      <Badge>{t.milestone}</Badge>
                      <Badge
                        tone={
                          t.priority === "high" || t.priority === "critical"
                            ? "red"
                            : "neutral"
                        }
                      >
                        {t.priority}
                      </Badge>
                    </div>
                  </div>
                  <Select
                    className="text-xs"
                    value={t.status}
                    onChange={(e) => handleStatusChange(t.id, e.target.value)}
                  >
                    <option value="todo">To Do</option>
                    <option value="in_progress">In Progress</option>
                    <option value="review">Review</option>
                    <option value="done">Done</option>
                    <option value="blocked">Blocked</option>
                  </Select>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Audit History */}
      {pastApprovals.length > 0 && (
        <div className="space-y-3">
          <h2 className="text-sm font-semibold text-ink">Approval Audit History</h2>
          <div className="space-y-2">
            {pastApprovals.slice(0, 10).map((ap) => (
              <ApprovalCard key={ap.id} approval={ap} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
