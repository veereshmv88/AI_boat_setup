import { AlertCircle, Check, Copy, Download, Eye, Maximize2 } from "lucide-react";
import { memo, useEffect, useId, useState } from "react";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import mermaid from "mermaid";
import "katex/dist/katex.min.css";
import { useAppStore } from "@/stores/authStore";

function normalizeMathDelimiters(markdown: string): string {
  // Split by fenced code blocks so code/SVG/Mermaid snippets are never touched
  const parts = markdown.split(/(```[\s\S]*?```)/g);
  return parts
    .map((part, idx) => {
      if (idx % 2 === 1) return part;
      return part
        .replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner: string) => `\n$$\n${inner.trim()}\n$$\n`)
        .replace(/\\\(([\s\S]*?)\\\)/g, (_m, inner: string) => `$${inner.trim()}$`);
    })
    .join("");
}

function cleanupMermaidTempNodes(renderId: string) {
  if (typeof document === "undefined") return;
  for (const id of [renderId, `d${renderId}`]) {
    const el = document.getElementById(id);
    if (el && el.parentElement === document.body) {
      el.remove();
    }
  }
}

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
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    const trimmed = code.trim();
    if (!trimmed) {
      setSvg("");
      setErr("Empty diagram.");
      return;
    }

    const renderId = `mmd_${uid}_${theme}`;
    const timer = window.setTimeout(async () => {
      try {
        mermaid.initialize({
          startOnLoad: false,
          theme: theme === "dark" ? "dark" : "neutral",
          securityLevel: "strict",
          suppressErrorRendering: true,
        });

        await mermaid.parse(trimmed);
        const res = await mermaid.render(renderId, trimmed);
        if (active) {
          setSvg(res.svg);
          setErr("");
        }
      } catch (e) {
        cleanupMermaidTempNodes(renderId);
        if (active) {
          setSvg("");
          setErr(
            e instanceof Error && e.message
              ? e.message.split("\n")[0].slice(0, 140)
              : "Invalid or incomplete Mermaid syntax."
          );
        }
      }
    }, 250);

    return () => {
      active = false;
      window.clearTimeout(timer);
      cleanupMermaidTempNodes(renderId);
    };
  }, [code, uid, theme]);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  if (err || !svg) {
    return (
      <div className="my-3 rounded-xl border border-border bg-subtle/45 overflow-hidden">
        <div className="flex items-center justify-between px-3.5 py-2 border-b border-border bg-subtle/80 text-[11px] font-mono text-muted">
          <span className="inline-flex items-center gap-1.5">
            <AlertCircle className="w-3.5 h-3.5 text-accent" />
            {err ? "mermaid · syntax fallback" : "mermaid · rendering..."}
          </span>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 text-ink/70 hover:text-ink"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-accent" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
        {err && (
          <div className="px-3.5 py-1.5 text-[11px] text-muted border-b border-border/60 bg-surface/50">
            Diagram preview unavailable ({err}). Showing source below:
          </div>
        )}
        <pre className="p-3.5 text-[12px] font-mono text-ink overflow-x-auto leading-relaxed">
          <code>{code}</code>
        </pre>
      </div>
    );
  }

  return (
    <div className="my-3 rounded-xl border border-border bg-surface overflow-hidden">
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-border bg-sidebar text-[11px] font-mono text-muted">
        <span>mermaid · diagram</span>
        <div className="flex items-center gap-3">
          {onOpenArtifact && (
            <button
              type="button"
              onClick={() => onOpenArtifact("Architecture Diagram", "mermaid", code)}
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
      <div className="p-4 overflow-x-auto" dangerouslySetInnerHTML={{ __html: svg }} />
    </div>
  );
}

function sanitizeSvgMarkup(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript:/gi, "");
}

function SvgDiagramBlock({
  code,
  onOpenArtifact,
}: {
  code: string;
  onOpenArtifact?: (title: string, lang: string, code: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const safeSvg = sanitizeSvgMarkup(code.trim());
  const looksValid = /<svg[\s>]/i.test(safeSvg) && /<\/svg>/i.test(safeSvg);

  const handleCopy = async () => {
    await navigator.clipboard.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  const handleDownloadSvg = () => {
    const blob = new Blob([safeSvg], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `pikachu-diagram-${Date.now()}.svg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  return (
    <div className="my-3 rounded-xl border border-border bg-surface overflow-hidden">
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-border bg-sidebar text-[11px] font-mono text-muted">
        <span>svg · drawing</span>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => setShowCode((v) => !v)}
            className="inline-flex items-center gap-1 text-ink/70 hover:text-ink"
          >
            <Eye className="w-3 h-3" /> {showCode ? "Diagram" : "Code"}
          </button>
          {looksValid && (
            <button
              type="button"
              onClick={handleDownloadSvg}
              className="inline-flex items-center gap-1 text-ink/70 hover:text-ink"
            >
              <Download className="w-3 h-3" /> Save SVG
            </button>
          )}
          {onOpenArtifact && (
            <button
              type="button"
              onClick={() => onOpenArtifact("SVG Drawing", "svg", code)}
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
      {!looksValid || showCode ? (
        <pre className="p-3.5 text-[13.5px] font-mono text-ink overflow-x-auto leading-relaxed">
          <code>{code}</code>
        </pre>
      ) : (
        <div
          className="p-4 overflow-x-auto flex justify-center select-none [&>svg]:max-w-full [&>svg]:h-auto"
          dangerouslySetInnerHTML={{ __html: safeSvg }}
        />
      )}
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
  if (lang === "svg" || (lang === "xml" && /<svg[\s>]/i.test(code))) {
    return <SvgDiagramBlock code={code} onOpenArtifact={onOpenArtifact} />;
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
          {onOpenArtifact && (lang === "html" || lang === "svg") && (
            <button
              type="button"
              onClick={() =>
                onOpenArtifact(lang === "svg" ? "SVG Preview" : "HTML Preview", lang, code)
              }
              className="inline-flex items-center gap-1 text-accent hover:text-accent-hover font-medium"
            >
              <Eye className="w-3 h-3" /> Preview
            </button>
          )}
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
      <pre className="p-3.5 text-[13.5px] font-mono text-ink overflow-x-auto leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function ChecklistCheckbox({
  storageKey,
  defaultChecked,
}: {
  storageKey: string;
  defaultChecked: boolean;
}) {
  const [isChecked, setIsChecked] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      return saved !== null ? saved === "true" : defaultChecked;
    } catch {
      return defaultChecked;
    }
  });

  return (
    <input
      type="checkbox"
      checked={isChecked}
      onChange={(e) => {
        const next = e.target.checked;
        setIsChecked(next);
        try {
          localStorage.setItem(storageKey, String(next));
        } catch {
          // ignore storage errors
        }
      }}
      className="absolute left-0 top-1.5 h-4 w-4 cursor-pointer rounded border-border accent-accent"
    />
  );
}

export const MarkdownRenderer = memo(function MarkdownRenderer({
  content,
  onOpenArtifact,
}: {
  content: string;
  onOpenArtifact?: (title: string, lang: string, code: string) => void;
}) {
  const normalizedContent = normalizeMathDelimiters(content);
  let checkboxIdx = 0;
  const contentHash = content.slice(0, 64).replace(/\s+/g, "_");
  return (
    <div className="markdown-body w-full max-w-full overflow-hidden break-words">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={{
          input({ type, checked, ...props }) {
            if (type === "checkbox") {
              const key = `pikachu_chk_${contentHash}_${checkboxIdx++}`;
              return (
                <ChecklistCheckbox
                  storageKey={key}
                  defaultChecked={Boolean(checked)}
                />
              );
            }
            return <input type={type} checked={checked} {...props} />;
          },
          li({ className, children, ...props }) {
            const isTask = typeof className === "string" && className.includes("task-list-item");
            return (
              <li
                className={isTask ? "task-list-item list-none relative pl-6" : className}
                {...props}
              >
                {children}
              </li>
            );
          },
          img({ src, alt }) {
            if (!src) return null;
            return (
              <div className="my-3 inline-block max-w-full rounded-xl border border-border bg-surface/50 overflow-hidden">
                <img
                  src={src}
                  alt={alt || "Generated image"}
                  className="max-w-full max-h-[460px] object-contain block"
                />
                <div className="px-3 py-1.5 border-t border-border flex justify-end bg-subtle/40">
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        let href = src;
                        if (!src.startsWith("data:image/")) {
                          const resp = await fetch(src);
                          const blob = await resp.blob();
                          href = URL.createObjectURL(blob);
                        }
                        const a = document.createElement("a");
                        a.href = href;
                        a.download = `pikachu-image-${Date.now()}.png`;
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                        if (!src.startsWith("data:image/")) {
                          setTimeout(() => URL.revokeObjectURL(href), 2000);
                        }
                      } catch {
                        window.open(src, "_blank", "noopener,noreferrer");
                      }
                    }}
                    className="inline-flex items-center gap-1.5 text-xs text-ink hover:text-accent font-medium"
                  >
                    <Download className="w-3.5 h-3.5" /> Download Image
                  </button>
                </div>
              </div>
            );
          },
          table({ children }) {
            return (
              <div className="w-full max-w-full overflow-x-auto rounded-xl border border-border bg-surface/40 my-3.5">
                <table className="w-full text-[14px] border-collapse m-0">
                  {children}
                </table>
              </div>
            );
          },
          pre({ children }) {
            return (
              <pre className="w-full max-w-full overflow-x-auto rounded-xl border border-border bg-subtle/45 p-3.5 my-3 text-[13.5px] font-mono leading-relaxed">
                {children}
              </pre>
            );
          },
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
                className="px-1.5 py-0.5 rounded bg-subtle border border-border/80 font-mono text-[13.5px] text-ink break-words"
                {...props}
              >
                {children}
              </code>
            );
          },
        }}
      >
        {normalizedContent}
      </ReactMarkdown>
    </div>
  );
});
