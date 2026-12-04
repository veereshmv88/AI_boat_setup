import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderOpen, Plus, Trash2 } from "lucide-react";
import { apiRequest } from "@/services/api";
import { useAppStore } from "@/stores/authStore";
import type { Project } from "@/types";
import { Badge, Button, Card, Input, Textarea } from "@/components/ui";

export function ProjectsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { setActiveProjectId } = useAppStore();

  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [problemStatement, setProblemStatement] = useState("");
  const [techStackText, setTechStackText] = useState("React, FastAPI, SQLite");
  const [rootDirectory, setRootDirectory] = useState("");
  const [error, setError] = useState("");

  const { data: projects = [], isLoading } = useQuery({
    queryKey: ["projects"],
    queryFn: () => apiRequest<Project[]>("/api/projects"),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      apiRequest<Project>("/api/projects", {
        method: "POST",
        body: JSON.stringify({
          name,
          description,
          problem_statement: problemStatement,
          tech_stack: techStackText
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          root_directory: rootDirectory.trim() || null,
          allow_write: true,
          allow_execute: true,
        }),
      }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ["projects"] });
      setActiveProjectId(created.id);
      setShowForm(false);
      setName("");
      setDescription("");
      setProblemStatement("");
      setRootDirectory("");
      navigate(`/projects/${created.id}`);
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : "Failed to create project");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) =>
      apiRequest(`/api/projects/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["projects"] });
    },
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-serif text-2xl md:text-3xl font-normal text-ink tracking-tight">Projects</h1>
          <p className="text-sm text-muted">
            Create isolated hackathon workspaces or import an existing local folder without overwriting files.
          </p>
        </div>
        <Button onClick={() => setShowForm((v) => !v)}>
          <Plus className="w-4 h-4" />
          {showForm ? "Cancel" : "New / Import Project"}
        </Button>
      </div>

      {showForm && (
        <Card className="p-5 space-y-4">
          <h2 className="text-sm font-semibold text-ink">
            Create or Import Local Project
          </h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setError("");
              createMutation.mutate();
            }}
            className="grid grid-cols-1 md:grid-cols-2 gap-4"
          >
            <div>
              <label className="block text-xs font-medium text-ink/80 mb-1">
                Project Name *
              </label>
              <Input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. AgriConnect Farmer Marketplace"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-ink/80 mb-1">
                Tech Stack (comma-separated)
              </label>
              <Input
                value={techStackText}
                onChange={(e) => setTechStackText(e.target.value)}
                placeholder="React, TypeScript, FastAPI, SQLite"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-ink/80 mb-1">
                Existing Local Folder Path (optional — leave blank to auto-create)
              </label>
              <Input
                value={rootDirectory}
                onChange={(e) => setRootDirectory(e.target.value)}
                placeholder="C:\Users\...\my-existing-repo"
              />
              <p className="text-[11px] text-muted mt-1">
                Authorizes this folder for read/write/terminal/git tools. Existing files are never overwritten on import.
              </p>
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-ink/80 mb-1">
                Short Description
              </label>
              <Input
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="One-line project overview"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-medium text-ink/80 mb-1">
                Hackathon Problem Statement
              </label>
              <Textarea
                rows={3}
                value={problemStatement}
                onChange={(e) => setProblemStatement(e.target.value)}
                placeholder="Describe the hackathon prompt, target users, and judging goals..."
              />
            </div>

            {error && (
              <div className="md:col-span-2 p-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300">
                {error}
              </div>
            )}

            <div className="md:col-span-2 flex justify-end gap-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setShowForm(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={createMutation.isPending}>
                {createMutation.isPending ? "Creating..." : "Create Project"}
              </Button>
            </div>
          </form>
        </Card>
      )}

      {isLoading ? (
        <div className="text-sm text-muted">Loading projects...</div>
      ) : projects.length === 0 ? (
        <Card className="p-8 text-center text-sm text-muted">
          No projects created yet. Click "New / Import Project" to get started.
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {projects.map((p) => (
            <Card key={p.id} className="p-4 flex flex-col justify-between gap-4">
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="text-sm font-semibold text-ink">{p.name}</h3>
                  <Badge tone="green">{p.status}</Badge>
                </div>
                <p className="text-xs text-muted line-clamp-2">
                  {p.description || p.problem_statement || "No description"}
                </p>
                {p.tech_stack.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {p.tech_stack.slice(0, 5).map((t) => (
                      <Badge key={t}>{t}</Badge>
                    ))}
                  </div>
                )}
                {p.root_directory && (
                  <div className="text-[11px] font-mono text-muted truncate">
                    {p.root_directory}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-border">
                <Button
                  size="sm"
                  onClick={() => {
                    setActiveProjectId(p.id);
                    navigate(`/projects/${p.id}`);
                  }}
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  Open Workspace
                </Button>
                <button
                  type="button"
                  onClick={() => {
                    if (window.confirm(`Delete project "${p.name}"?`)) {
                      deleteMutation.mutate(p.id);
                    }
                  }}
                  className="p-1.5 text-muted hover:text-red-600 rounded"
                  title="Delete project"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
