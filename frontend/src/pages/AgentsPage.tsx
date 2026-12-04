import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, Play } from "lucide-react";
import { apiRequest } from "@/services/api";
import { useAppStore } from "@/stores/authStore";
import type { AgentInfo, AgentRun, ApprovalItem } from "@/types";
import { ApprovalCard } from "@/components/ApprovalCard";
import { MarkdownRenderer } from "@/components/MarkdownRenderer";
import { Badge, Button, Card, Textarea } from "@/components/ui";

export function AgentsPage() {
  const queryClient = useQueryClient();
  const { activeProjectId } = useAppStore();
  const [selectedAgent, setSelectedAgent] = useState("architect");
  const [prompt, setPrompt] = useState("");
  const [saveAsArtifact, setSaveAsArtifact] = useState(true);
  const [latestOutput, setLatestOutput] = useState<string>("");
  const [queuedApprovals, setQueuedApprovals] = useState<ApprovalItem[]>([]);

  const { data: agents = [] } = useQuery({
    queryKey: ["agents"],
    queryFn: () => apiRequest<AgentInfo[]>("/api/agents"),
  });

  const { data: runs = [] } = useQuery({
    queryKey: ["agent-runs", activeProjectId],
    queryFn: () =>
      apiRequest<AgentRun[]>(
        activeProjectId ? `/api/agents/runs?project_id=${activeProjectId}` : "/api/agents/runs"
      ),
  });

  const runMutation = useMutation({
    mutationFn: () =>
      apiRequest<{
        run: AgentRun;
        artifact_id?: number | null;
        approvals_created?: ApprovalItem[];
      }>("/api/agents/run", {
        method: "POST",
        body: JSON.stringify({
          agent_name: selectedAgent,
          project_id: activeProjectId,
          prompt,
          save_as_artifact: saveAsArtifact,
        }),
      }),
    onSuccess: (res) => {
      setLatestOutput(res.run.output_content);
      if (res.approvals_created?.length) {
        setQueuedApprovals(
          res.approvals_created.map((a) => ({
            ...a,
            project_id: activeProjectId,
            conversation_id: null,
            action_type: "autonomous_plan",
            description: a.title,
            expected_result: "",
            status: "pending",
            created_at: new Date().toISOString(),
          }))
        );
      }
      queryClient.invalidateQueries({ queryKey: ["agent-runs"] });
      queryClient.invalidateQueries({ queryKey: ["approvals"] });
      queryClient.invalidateQueries({ queryKey: ["usage-summary"] });
    },
  });

  const currentAgent = agents.find((a) => a.id === selectedAgent);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-serif text-2xl md:text-3xl font-normal text-ink tracking-tight">Specialized AI Agents</h1>
        <p className="text-sm text-muted">
          Run dedicated engineering agents sharing the NVIDIA Nemotron gateway and isolated project context.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <Card className="p-3 space-y-1.5 h-fit">
          {agents.map((a) => (
            <button
              key={a.id}
              type="button"
              onClick={() => setSelectedAgent(a.id)}
              className={`w-full text-left p-2.5 rounded-md border transition-colors ${
                selectedAgent === a.id
                  ? "border-accent bg-accent-soft"
                  : "border-transparent hover:bg-subtle"
              }`}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-ink">{a.name}</span>
                {a.artifact_type && <Badge>{a.artifact_type}</Badge>}
              </div>
              <div className="text-[11px] text-muted mt-0.5">{a.description}</div>
            </button>
          ))}
        </Card>

        <div className="lg:col-span-2 space-y-4">
          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Bot className="w-4 h-4 text-accent" />
                <span className="text-sm font-semibold text-ink">
                  {currentAgent?.role || selectedAgent}
                </span>
              </div>
              {activeProjectId ? (
                <Badge tone="green">Project #{activeProjectId} Context</Badge>
              ) : (
                <Badge tone="amber">No Project Selected</Badge>
              )}
            </div>

            <Textarea
              rows={4}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder={`Describe the task for ${currentAgent?.name || "this agent"}...`}
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="inline-flex items-center gap-2 text-xs text-ink/80">
                <input
                  type="checkbox"
                  checked={saveAsArtifact}
                  onChange={(e) => setSaveAsArtifact(e.target.checked)}
                />
                Save output as versioned project artifact (when supported)
              </label>

              <Button
                disabled={!prompt.trim() || runMutation.isPending}
                onClick={() => runMutation.mutate()}
              >
                <Play className="w-3.5 h-3.5" />
                {runMutation.isPending ? "Running Agent..." : "Execute Agent"}
              </Button>
            </div>

            {runMutation.error && (
              <div className="p-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-700 dark:text-red-300">
                {runMutation.error instanceof Error
                  ? runMutation.error.message
                  : "Agent execution failed"}
              </div>
            )}
          </Card>

          {queuedApprovals.map((a) => (
            <ApprovalCard key={a.id} approval={a} />
          ))}

          {latestOutput && (
            <Card className="p-5">
              <MarkdownRenderer content={latestOutput} />
            </Card>
          )}

          <Card className="p-4 space-y-2">
            <h2 className="text-sm font-semibold text-ink">Recent Agent Runs</h2>
            {runs.length === 0 ? (
              <p className="text-xs text-muted">No agent runs recorded yet.</p>
            ) : (
              <div className="space-y-2">
                {runs.slice(0, 8).map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setLatestOutput(r.output_content)}
                    className="w-full text-left p-2.5 rounded border border-border hover:bg-subtle text-xs flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <span className="font-semibold text-ink mr-2">{r.agent_name}</span>
                      <span className="text-muted truncate">{r.input_prompt}</span>
                    </div>
                    <Badge tone={r.status === "completed" ? "green" : "red"}>
                      {r.status}
                    </Badge>
                  </button>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
