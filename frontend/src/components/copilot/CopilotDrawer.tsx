import { useState } from 'react';
import { Bot, Send, Sparkles, X } from 'lucide-react';
import { api } from '../../api/client';

interface CopilotDrawerProps {
  open: boolean;
  onClose: () => void;
  segment: string;
}

interface ChatMsg {
  role: 'user' | 'assistant';
  text: string;
  tools?: string[];
}

const STARTER_CHIPS = [
  'What is my Cost of Mistakes this month?',
  'Compare my win rate by hour of day',
  'Audit my Kelly sizing efficiency',
];

export function CopilotDrawer({ open, onClose, segment }: CopilotDrawerProps) {
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState<ChatMsg[]>([]);

  if (!open) return null;

  const segKey =
    segment === 'FNO' ? 'FNO_IN' : segment === 'CRYPTO' ? 'CRYPTO' : 'EQUITY_IN';

  const sendQuery = async (prompt: string) => {
    const trimmed = prompt.trim();
    if (!trimmed || loading) return;
    setMessages((prev) => [...prev, { role: 'user', text: trimmed }]);
    setInput('');
    setLoading(true);
    try {
      const res = await api.copilotChat(trimmed, segKey, 30);
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', text: res.reply_markdown, tools: res.tools_called },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          text: err instanceof Error ? err.message : 'Copilot query failed',
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-y-0 right-0 z-50 flex w-[420px] max-w-full flex-col border-l border-[#1E2433] bg-[#0B0E14] shadow-2xl">
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-[#1E2433] bg-[#12161F] px-4">
        <div className="flex items-center gap-2">
          <Bot className="h-4 w-4 text-[#3B82F6]" />
          <span className="text-xs font-semibold text-[#EAECEF]">
            Ask Your Ledger · Erandil Copilot
          </span>
          <span className="rounded bg-[#171C28] px-1.5 py-0.5 mono text-[10px] text-[#848E9C]">
            {segKey}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-[#848E9C] hover:bg-[#171C28] hover:text-[#EAECEF]"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-3 overflow-y-auto p-4 text-xs">
        {messages.length === 0 && (
          <div className="space-y-3">
            <p className="text-[#848E9C]">
              Every metric is computed deterministically in Rust from your ledger and journal.
            </p>
            <div className="flex flex-col gap-2">
              {STARTER_CHIPS.map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => void sendQuery(chip)}
                  className="flex items-center gap-2 rounded border border-[#1E2433] bg-[#12161F] px-3 py-2 text-left text-xs text-[#EAECEF] hover:border-[#3B82F6]/50 hover:bg-[#171C28]"
                >
                  <Sparkles className="h-3.5 w-3.5 shrink-0 text-[#3B82F6]" />
                  <span>{chip}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m, idx) => (
          <div
            key={idx}
            className={`rounded-md border p-3 ${
              m.role === 'user'
                ? 'ml-8 border-[#3B82F6]/40 bg-[#3B82F6]/10 text-[#EAECEF]'
                : 'mr-4 border-[#1E2433] bg-[#12161F] text-[#EAECEF]'
            }`}
          >
            {m.tools && m.tools.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-1">
                {m.tools.map((t) => (
                  <span
                    key={t}
                    className="rounded bg-[#0B0E14] px-1.5 py-0.5 mono text-[10px] text-[#3B82F6]"
                  >
                    Queried: {t}
                  </span>
                ))}
              </div>
            )}
            <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed">
              {m.text}
            </pre>
          </div>
        ))}

        {loading && (
          <div className="rounded border border-[#1E2433] bg-[#12161F] p-3 text-[#848E9C]">
            Querying Rust ledger tools...
          </div>
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendQuery(input);
        }}
        className="flex shrink-0 items-center gap-2 border-t border-[#1E2433] bg-[#12161F] p-3"
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask about mistakes, Kelly sizing, or hourly edge..."
          className="h-8 flex-1 rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 text-xs text-[#EAECEF] placeholder-[#848E9C] focus:border-[#3B82F6] focus:outline-none"
        />
        <button
          type="submit"
          disabled={loading || !input.trim()}
          className="flex h-8 items-center gap-1 rounded bg-[#3B82F6] px-3 text-xs font-semibold text-white hover:bg-[#2563EB] disabled:opacity-50"
        >
          <Send className="h-3.5 w-3.5" />
        </button>
      </form>
    </div>
  );
}
