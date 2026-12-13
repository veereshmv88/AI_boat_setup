import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Gauge, KeyRound, PlugZap, Save } from "lucide-react";
import { apiRequest } from "@/services/api";
import type { SettingsData } from "@/types";
import { Badge, Button, Card, Input, Select } from "@/components/ui";

interface BudgetState {
  monthly_token_budget: number;
  tokens_consumed: number;
  remaining_budget: number;
  usage_percentage: number;
  status_level: "normal" | "warning" | "high" | "exceeded";
  status_label: string;
  enforce_guard: boolean;
  rate_limit_error_threshold: number;
  configured_rpm_limit: number | null;
}

export function SettingsPage() {
  const queryClient = useQueryClient();

  const { data: settings } = useQuery({
    queryKey: ["settings"],
    queryFn: () => apiRequest<SettingsData>("/api/settings"),
  });

  const { data: budget } = useQuery({
    queryKey: ["usage-budget"],
    queryFn: () => apiRequest<BudgetState>("/api/usage/budget"),
  });

  const [baseUrl, setBaseUrl] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [selectedModel, setSelectedModel] = useState("");
  const [ollamaEnabled, setOllamaEnabled] = useState(false);
  const [ollamaUrl, setOllamaUrl] = useState("");
  const [ollamaModel, setOllamaModel] = useState("");
  const [saveMsg, setSaveMsg] = useState("");
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    sample_reply?: string;
  } | null>(null);
  const [testing, setTesting] = useState(false);

  const [monthlyBudget, setMonthlyBudget] = useState("1000000");
  const [rpmLimit, setRpmLimit] = useState("");
  const [rateLimitThreshold, setRateLimitThreshold] = useState("5");
  const [enforceGuard, setEnforceGuard] = useState(false);
  const [limitSaveMsg, setLimitSaveMsg] = useState("");
  const [customInstructions, setCustomInstructions] = useState("");
  const [instrSaveMsg, setInstrSaveMsg] = useState("");

  useEffect(() => {
    if (settings) {
      setBaseUrl(settings.nvidia_base_url);
      setSelectedModel(settings.nvidia_model);
      setOllamaEnabled(settings.ollama_enabled);
      setOllamaUrl(settings.ollama_base_url);
      setOllamaModel(settings.ollama_model);
      const prefs = settings.preferences as Record<string, unknown> | undefined;
      if (prefs && typeof prefs.custom_instructions === "string") {
        setCustomInstructions(prefs.custom_instructions);
      }
    }
  }, [settings]);

  useEffect(() => {
    if (budget) {
      setMonthlyBudget(String(budget.monthly_token_budget));
      setRpmLimit(budget.configured_rpm_limit ? String(budget.configured_rpm_limit) : "");
      setRateLimitThreshold(String(budget.rate_limit_error_threshold));
      setEnforceGuard(Boolean(budget.enforce_guard));
    }
  }, [budget]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaveMsg("");
    setTestResult(null);
    try {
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
      setSaveMsg("API configuration saved securely.");
      queryClient.invalidateQueries({ queryKey: ["settings"] });
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : "Failed to save API configuration.",
      });
    }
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

  const handleSaveLimits = async (e: React.FormEvent) => {
    e.preventDefault();
    setLimitSaveMsg("");
    const parsedBudget = Math.max(1000, Number(monthlyBudget) || 1000000);
    const parsedThreshold = Math.max(1, Math.min(100, Number(rateLimitThreshold) || 5));
    const parsedRpm = rpmLimit.trim() ? Math.max(1, Number(rpmLimit)) : null;

    await apiRequest("/api/usage/budget", {
      method: "PUT",
      body: JSON.stringify({
        monthly_token_budget: parsedBudget,
        enforce_guard: enforceGuard,
        rate_limit_error_threshold: parsedThreshold,
        configured_rpm_limit: parsedRpm,
        clear_rpm_limit: parsedRpm === null,
      }),
    });
    setLimitSaveMsg("API limits updated.");
    queryClient.invalidateQueries({ queryKey: ["usage-budget"] });
  };

  const pct = Math.min(100, Math.max(0, budget?.usage_percentage ?? 0));

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div>
        <h1 className="font-serif text-2xl md:text-3xl font-normal text-ink tracking-tight">
          API Keys &amp; Limits
        </h1>
        <p className="text-sm text-muted">
          Manage your AI provider API keys and configure monthly token and rate limits.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* API Keys & Model */}
        <Card className="p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-ink flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-accent" /> API Keys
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
                NVIDIA API Key
              </label>
              <Input
                type="password"
                name="nvidia_api_key_field"
                autoComplete="new-password"
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder="nvapi-..."
              />
              {settings?.has_nvidia_api_key &&
                !settings.nvidia_api_key_masked.startsWith("nvapi-") && (
                  <p className="text-[11px] text-amber-600 dark:text-amber-400 mt-1">
                    Note: NVIDIA Build API keys normally start with{" "}
                    <code className="font-mono">nvapi-</code>. Paste your key from build.nvidia.com and click Save API Key.
                  </p>
                )}
            </div>

            <div>
              <label className="block text-xs font-medium text-ink/80 mb-1">
                Default Model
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
                <Save className="w-3.5 h-3.5" /> Save API Key
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={testing}
                onClick={() => handleTest("nvidia")}
              >
                <PlugZap className="w-3.5 h-3.5" />
                {testing ? "Testing..." : "Test Connection"}
              </Button>
            </div>
          </form>
        </Card>

        {/* API Limits */}
        <Card className="p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-ink flex items-center gap-2">
              <Gauge className="w-4 h-4 text-accent" /> API Limits
            </h2>
            {budget && (
              <Badge
                tone={
                  budget.status_level === "exceeded"
                    ? "red"
                    : budget.status_level === "warning" || budget.status_level === "high"
                      ? "amber"
                      : "green"
                }
              >
                {budget.status_label}
              </Badge>
            )}
          </div>

          {budget && (
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs text-muted">
                <span>{(budget.tokens_consumed ?? 0).toLocaleString()} tokens used</span>
                <span>{(budget.monthly_token_budget ?? 0).toLocaleString()} limit</span>
              </div>
              <div className="h-2 rounded-full bg-subtle overflow-hidden">
                <div
                  className="h-full bg-accent transition-all"
                  style={{ width: `${pct}%` }}
                />
              </div>
            </div>
          )}

          <form onSubmit={handleSaveLimits} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-ink/80 mb-1">
                Monthly Token Limit
              </label>
              <Input
                type="number"
                min={1000}
                step={1000}
                value={monthlyBudget}
                onChange={(e) => setMonthlyBudget(e.target.value)}
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-ink/80 mb-1">
                  Requests / Min Limit (optional)
                </label>
                <Input
                  type="number"
                  min={1}
                  value={rpmLimit}
                  onChange={(e) => setRpmLimit(e.target.value)}
                  placeholder="Unlimited"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-ink/80 mb-1">
                  429 Rate-Limit Alert Threshold
                </label>
                <Input
                  type="number"
                  min={1}
                  max={100}
                  value={rateLimitThreshold}
                  onChange={(e) => setRateLimitThreshold(e.target.value)}
                />
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs font-medium text-ink pt-1">
              <input
                type="checkbox"
                checked={enforceGuard}
                onChange={(e) => setEnforceGuard(e.target.checked)}
              />
              Block new requests when monthly token limit is reached
            </label>

            {limitSaveMsg && (
              <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" /> {limitSaveMsg}
              </div>
            )}

            <div className="pt-1">
              <Button type="submit" size="sm">
                <Save className="w-3.5 h-3.5" /> Save Limits
              </Button>
            </div>
          </form>
        </Card>
      </div>

      {/* Custom Instructions */}
      <Card className="p-5 space-y-3">
        <div>
          <h2 className="text-sm font-semibold text-ink">Custom Instructions</h2>
          <p className="text-xs text-muted mt-0.5">
            Personalize how Pikachu responds across every chat (your role, preferred language, tone, or exam/coding style).
          </p>
        </div>
        <textarea
          rows={3}
          value={customInstructions}
          onChange={(e) => setCustomInstructions(e.target.value)}
          placeholder="Example: I'm a CSE engineering student. Give clear step-by-step answers with production-ready code and examples."
          className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-xs text-ink placeholder:text-muted focus:outline-none focus:ring-1 focus:ring-accent resize-y"
        />
        {instrSaveMsg && (
          <div className="p-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4" /> {instrSaveMsg}
          </div>
        )}
        <div>
          <Button
            type="button"
            size="sm"
            onClick={async () => {
              setInstrSaveMsg("");
              await apiRequest("/api/settings/provider", {
                method: "PUT",
                body: JSON.stringify({
                  preferences: {
                    ...(settings?.preferences || {}),
                    custom_instructions: customInstructions.trim(),
                  },
                }),
              });
              setInstrSaveMsg("Custom instructions saved.");
              queryClient.invalidateQueries({ queryKey: ["settings"] });
            }}
          >
            <Save className="w-3.5 h-3.5" /> Save Instructions
          </Button>
        </div>
      </Card>
    </div>
  );
}
