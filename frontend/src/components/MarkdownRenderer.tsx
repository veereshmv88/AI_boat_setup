import { useEffect, useId, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import mermaid from "mermaid";
import { Check, Copy, Maximize2 } from "lucide-react";
import { useAppStore } from "@/stores/authStore";

function MermaidBlock({
  code,
  onOpenArtifact,
}: {
  code: string;
  onOpenArtifact?: (title: string, lang: string, code: string) => void;
}) {
  const uid = useId().replace(/:/g, "");
  const theme = useAppStore((s) => s.theme);
  const [svg, setSvg] = useState<string>("");
  const [err, setErr] = useState<string>("");

  useEffect(() => {
    let active = true;
    mermaid.initialize({
      startOnLoad: false,
      theme: theme === "dark" ? "dark" : "neutral",
      securityLevel: "strict",
    });
    mermaid
      .render(`mmd_${uid}_${theme}`, code)
      .then((res) => {
        if (active) {
          setSvg(res.svg);
          setErr("");
        }
      })
      .catch(() => {
        if (active) setErr("Mermaid diagram preview unavailable.");
      });
    return () => {
      active = false;
    };
  }, [code, uid, theme]);

  if (err || !svg) {
    return (
      <pre className="p-3 bg-subtle border border-border rounded-xl text-xs font-mono overflow-x-auto my-3">
        {code}
      </pre>
    );
  }
  return (
    <div className="my-3 rounded-xl border border-border bg-surface overflow-hidden">
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-border bg-sidebar text-[11px] font-mono text-muted">
        <span>mermaid · diagram</span>
        {onOpenArtifact && (
          <button
            type="button"
            onClick={() => onOpenArtifact("Architecture Diagram", "mermaid", code)}
            className="inline-flex items-center gap-1 text-ink/70 hover:text-ink"
          >
            <Maximize2 className="w-3 h-3" /> Open artifact
          </button>
        )}
      </div>
      <div className="p-4 overflow-x-auto" dangerouslySetInnerHTML={{ __html: svg }} />
    </div>
  );
}

function CodeBlock({
  lang,
  code,
  onOpenArtifact,
}: {
  lang: string;
  code: string;
  onOpenArtifact?: (title: string, lang: string, code: string) => void;
}) {
  const [copied, setCopied] = useState(false);

  if (lang === "mermaid") {
    return <MermaidBlock code={code} onOpenArtifact={onOpenArtifact} />;
  }

  const handleCopy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="my-3 rounded-xl border border-border bg-subtle/45 overflow-hidden">
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-border bg-subtle/80 text-[11px] font-mono text-muted">
        <span>{lang || "code"}</span>
        <div className="flex items-center gap-3">
          {onOpenArtifact && code.split("\n").length >= 4 && (
            <button
              type="button"
              onClick={() => onOpenArtifact(`Snippet (${lang || "code"})`, lang || "text", code)}
              className="inline-flex items-center gap-1 text-ink/70 hover:text-ink"
            >
              <Maximize2 className="w-3 h-3" /> Open artifact
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 text-ink/70 hover:text-ink"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-accent" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>
      <pre className="p-3.5 text-[12.5px] font-mono text-ink overflow-x-auto leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function MarkdownRenderer({
  content,
  onOpenArtifact,
}: {
  content: string;
  onOpenArtifact?: (title: string, lang: string, code: string) => void;
}) {
  return (
    <div className="markdown-body break-words">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          code({ className, children, ...props }) {
            const match = /language-([\w-]+)/.exec(className || "");
            const codeText = String(children).replace(/\n$/, "");
            if (match) {
              return (
                <CodeBlock
                  lang={match[1]}
                  code={codeText}
                  onOpenArtifact={onOpenArtifact}
                />
              );
            }
            return (
              <code
                className="px-1.5 py-0.5 rounded bg-subtle border border-border/80 font-mono text-[12.5px] text-ink"
                {...props}
              >
                {children}
              </code>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
