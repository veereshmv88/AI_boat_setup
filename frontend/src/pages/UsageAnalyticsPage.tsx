import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  AlertTriangle,
  ArrowUpDown,
  BarChart3,
  Download,
  Gauge,
  Save,
  ShieldAlert,
} from "lucide-react";
import { apiRequest } from "@/services/api";
import { useAppStore } from "@/stores/authStore";
import type { Project } from "@/types";
import { Badge, Button, Card, Input, Select } from "@/components/ui";

interface BudgetState {
  monthly_token_budget: number;
  tokens_consumed: number;
  remaining_budget: number;
  usage_percentage: number;
  status_level: "normal" | "warning" | "high" | "exceeded";
  status_label: string;
  enforce_guard: boolean;
  alert_50: boolean;
  alert_70: boolean;
  alert_90: boolean;
  alert_100: boolean;
  alert_rate_limit: boolean;
  rate_limit_error_threshold: number;
  configured_rpm_limit: number | null;
  disclaimer: string;
  alerts: Array<{ code: string; severity: string; message: string }>;
}

interface SummaryData {
  total_requests: number;
  successful_requests: number;
  failed_requests: number;
  usage_unavailable_requests: number;
  prompt_tokens: number;
  completion_tokens: number;
  reasoning_tokens: number;
  total_tokens: number;
  avg_latency_ms: number;
  current_provider: string;
  current_model: string;
  estimated_cost_usd: number | null;
  pricing_note: string;
  budget: BudgetState;
}

interface SeriesPoint {
  bucket: string;
  prompt_tokens: number;
  completion_tokens: number;
  reasoning_tokens: number;
  total_tokens: number;
  requests: number;
  failed_requests: number;
}

interface ModelRow {
  provider: string;
  model: string;
  requests: number;
  failed_requests: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  avg_latency_ms: number;
}

interface ProjectRow {
  project_id: number | null;
  project_name: string;
  requests: number;
  failed_requests: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

interface HistoryRow {
  id: number;
  created_at: string;
  project_name: string;
  provider: string;
  model: string;
  agent_mode: string;
  prompt_tokens: number;
  completion_tokens: number;
  reasoning_tokens: number;
  total_tokens: number;
  usage_available: boolean;
  latency_ms: number;
  retry_count: number;
  http_status: number | null;
  is_rate_limit: boolean;
  status: string;
  error_message: string | null;
}

interface RateLimitData {
  provider_availability: string;
  http_429_count: number;
  failed_requests: number;
  total_retries: number;
  current_rpm: number;
  peak_rpm: number;
  configured_rpm_limit: number | null;
  remote_quota_note: string;
  recent_events: Array<{
    id: number;
    timestamp: string;
    provider: string;
    model: string;
    http_status: number | null;
    is_rate_limit: boolean;
    retry_count: number;
    status: string;
    error_message: string | null;
  }>;
}

type ChartMode = "daily" | "weekly" | "monthly" | "io" | "requests";

export function UsageAnalyticsPage() {
  const queryClient = useQueryClient();
  const { token } = useAppStore();

  const [dateRange, setDateRange] = useState("30d");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [projectId, setProjectId] = useState<string>("");
  const [chartMode, setChartMode] = useState<ChartMode>("daily");
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState("created_at");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);

  const [budgetDraft, setBudgetDraft] = useState<string>("");
  const [rpmDraft, setRpmDraft] = useState<string>("");
  const [budgetSavedMsg, setBudgetSavedMsg] = useState("");

  const buildParams = (overrideRange?: string) => {
    const p = new URLSearchParams();
    p.set("date_range", overrideRange || dateRange);
    if (projectId) p.set("project_id", projectId);
    if ((overrideRange || dateRange) === "custom") {
      if (startDate) p.set("start_date", startDate);
      if (endDate) p.set("end_date", endDate);
    }
    return p.toString();
  };

  const { data: projects = [] } = useQuery({
    queryKey: ["projects"],
    queryFn: () => apiRequest<Project[]>("/api/projects"),
  });

  const { data: summary } = useQuery({
    queryKey: ["usage-summary-full", dateRange, startDate, endDate, projectId],
    queryFn: () => apiRequest<SummaryData>(`/api/usage/summary?${buildParams()}`),
  });

  const seriesEndpoint =
    chartMode === "weekly"
      ? `/api/usage/weekly?${buildParams(dateRange === "30d" ? "90d" : dateRange)}`
      : chartMode === "monthly"
        ? `/api/usage/monthly?${buildParams(dateRange === "30d" ? "90d" : dateRange)}`
        : `/api/usage/daily?${buildParams()}`;

  const { data: seriesResp } = useQuery({
    queryKey: ["usage-series", chartMode, dateRange, startDate, endDate, projectId],
    queryFn: () =>
      apiRequest<{ granularity: string; series: SeriesPoint[] }>(seriesEndpoint),
  });

  const { data: modelsResp } = useQuery({
    queryKey: ["usage-models", dateRange, startDate, endDate, projectId],
    queryFn: () =>
      apiRequest<{ models: ModelRow[] }>(`/api/usage/models?${buildParams()}`),
  });

  const { data: projectsResp } = useQuery({
    queryKey: ["usage-projects", dateRange, startDate, endDate],
    queryFn: () =>
      apiRequest<{ projects: ProjectRow[] }>(
        `/api/usage/projects?${buildParams()}`
      ),
  });

  const { data: rateLimits } = useQuery({
    queryKey: ["usage-rate-limits", dateRange, startDate, endDate],
    queryFn: () =>
      apiRequest<RateLimitData>(`/api/usage/rate-limits?${buildParams()}`),
  });

  const historyParams = new URLSearchParams(buildParams());
  if (search.trim()) historyParams.set("q", search.trim());
  historyParams.set("sort_by", sortBy);
  historyParams.set("sort_dir", sortDir);
  historyParams.set("page", String(page));
  historyParams.set("page_size", "12");

  const { data: history } = useQuery({
    queryKey: [
      "usage-history",
      dateRange,
      startDate,
      endDate,
      projectId,
      search,
      sortBy,
      sortDir,
      page,
    ],
    queryFn: () =>
      apiRequest<{
        items: HistoryRow[];
        total: number;
        page: number;
        total_pages: number;
      }>(`/api/usage/history?${historyParams.toString()}`),
  });

  const updateBudgetMutation = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      apiRequest<BudgetState>("/api/usage/budget", {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    onSuccess: () => {
      setBudgetSavedMsg("Budget & alert preferences saved.");
      queryClient.invalidateQueries({ queryKey: ["usage-summary-full"] });
      queryClient.invalidateQueries({ queryKey: ["usage-summary"] });
      queryClient.invalidateQueries({ queryKey: ["usage-rate-limits"] });
      setTimeout(() => setBudgetSavedMsg(""), 2500);
    },
  });

  const handleExportCsv = async () => {
    const resp = await fetch(`/api/usage/export?${buildParams()}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "tom_ai_usage.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const toggleSort = (col: string) => {
    if (sortBy === col) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortBy(col);
      setSortDir("desc");
    }
    setPage(1);
  };

  const budget = summary?.budget;
  const series = seriesResp?.series ?? [];
  const models = modelsResp?.models ?? [];
  const projRows = projectsResp?.projects ?? [];

  const maxChartVal = Math.max(
    1,
    ...series.map((pt) =>
      chartMode === "requests"
        ? pt.requests
        : chartMode === "io"
          ? Math.max(pt.prompt_tokens, pt.completion_tokens)
          : pt.total_tokens
    )
  );

  const maxModelTokens = Math.max(1, ...models.map((m) => m.total_tokens));
  const maxProjectTokens = Math.max(1, ...projRows.map((p) => p.total_tokens));

  const barColorClass =
    budget?.status_level === "exceeded"
      ? "bg-red-500"
      : budget?.status_level === "high"
        ? "bg-accent"
        : budget?.status_level === "warning"
          ? "bg-amber-500"
          : "bg-emerald-500";

  return (
    <div className="space-y-6">
      {/* Header + Filters */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-serif text-2xl md:text-3xl font-normal text-ink tracking-tight">
            AI Token Analytics & Usage
          </h1>
          <p className="text-sm text-muted mt-0.5">
            Local SQLite telemetry for actual provider usage, user-defined budgets, and NVIDIA rate-limit signals.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select
            className="text-xs"
            value={dateRange}
            onChange={(e) => {
              setDateRange(e.target.value);
              setPage(1);
            }}
          >
            <option value="today">Today</option>
            <option value="7d">Last 7 days</option>
            <option value="30d">Last 30 days</option>
            <option value="90d">Last 90 days</option>
            <option value="all">All time</option>
            <option value="custom">Custom range</option>
          </Select>

          {dateRange === "custom" && (
            <>
              <Input
                type="date"
                className="w-auto text-xs py-1.5"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
              <Input
                type="date"
                className="w-auto text-xs py-1.5"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </>
          )}

          <Select
            className="text-xs"
            value={projectId}
            onChange={(e) => {
              setProjectId(e.target.value);
              setPage(1);
            }}
          >
            <option value="">All Projects</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>

          <Button size="sm" variant="secondary" onClick={handleExportCsv}>
            <Download className="w-3.5 h-3.5" /> Export CSV
          </Button>
        </div>
      </div>

      {/* Active Alerts */}
      {budget?.alerts && budget.alerts.length > 0 && (
        <div className="space-y-2">
          {budget.alerts.map((al) => (
            <Card
              key={al.code}
              className="p-3.5 border-l-4 border-l-accent flex items-center gap-3"
            >
              <AlertTriangle className="w-4 h-4 text-accent shrink-0" />
              <div className="text-xs text-ink">{al.message}</div>
            </Card>
          ))}
        </div>
      )}

      {/* Overview KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="p-4">
          <div className="text-xs text-muted">Total Tokens Consumed</div>
          <div className="mt-1.5 font-serif text-3xl text-ink">
            {(summary?.total_tokens ?? 0).toLocaleString()}
          </div>
          <div className="text-[11px] text-muted mt-1">
            In: {(summary?.prompt_tokens ?? 0).toLocaleString()} · Out:{" "}
            {(summary?.completion_tokens ?? 0).toLocaleString()}
            {(summary?.reasoning_tokens ?? 0) > 0 &&
              ` · Reasoning: ${summary!.reasoning_tokens.toLocaleString()}`}
          </div>
        </Card>

        <Card className="p-4">
          <div className="text-xs text-muted">API Requests</div>
          <div className="mt-1.5 font-serif text-3xl text-ink">
            {summary?.total_requests ?? 0}
          </div>
          <div className="text-[11px] text-muted mt-1">
            {summary?.successful_requests ?? 0} successful ·{" "}
            {summary?.failed_requests ?? 0} failed
            {(summary?.usage_unavailable_requests ?? 0) > 0 &&
              ` · ${summary!.usage_unavailable_requests} uncounted`}
          </div>
        </Card>

        <Card className="p-4">
          <div className="text-xs text-muted">Average Latency</div>
          <div className="mt-1.5 font-serif text-3xl text-ink">
            {summary?.avg_latency_ms ?? 0} <span className="text-sm font-sans text-muted">ms</span>
          </div>
          <div className="text-[11px] text-muted mt-1 truncate font-mono">
            {summary?.current_provider?.toUpperCase()} · {summary?.current_model}
          </div>
        </Card>

        <Card className="p-4">
          <div className="text-xs text-muted">Estimated Cost</div>
          <div className="mt-1.5 font-serif text-2xl text-ink">
            {summary?.estimated_cost_usd !== null && summary?.estimated_cost_usd !== undefined
              ? `$${summary.estimated_cost_usd.toFixed(4)}`
              : "Not available"}
          </div>
          <div className="text-[11px] text-muted mt-1">
            {summary?.pricing_note || "No verified pricing source configured."}
          </div>
        </Card>
      </div>

      {/* Interactive Time-Series Chart */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-accent" />
            <h2 className="font-serif text-lg font-medium text-ink">
              Token & Request Activity
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-1 bg-subtle/60 p-1 rounded-lg border border-border">
            {(
              [
                ["daily", "Daily"],
                ["weekly", "Weekly"],
                ["monthly", "Monthly"],
                ["io", "Input vs Output"],
                ["requests", "Requests"],
              ] as Array<[ChartMode, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setChartMode(id);
                  setHoveredIdx(null);
                }}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                  chartMode === id
                    ? "bg-surface text-ink shadow-card"
                    : "text-muted hover:text-ink"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {series.length === 0 ? (
          <div className="py-12 text-center text-xs text-muted border border-dashed border-border rounded-xl">
            No recorded AI requests in this date window yet. Send a chat message or run an agent to populate real telemetry.
          </div>
        ) : (
          <div className="space-y-2">
            {hoveredIdx !== null && series[hoveredIdx] && (
              <div className="text-xs px-3 py-1.5 rounded-lg bg-subtle/80 border border-border inline-flex flex-wrap items-center gap-3">
                <span className="font-mono font-medium text-ink">
                  {series[hoveredIdx].bucket}
                </span>
                <span>
                  Input: {series[hoveredIdx].prompt_tokens.toLocaleString()}
                </span>
                <span>
                  Output: {series[hoveredIdx].completion_tokens.toLocaleString()}
                </span>
                <span>
                  Total: {series[hoveredIdx].total_tokens.toLocaleString()}
                </span>
                <span>
                  Requests: {series[hoveredIdx].requests} ({series[hoveredIdx].failed_requests} failed)
                </span>
              </div>
            )}

            <div className="h-52 flex items-end gap-1.5 pt-4 pb-1 px-1 border-b border-border overflow-x-auto">
              {series.map((pt, idx) => {
                if (chartMode === "io") {
                  const inPct = Math.max(4, (pt.prompt_tokens / maxChartVal) * 100);
                  const outPct = Math.max(4, (pt.completion_tokens / maxChartVal) * 100);
                  return (
                    <div
                      key={pt.bucket}
                      onMouseEnter={() => setHoveredIdx(idx)}
                      onMouseLeave={() => setHoveredIdx(null)}
                      className="flex-1 min-w-[28px] h-full flex flex-col justify-end items-center gap-1 group"
                    >
                      <div className="w-full flex items-end justify-center gap-0.5 h-full">
                        <div
                          className="w-2.5 rounded-t bg-ink/75 group-hover:bg-ink transition-all"
                          style={{ height: `${inPct}%` }}
                          title={`Input: ${pt.prompt_tokens}`}
                        />
                        <div
                          className="w-2.5 rounded-t bg-accent group-hover:bg-accent-hover transition-all"
                          style={{ height: `${outPct}%` }}
                          title={`Output: ${pt.completion_tokens}`}
                        />
                      </div>
                    </div>
                  );
                }

                const val =
                  chartMode === "requests" ? pt.requests : pt.total_tokens;
                const pct = val > 0 ? Math.max(4, (val / maxChartVal) * 100) : 2;
                return (
                  <div
                    key={pt.bucket}
                    onMouseEnter={() => setHoveredIdx(idx)}
                    onMouseLeave={() => setHoveredIdx(null)}
                    className="flex-1 min-w-[20px] h-full flex flex-col justify-end items-center group"
                  >
                    <div
                      className="w-full max-w-[36px] rounded-t bg-accent/85 group-hover:bg-accent transition-all"
                      style={{ height: `${pct}%` }}
                      title={`${pt.bucket}: ${val.toLocaleString()}`}
                    />
                  </div>
                );
              })}
            </div>
            <div className="flex items-center justify-between text-[10px] font-mono text-muted">
              <span>{series[0]?.bucket}</span>
              {chartMode === "io" && (
                <span>Dark: Input tokens · Terracotta: Output tokens</span>
              )}
              <span>{series[series.length - 1]?.bucket}</span>
            </div>
          </div>
        )}
      </Card>

      {/* Model Breakdown + Project Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card className="p-5 space-y-3">
          <h2 className="font-serif text-lg font-medium text-ink">
            Tokens by AI Model
          </h2>
          {models.length === 0 ? (
            <p className="text-xs text-muted py-6 text-center">
              No model usage recorded in this period.
            </p>
          ) : (
            <div className="space-y-3">
              {models.map((m) => {
                const widthPct = Math.max(3, (m.total_tokens / maxModelTokens) * 100);
                return (
                  <div key={`${m.provider}-${m.model}`} className="space-y-1 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-ink truncate">
                        {m.provider}/{m.model}
                      </span>
                      <span className="text-muted shrink-0">
                        {m.total_tokens.toLocaleString()} tok · {m.requests} reqs · {m.avg_latency_ms}ms
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-subtle overflow-hidden">
                      <div
                        className="h-full bg-accent rounded-full"
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        <Card className="p-5 space-y-3">
          <h2 className="font-serif text-lg font-medium text-ink">
            Tokens by Project
          </h2>
          {projRows.length === 0 ? (
            <p className="text-xs text-muted py-6 text-center">
              No project usage recorded in this period.
            </p>
          ) : (
            <div className="space-y-3">
              {projRows.map((p) => {
                const widthPct = Math.max(3, (p.total_tokens / maxProjectTokens) * 100);
                return (
                  <div key={String(p.project_id)} className="space-y-1 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-ink truncate">
                        {p.project_name}
                      </span>
                      <span className="text-muted shrink-0">
                        {p.total_tokens.toLocaleString()} tok · {p.requests} reqs
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-subtle overflow-hidden">
                      <div
                        className="h-full bg-ink/75 rounded-full"
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      </div>

      {/* Budget & Alerts + Rate-Limit Monitoring */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Local Token Budget */}
        <Card className="p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Gauge className="w-4 h-4 text-accent" />
              <h2 className="font-serif text-lg font-medium text-ink">
                Local Monthly Token Budget
              </h2>
            </div>
            {budget && (
              <Badge
                tone={
                  budget.status_level === "exceeded"
                    ? "red"
                    : budget.status_level === "high" || budget.status_level === "warning"
                      ? "amber"
                      : "green"
                }
              >
                {budget.status_label} ({budget.usage_percentage}%)
              </Badge>
            )}
          </div>

          <div className="text-[11px] px-2.5 py-1.5 rounded-lg bg-subtle/70 border border-border text-muted">
            {budget?.disclaimer || "User-defined local budget — NOT NVIDIA's actual free quota."}
          </div>

          {budget && (
            <div className="space-y-2">
              <div className="flex justify-between text-xs">
                <span>
                  Consumed: <strong>{budget.tokens_consumed.toLocaleString()}</strong>
                </span>
                <span>
                  Remaining: <strong>{budget.remaining_budget.toLocaleString()}</strong> /{" "}
                  {budget.monthly_token_budget.toLocaleString()}
                </span>
              </div>
              <div className="h-3 rounded-full bg-subtle overflow-hidden">
                <div
                  className={`h-full transition-all ${barColorClass}`}
                  style={{ width: `${Math.min(100, budget.usage_percentage)}%` }}
                />
              </div>
            </div>
          )}

          <div className="flex items-end gap-2">
            <div className="flex-1">
              <label className="block text-xs font-medium text-ink/80 mb-1">
                Monthly Budget (tokens)
              </label>
              <Input
                type="number"
                min={1000}
                value={budgetDraft || String(budget?.monthly_token_budget ?? 2000000)}
                onChange={(e) => setBudgetDraft(e.target.value)}
              />
            </div>
            <Button
              size="sm"
              onClick={() =>
                updateBudgetMutation.mutate({
                  monthly_token_budget: Number(
                    budgetDraft || budget?.monthly_token_budget || 2000000
                  ),
                })
              }
            >
              <Save className="w-3.5 h-3.5" /> Save Budget
            </Button>
          </div>

          {budget && (
            <div className="space-y-2 pt-2 border-t border-border text-xs">
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={budget.enforce_guard}
                  onChange={(e) =>
                    updateBudgetMutation.mutate({ enforce_guard: e.target.checked })
                  }
                />
                <span>
                  Enable optional local spending guard (block requests once local budget reaches 100%)
                </span>
              </label>

              <div className="flex flex-wrap gap-3 pt-1">
                {(
                  [
                    ["alert_50", "Alert 50%"],
                    ["alert_70", "Alert 70%"],
                    ["alert_90", "Alert 90%"],
                    ["alert_100", "Alert 100%"],
                    ["alert_rate_limit", "Alert repeated 429s"],
                  ] as const
                ).map(([field, label]) => (
                  <label key={field} className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={budget[field]}
                      onChange={(e) =>
                        updateBudgetMutation.mutate({ [field]: e.target.checked })
                      }
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {budgetSavedMsg && (
            <div className="text-xs text-emerald-700 dark:text-emerald-300">
              {budgetSavedMsg}
            </div>
          )}
        </Card>

        {/* NVIDIA Rate-Limit Monitoring */}
        <Card className="p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-accent" />
              <h2 className="font-serif text-lg font-medium text-ink">
                NVIDIA Rate-Limit & Availability Monitor
              </h2>
            </div>
            <Badge
              tone={
                rateLimits?.provider_availability === "available"
                  ? "green"
                  : rateLimits?.provider_availability === "rate_limited"
                    ? "red"
                    : "amber"
              }
            >
              {rateLimits?.provider_availability ?? "unknown"}
            </Badge>
          </div>

          <div className="text-[11px] px-2.5 py-1.5 rounded-lg bg-subtle/70 border border-border text-muted">
            {rateLimits?.remote_quota_note}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="p-2.5 rounded-lg bg-subtle/50 border border-border">
              <div className="text-muted">HTTP 429s</div>
              <div className="text-lg font-semibold text-ink mt-0.5">
                {rateLimits?.http_429_count ?? 0}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-subtle/50 border border-border">
              <div className="text-muted">Failures</div>
              <div className="text-lg font-semibold text-ink mt-0.5">
                {rateLimits?.failed_requests ?? 0}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-subtle/50 border border-border">
              <div className="text-muted">Retry Attempts</div>
              <div className="text-lg font-semibold text-ink mt-0.5">
                {rateLimits?.total_retries ?? 0}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-subtle/50 border border-border">
              <div className="text-muted">RPM (Now / Peak)</div>
              <div className="text-lg font-semibold text-ink mt-0.5">
                {rateLimits?.current_rpm ?? 0} / {rateLimits?.peak_rpm ?? 0}
              </div>
            </div>
          </div>

          <div className="flex items-end gap-2">
            <div className="flex-1">
              <label className="block text-xs font-medium text-ink/80 mb-1">
                Known Provider RPM Limit (optional — leave blank if unknown)
              </label>
              <Input
                type="number"
                min={1}
                placeholder="Not set"
                value={
                  rpmDraft !== ""
                    ? rpmDraft
                    : rateLimits?.configured_rpm_limit != null
                      ? String(rateLimits.configured_rpm_limit)
                      : ""
                }
                onChange={(e) => setRpmDraft(e.target.value)}
              />
            </div>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                if (!rpmDraft.trim()) {
                  updateBudgetMutation.mutate({ clear_rpm_limit: true });
                } else {
                  updateBudgetMutation.mutate({
                    configured_rpm_limit: Number(rpmDraft),
                  });
                }
              }}
            >
              Set RPM
            </Button>
          </div>

          {rateLimits && rateLimits.recent_events.length > 0 && (
            <div className="space-y-1.5 max-h-36 overflow-y-auto pt-2 border-t border-border">
              <div className="text-xs font-medium text-ink">
                Recent Retries / Errors / 429s
              </div>
              {rateLimits.recent_events.map((ev) => (
                <div
                  key={ev.id}
                  className="text-[11px] flex items-center justify-between gap-2 p-2 rounded bg-subtle/40 border border-border"
                >
                  <span className="font-mono text-muted">
                    {new Date(ev.timestamp).toLocaleString()}
                  </span>
                  <span className="truncate text-ink flex-1">
                    {ev.is_rate_limit ? "HTTP 429 Rate Limit" : ev.error_message || ev.status}
                  </span>
                  <Badge tone={ev.is_rate_limit ? "red" : "amber"}>
                    retries: {ev.retry_count}
                  </Badge>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* Detailed Usage History Table */}
      <Card className="p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-accent" />
            <h2 className="font-serif text-lg font-medium text-ink">
              Usage History ({history?.total ?? 0})
            </h2>
          </div>
          <Input
            className="w-full sm:w-64 text-xs"
            placeholder="Search model, project, mode, status..."
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-muted border-b border-border">
                {[
                  ["created_at", "Date & Time"],
                  ["project_name", "Project"],
                  ["model", "Model"],
                  ["agent_mode", "Agent Mode"],
                  ["prompt_tokens", "Input"],
                  ["completion_tokens", "Output"],
                  ["total_tokens", "Total"],
                  ["latency_ms", "Latency"],
                  ["status", "Status"],
                ].map(([col, label]) => (
                  <th key={col} className="pb-2.5 pr-3 font-medium">
                    <button
                      type="button"
                      onClick={() => toggleSort(col)}
                      className="inline-flex items-center gap-1 hover:text-ink"
                    >
                      {label}
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {!history?.items?.length ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-muted">
                    No usage records match the current filters.
                  </td>
                </tr>
              ) : (
                history.items.map((row) => (
                  <tr key={row.id} className="hover:bg-subtle/40">
                    <td className="py-2.5 pr-3 font-mono text-muted whitespace-nowrap">
                      {new Date(row.created_at).toLocaleString()}
                    </td>
                    <td className="py-2.5 pr-3 text-ink">{row.project_name}</td>
                    <td className="py-2.5 pr-3 font-mono text-muted truncate max-w-[200px]">
                      {row.model}
                    </td>
                    <td className="py-2.5 pr-3 capitalize text-ink">{row.agent_mode}</td>
                    <td className="py-2.5 pr-3">
                      {row.usage_available ? row.prompt_tokens.toLocaleString() : "—"}
                    </td>
                    <td className="py-2.5 pr-3">
                      {row.usage_available ? row.completion_tokens.toLocaleString() : "—"}
                    </td>
                    <td className="py-2.5 pr-3 font-medium">
                      {row.usage_available ? (
                        row.total_tokens.toLocaleString()
                      ) : (
                        <Badge tone="neutral">Unavailable</Badge>
                      )}
                    </td>
                    <td className="py-2.5 pr-3">{row.latency_ms} ms</td>
                    <td className="py-2.5 pr-3">
                      <Badge tone={row.status === "success" ? "green" : "red"}>
                        {row.is_rate_limit ? "429 limit" : row.status}
                      </Badge>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {history && history.total_pages > 1 && (
          <div className="flex items-center justify-between text-xs pt-2 border-t border-border">
            <span className="text-muted">
              Page {history.page} of {history.total_pages}
            </span>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="secondary"
                disabled={history.page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </Button>
              <Button
                size="sm"
                variant="secondary"
                disabled={history.page >= history.total_pages}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
