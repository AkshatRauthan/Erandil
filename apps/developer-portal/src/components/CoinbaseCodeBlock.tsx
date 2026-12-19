import { useState, type ReactNode } from 'react';
import { Check, ChevronDown, Copy, Sparkles } from 'lucide-react';

export interface CodeTab {
  id: string;
  label: string;
  language: string;
  code: string;
}

interface CoinbaseCodeBlockProps {
  title?: string;
  language?: string;
  code?: string;
  tabs?: CodeTab[];
  selectedTabId?: string;
  onSelectTab?: (id: string) => void;
  languageDropdown?: {
    value: string;
    options: Array<{ value: string; label: string }>;
    onChange: (value: string) => void;
  };
  maxHeightClass?: string;
  onAskAssistant?: (snippet: string) => void;
  compact?: boolean;
}

function highlightLine(line: string, lang: string): ReactNode[] {
  const l = lang.toLowerCase();
  const trimmed = line.trimStart();

  // Whole-line comments
  if (
    ((l === 'python' || l === 'py' || l === 'bash' || l === 'curl' || l === 'sh') &&
      trimmed.startsWith('#')) ||
    ((l === 'typescript' || l === 'ts' || l === 'javascript' || l === 'js' || l === 'rust' || l === 'pinescript') &&
      trimmed.startsWith('//'))
  ) {
    return [<span key="cmt" className="tok-cmt">{line}</span>];
  }

  // JSON highlighting
  if (l === 'json') {
    const out: ReactNode[] = [];
    const regex = /("(?:\\.|[^"\\])*")(\s*:)?|(\b(?:true|false|null)\b)|(-?\d+(?:\.\d+)?)/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(line)) !== null) {
      if (m.index > last) out.push(line.slice(last, m.index));
      if (m[1]) {
        out.push(
          <span key={m.index} className={m[2] ? 'tok-key' : 'tok-str'}>
            {m[1]}
          </span>
        );
        if (m[2]) out.push(m[2]);
      } else if (m[3]) {
        out.push(<span key={m.index} className="tok-kw">{m[3]}</span>);
      } else if (m[4]) {
        out.push(<span key={m.index} className="tok-num">{m[4]}</span>);
      }
      last = regex.lastIndex;
    }
    if (last < line.length) out.push(line.slice(last));
    return out;
  }

  // Bash / cURL highlighting
  if (l === 'bash' || l === 'curl' || l === 'sh') {
    const out: ReactNode[] = [];
    const regex = /(--[a-zA-Z0-9-]+|-[A-Za-z]\b)|('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")|(\b(?:curl|POST|GET|PUT|PATCH|DELETE|pip|npm|cd|export)\b)/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(line)) !== null) {
      if (m.index > last) out.push(line.slice(last, m.index));
      if (m[1]) out.push(<span key={m.index} className="tok-flag">{m[1]}</span>);
      else if (m[2]) out.push(<span key={m.index} className="tok-str">{m[2]}</span>);
      else if (m[3]) out.push(<span key={m.index} className="tok-kw">{m[3]}</span>);
      last = regex.lastIndex;
    }
    if (last < line.length) out.push(line.slice(last));
    return out;
  }

  // Generic code highlighting (Python, TS, JS, Rust, PineScript)
  const out: ReactNode[] = [];
  const regex =
    /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|(\b(?:import|from|export|const|let|var|async|await|def|class|return|if|elif|else|for|in|with|as|fn|pub|use|mut|true|false|True|False|None|null|new|try|catch)\b)|(\b\d+(?:\.\d+)?\b)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(line)) !== null) {
    if (m.index > last) out.push(line.slice(last, m.index));
    if (m[1]) out.push(<span key={m.index} className="tok-str">{m[1]}</span>);
    else if (m[2]) out.push(<span key={m.index} className="tok-kw">{m[2]}</span>);
    else if (m[3]) out.push(<span key={m.index} className="tok-num">{m[3]}</span>);
    last = regex.lastIndex;
  }
  if (last < line.length) out.push(line.slice(last));
  return out;
}

export function CoinbaseCodeBlock({
  title,
  language = 'text',
  code = '',
  tabs,
  selectedTabId,
  onSelectTab,
  languageDropdown,
  maxHeightClass = 'max-h-[420px]',
  onAskAssistant,
  compact = false,
}: CoinbaseCodeBlockProps) {
  const [internalTab, setInternalTab] = useState(tabs?.[0]?.id ?? '');
  const [copied, setCopied] = useState(false);

  const activeTab = tabs?.find((t) => t.id === (selectedTabId ?? internalTab)) ?? tabs?.[0];
  const displayCode = activeTab ? activeTab.code : code;
  const displayLang = activeTab ? activeTab.language : language;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(displayCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };

  const lines = displayCode.split('\n');

  return (
    <div
      className="rounded-2xl border p-0.5"
      style={{
        backgroundColor: 'var(--code-frame)',
        borderColor: 'var(--border-code)',
      }}
    >
      {/* Header Bar */}
      <div className="flex min-h-[38px] items-center justify-between gap-2 px-3 py-1">
        <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
          {tabs && tabs.length > 0 ? (
            tabs.map((tab) => {
              const active = activeTab?.id === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setInternalTab(tab.id);
                    onSelectTab?.(tab.id);
                  }}
                  className={`relative shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                    active ? 'font-semibold' : 'opacity-65 hover:opacity-100'
                  }`}
                  style={{
                    color: active ? 'var(--primary)' : 'var(--text-secondary)',
                    backgroundColor: active ? 'var(--bg-active-nav)' : 'transparent',
                  }}
                >
                  {tab.label}
                </button>
              );
            })
          ) : (
            <span
              className="truncate text-xs font-medium"
              style={{ color: 'var(--text-heading)' }}
            >
              {title || displayLang.toUpperCase()}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {languageDropdown && (
            <div className="relative flex items-center">
              <select
                aria-label="Select code language"
                value={languageDropdown.value}
                onChange={(e) => languageDropdown.onChange(e.target.value)}
                className="cdp-select rounded-lg border py-1 pl-2.5 pr-6 text-xs font-medium focus:outline-none"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-heading)',
                }}
              >
                {languageDropdown.options.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              <ChevronDown
                className="pointer-events-none absolute right-1.5 h-3.5 w-3.5"
                style={{ color: 'var(--text-muted)' }}
              />
            </div>
          )}

          <button
            type="button"
            onClick={() => void handleCopy()}
            title="Copy code"
            aria-label="Copy code"
            className="inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors hover:opacity-100"
            style={{ color: copied ? '#16a34a' : 'var(--text-muted)' }}
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          </button>

          {onAskAssistant && (
            <button
              type="button"
              onClick={() => onAskAssistant(displayCode)}
              title="Ask Assistant about this snippet"
              aria-label="Ask Assistant about this snippet"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors hover:opacity-100"
              style={{ color: 'var(--text-muted)' }}
            >
              <Sparkles className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Inner Code Surface */}
      <div
        className={`overflow-auto rounded-[14px] border px-4 py-3 ${maxHeightClass}`}
        style={{
          backgroundColor: 'var(--code-bg)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        <pre
          className={`mono whitespace-pre ${compact ? 'text-[12px] leading-[1.45]' : 'text-[13px] leading-6'}`}
          style={{ color: 'var(--code-text)' }}
        >
          {lines.map((line, i) => (
            <div key={i}>{highlightLine(line, displayLang)}</div>
          ))}
        </pre>
      </div>
    </div>
  );
}
