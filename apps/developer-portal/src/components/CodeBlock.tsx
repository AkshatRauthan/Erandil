import { useState } from 'react';
import { Check, Copy } from 'lucide-react';

interface CodeBlockProps {
  code: string;
  title?: string;
  language?: string;
  maxHeightClass?: string;
  showLineNumbers?: boolean;
}

export function CodeBlock({
  code,
  title,
  language,
  maxHeightClass = 'max-h-96',
  showLineNumbers = false,
}: CodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Fallback no-op
    }
  };

  const lines = code.split('\n');

  return (
    <div className="overflow-hidden rounded-lg border border-[#1E2736] bg-[#080C12]">
      <div className="flex h-8 items-center justify-between gap-2 border-b border-[#1E2736] bg-[#0E131B] px-3">
        <div className="flex min-w-0 items-center gap-2">
          {title && <span className="truncate text-[11px] font-medium text-[#EAECEF]">{title}</span>}
          {language && (
            <span className="shrink-0 rounded bg-[#141B26] px-1.5 py-0.5 mono text-[10px] uppercase tracking-wider text-[#8B96A8]">
              {language}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] text-[#8B96A8] transition-colors hover:bg-[#141B26] hover:text-[#EAECEF]"
        >
          {copied ? (
            <>
              <Check className="h-3 w-3 text-[#00C896]" />
              <span className="text-[#00C896]">Copied</span>
            </>
          ) : (
            <>
              <Copy className="h-3 w-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <div className={`overflow-auto p-3 ${maxHeightClass}`}>
        <pre className="mono text-[11.5px] leading-relaxed text-[#D6DCE5]">
          {showLineNumbers
            ? lines.map((line, i) => (
                <div key={i} className="flex gap-3">
                  <span className="w-6 shrink-0 select-none text-right text-[#4B5668]">
                    {i + 1}
                  </span>
                  <span className="flex-1 whitespace-pre">{line || ' '}</span>
                </div>
              ))
            : code}
        </pre>
      </div>
    </div>
  );
}
