import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, KeyRound, PlugZap, Save, Shield } from "lucide-react";
import { apiRequest } from "@/services/api";
import { useAppStore } from "@/stores/authStore";
import type {
  Project,
  SettingsData,
  UsageSummary,
  WorkspacePermission,
} from "@/types";
import { Badge, Button, Card, Input, Select } from "@/components/ui";

export function SettingsPage() {
  const queryClient = useQueryClient();
  const { activeProjectId } = useAppStore();

  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: () => apiRequest<SettingsData>("/api/settings"),
  });

  const { data: usageSummary } = useQuery({
    queryKey: ["usage-summary"],
    queryFn: () => apiRequest<UsageSummary>("/api/usage/summary"),
  });

  const { data: usageRows = [] } = useQuery({
    queryKey: ["usage-rows"],
    queryFn: () =>
      apiRequest<
        Array<{
          id: number;
          provider: string;
          model: string;
          total_tokens: number;
          latency_ms: number;
          status: string;
          created_at: string;
        }>
      >("/api/usage"),
  });

  const { data: projects = [] } = useQuery({
    queryKey: ["projects"],
    queryFn: () => apiRequest<Project[]>("/api/projects"),
  });

  const permProjectId = activeProjectId ?? projects[0]?.id ?? null;

  const { data: permissions = [] } = useQuery({
    queryKey: ["permissions", permProjectId],
    enabled: Boolean(permProjectId),
    queryFn: () =>
      apiRequest<WorkspacePermission[]>(
        `/api/projects/${permProjectId}/permissions`
      ),
  });

  const [baseUrl, setBaseUrl] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [selectedModel, setSelectedModel] = useState("");
  const [ollamaEnabled, setOllamaEnabled] = useState(false);
  const [ollamaUrl, setOllamaUrl] = useState("");
  const [ollamaModel, setOllamaModel] = useState("");
  const [newDirPath, setNewDirPath] = useState("");
  const [saveMsg, setSaveMsg] = useState("");
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    sample_reply?: string;
  } | null>(null);
  const [testing, setTesting] = useState(false);

  useEffect(() => {
    if (settings) {
      setBaseUrl(settings.nvidia_base_url);
      setSelectedModel(settings.nvidia_model);
      setOllamaEnabled(settings.ollama_enabled);
      setOllamaUrl(settings.ollama_base_url);
      setOllamaModel(settings.ollama_model);
    }
  }, [settings]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveMsg("");
    await apiRequest("/api/settings/provider", {
      method: "PUT",
      body: JSON.stringify({
        nvidia_base_url: baseUrl,
        nvidia_api_key: apiKeyInput.trim() || undefined,
        nvidia_model: selectedModel,
        ollama_enabled: ollamaEnabled,
        ollama_base_url: ollamaUrl,
        ollama_model: ollamaModel,
      }),
    });
    setApiKeyInput("");
    setSaveMsg("Configuration saved securely to backend environment.");
    queryClient.invalidateQueries({ queryKey: ["settings"] });
  };

  const handleTest = async (provider: "nvidia" | "ollama") => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        message: string;
        sample_reply?: string;
      }>("/api/settings/test-provider", {
        method: "POST",
        body: JSON.stringify({
          provider,
          model: provider === "nvidia" ? selectedModel : ollamaModel,
        }),
      });
      setTestResult(res);
    } catch (e) {
      setTestResult({
        ok: false,
        message: e instanceof Error ? e.message : "Test failed.",
      });
    } finally {
      setTesting(false);
    }
  };

  const handleAddPermission = async () => {
    if (!permProjectId || !newDirPath.trim()) return;
    await apiRequest(`/api/projects/${permProjectId}/permissions`, {
      method: "POST",
      body: JSON.stringify({
        project_id: permProjectId,
        directory_path: newDirPath.trim(),
        allow_read: true,
        allow_write: true,
        allow_execute: true,
        allow_git: true,
      }),
    });
    setNewDirPath("");
    queryClient.invalidateQueries({ queryKey: ["permissions"] });
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-serif text-2xl md:text-3xl font-normal text-ink tracking-tight">Settings & Usage</h1>
        <p className="text-sm text-muted">
          Configure NVIDIA Nemotron credentials securely (stored only on the backend, never sent to browser JS), Ollama fallback, workspace permissions, and token metrics.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Provider Config */}
        <Card className="p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-ink flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-accent" /> NVIDIA Nemotron Provider
            </h2>
            <Badge tone={settings?.has_nvidia_api_key ? "green" : "amber"}>
              {settings?.has_nvidia_api_key
                ? `Configured (${settings.nvidia_api_key_masked})`
                : "Not configured"}
            </Badge>
          </div>

          <form onSubmit={handleSave} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-ink/80 mb-1">
                NVIDIA Base URL
              </label>
              <Input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-ink/80 mb-1">
                Update NVIDIA API Key (write-only; never returned to frontend)
              </label>
              <Input
                type="password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder="nvapi-..."
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-ink/80 mb-1">
                Primary Nemotron Model
              </label>
              <Select
                className="w-full font-mono text-xs"
                value={selectedModel}
                onChange={(e) => setSelectedModel(e.target.value)}
              >
                {(settings?.verified_models ?? []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id}
                  </option>
                ))}
              </Select>
            </div>

            <div className="pt-3 border-t border-border space-y-2.5">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-ink">
                <input
                  type="checkbox"
                  checked={ollamaEnabled}
                  onChange={(e) => setOllamaEnabled(e.target.checked)}
                />
                Enable Local Ollama Fallback
              </label>
              {ollamaEnabled && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  <Input
                    value={ollamaUrl}
                    onChange={(e) => setOllamaUrl(e.target.value)}
                    placeholder="http://localhost:11434/v1"
                  />
                  <Input
                    value={ollamaModel}
                    onChange={(e) => setOllamaModel(e.target.value)}
                    placeholder="llama3.2"
                  />
                </div>
              )}
            </div>

            {saveMsg && (
              <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" /> {saveMsg}
              </div>
            )}

            {testResult && (
              <div
                className={`p-2.5 rounded border text-xs ${
                  testResult.ok
                    ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                    : "bg-red-500/10 border-red-500/30 text-red-700 dark:text-red-300"
                }`}
              >
                <div>{testResult.message}</div>
                {testResult.sample_reply && (
                  <div className="font-mono mt-1">Reply: {testResult.sample_reply}</div>
                )}
              </div>
            )}

            <div className="flex flex-wrap gap-2 pt-1">
              <Button type="submit" size="sm">
                <Save className="w-3.5 h-3.5" /> Save Settings
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={testing}
                onClick={() => handleTest("nvidia")}
              >
                <PlugZap className="w-3.5 h-3.5" />
                {testing ? "Testing..." : "Test NVIDIA Connection"}
              </Button>
              {ollamaEnabled && (
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={testing}
                  onClick={() => handleTest("ollama")}
                >
                  Test Ollama
                </Button>
              )}
            </div>
          </form>
        </Card>

        {/* Workspace Permissions */}
        <Card className="p-5 space-y-4">
          <h2 className="text-sm font-semibold text-ink flex items-center gap-2">
            <Shield className="w-4 h-4 text-accent" /> Authorized Project Workspaces
          </h2>
          {!permProjectId ? (
            <p className="text-xs text-muted">
              Create or select a project to manage its authorized local directories.
            </p>
          ) : (
            <div className="space-y-3">
              <div className="flex gap-2">
                <Input
                  value={newDirPath}
                  onChange={(e) => setNewDirPath(e.target.value)}
                  placeholder="C:\Path\To\Authorized\Folder"
                />
                <Button size="sm" variant="secondary" onClick={handleAddPermission}>
                  Authorize
                </Button>
              </div>
              <div className="divide-y divide-border text-xs">
                {permissions.map((perm) => (
                  <div key={perm.id} className="py-2 space-y-1">
                    <div className="font-mono text-ink truncate">
                      {perm.directory_path}
                    </div>
                    <div className="flex gap-1.5">
                      {perm.allow_read && <Badge tone="green">Read</Badge>}
                      {perm.allow_write && <Badge tone="amber">Write</Badge>}
                      {perm.allow_execute && <Badge tone="amber">Execute</Badge>}
                      {perm.allow_git && <Badge tone="blue">Git</Badge>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Card>
      </div>

      {/* Token Usage */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-ink">Token Usage & Latency Log</h2>
          <div className="flex items-center gap-3 text-xs text-muted">
            <span>Requests: {usageSummary?.total_requests ?? 0}</span>
            <span>Prompt: {(usageSummary?.prompt_tokens ?? 0).toLocaleString()}</span>
            <span>Completion: {(usageSummary?.completion_tokens ?? 0).toLocaleString()}</span>
            <span>Avg Latency: {usageSummary?.avg_latency_ms ?? 0}ms</span>
          </div>
        </div>
        {usageRows.length === 0 ? (
          <p className="text-xs text-muted">No AI requests recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-muted border-b border-border">
                  <th className="pb-2">Provider</th>
                  <th className="pb-2">Model</th>
                  <th className="pb-2">Tokens</th>
                  <th className="pb-2">Latency</th>
                  <th className="pb-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {usageRows.slice(0, 15).map((u) => (
                  <tr key={u.id}>
                    <td className="py-2 uppercase font-medium">{u.provider}</td>
                    <td className="py-2 font-mono">{u.model}</td>
                    <td className="py-2">{u.total_tokens}</td>
                    <td className="py-2">{u.latency_ms}ms</td>
                    <td className="py-2">
                      <Badge tone={u.status === "success" ? "green" : "red"}>
                        {u.status}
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
