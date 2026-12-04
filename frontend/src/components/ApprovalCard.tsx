import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, FileCode, Terminal, XCircle } from "lucide-react";
import { apiRequest } from "@/services/api";
import type { ApprovalItem } from "@/types";
import { Badge, Button, Card } from "@/components/ui";

export function ApprovalCard({
  approval,
  onUpdated,
}: {
  approval: ApprovalItem;
  onUpdated?: (updated: ApprovalItem) => void;
}) {
  const [item, setItem] = useState(approval);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const queryClient = useQueryClient();

  const riskTone =
    item.risk_level === "high"
      ? "red"
      : item.risk_level === "medium"
        ? "amber"
        : "green";

  const statusTone =
    item.status === "executed" || item.status === "approved"
      ? "green"
      : item.status === "rejected" || item.status === "failed"
        ? "red"
        : "amber";

  const handleAction = async (decision: "approve" | "reject") => {
    setBusy(true);
    setErr("");
    try {
      const updated = await apiRequest<ApprovalItem>(
        `/api/approvals/${item.id}/${decision}`,
        { method: "POST", body: JSON.stringify({}) }
      );
      setItem(updated);
      onUpdated?.(updated);
      queryClient.invalidateQueries({ queryKey: ["approvals"] });
      queryClient.invalidateQueries({ queryKey: ["audit"] });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Action failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="p-4 space-y-3 border-l-4 border-l-accent">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="text-sm font-semibold text-ink">{item.title}</div>
          <p className="text-xs text-muted mt-0.5">{item.description}</p>
        </div>
        <div className="flex items-center gap-1.5">
          <Badge tone={riskTone}>Risk: {item.risk_level.toUpperCase()}</Badge>
          <Badge tone={statusTone}>{item.status}</Badge>
        </div>
      </div>

      {item.files_affected.length > 0 && (
        <div className="text-xs space-y-1">
          <div className="font-medium text-ink/80 flex items-center gap-1">
            <FileCode className="w-3.5 h-3.5" /> Files Affected
          </div>
          <div className="flex flex-wrap gap-1.5">
            {item.files_affected.map((f, idx) => (
              <span
                key={idx}
                className="px-2 py-0.5 rounded bg-subtle border border-border font-mono text-[11px]"
              >
                {f}
              </span>
            ))}
          </div>
        </div>
      )}

      {item.command_preview && (
        <div className="text-xs space-y-1">
          <div className="font-medium text-ink/80 flex items-center gap-1">
            <Terminal className="w-3.5 h-3.5" /> Command Preview
          </div>
          <pre className="p-2.5 rounded bg-subtle/70 border border-border font-mono text-[11px] overflow-x-auto text-ink">
            {item.command_preview}
          </pre>
        </div>
      )}

      {item.expected_result && (
        <div className="text-xs text-muted">
          <span className="font-medium text-ink">Expected result:</span>{" "}
          {item.expected_result}
        </div>
      )}

      {item.execution_output && (
        <details className="text-xs">
          <summary className="cursor-pointer font-medium text-ink">
            Execution Output
          </summary>
          <pre className="mt-1.5 p-2.5 rounded bg-subtle border border-border font-mono text-[11px] overflow-x-auto max-h-48">
            {item.execution_output}
          </pre>
        </details>
      )}

      {err && <div className="text-xs text-red-600">{err}</div>}

      {item.status === "pending" && (
        <div className="flex items-center gap-2 pt-1">
          <Button
            size="sm"
            disabled={busy}
            onClick={() => handleAction("approve")}
          >
            <CheckCircle2 className="w-3.5 h-3.5" /> Approve & Execute
          </Button>
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => handleAction("reject")}
          >
            <XCircle className="w-3.5 h-3.5" /> Reject
          </Button>
        </div>
      )}
    </Card>
  );
}
