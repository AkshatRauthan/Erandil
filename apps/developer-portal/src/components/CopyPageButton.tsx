import { useState } from 'react';
import { Check, ChevronDown, Copy, ExternalLink, Sparkles } from 'lucide-react';

interface CopyPageButtonProps {
  markdown: string;
  onAskAssistant?: () => void;
  openApiUrl?: string;
}

export function CopyPageButton({ markdown, onAskAssistant, openApiUrl }: CopyPageButtonProps) {
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // ignore
    }
  };

  return (
    <div className="relative inline-flex shrink-0">
      <div
        className="inline-flex overflow-hidden rounded-xl border"
        style={{
          borderColor: 'var(--border-default)',
          backgroundColor: 'var(--bg-surface)',
        }}
      >
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex h-8 items-center gap-1.5 px-3 text-xs font-medium transition-colors hover:opacity-80"
          style={{ color: 'var(--text-heading)' }}
        >
          {copied ? (
            <>
              <Check className="h-3.5 w-3.5 text-emerald-600" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3.5 w-3.5" style={{ color: 'var(--text-muted)' }} />
              <span>Copy page</span>
            </>
          )}
        </button>
        <button
          type="button"
          aria-label="More page actions"
          onClick={() => setOpen((v) => !v)}
          className="inline-flex h-8 w-8 items-center justify-center border-l transition-colors hover:opacity-80"
          style={{
            borderColor: 'var(--border-default)',
            color: 'var(--text-muted)',
          }}
        >
          <ChevronDown className="h-3.5 w-3.5" />
        </button>
      </div>

      {open && (
        <div
          className="absolute right-0 top-10 z-30 w-52 rounded-xl border p-1.5 shadow-lg"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
          }}
        >
          <button
            type="button"
            onClick={() => {
              void handleCopy();
              setOpen(false);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:opacity-80"
            style={{ color: 'var(--text-heading)' }}
          >
            <Copy className="h-3.5 w-3.5" style={{ color: 'var(--text-muted)' }} />
            Copy as Markdown
          </button>
          {onAskAssistant && (
            <button
              type="button"
              onClick={() => {
                onAskAssistant();
                setOpen(false);
              }}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:opacity-80"
              style={{ color: 'var(--text-heading)' }}
            >
              <Sparkles className="h-3.5 w-3.5" style={{ color: 'var(--primary)' }} />
              Ask Assistant
            </button>
          )}
          {openApiUrl && (
            <a
              href={openApiUrl}
              target="_blank"
              rel="noreferrer"
              onClick={() => setOpen(false)}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:opacity-80"
              style={{ color: 'var(--text-heading)' }}
            >
              <ExternalLink className="h-3.5 w-3.5" style={{ color: 'var(--text-muted)' }} />
              View OpenAPI Spec
            </a>
          )}
        </div>
      )}
    </div>
  );
}
