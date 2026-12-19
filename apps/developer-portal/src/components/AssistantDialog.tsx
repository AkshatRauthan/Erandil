import { useEffect, useRef, useState } from 'react';
import { ArrowUp, Bot, Sparkles, X } from 'lucide-react';
import type { PortalRoute } from '../types';

interface AssistantDialogProps {
  open: boolean;
  initialPrompt?: string;
  onClose: () => void;
  onNavigate?: (route: PortalRoute, targetId?: string) => void;
}

interface Message {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  link?: { label: string; route: PortalRoute; targetId?: string };
}

const SUGGESTIONS = [
  'How do I authenticate with X-Api-Key?',
  'How does order idempotency work?',
  'What are NSE/NFO statutory fees and MIS square-off?',
  'How do I subscribe to live WebSocket ticks?',
  'How do I verify webhook HMAC-SHA256 signatures?',
];

function answerQuery(q: string): {
  text: string;
  link?: { label: string; route: PortalRoute; targetId?: string };
} {
  const s = q.toLowerCase();
  if (s.includes('auth') || s.includes('jwt') || s.includes('api key') || s.includes('x-api-key') || s.includes('rbac') || s.includes('scope')) {
    return {
      text: 'Authenticate REST calls with either `Authorization: Bearer <jwt>` or a scoped `X-Api-Key: er_live_...` header generated in Dev portal → Apps & API Keys. Keys enforce RBAC scopes (`read:market`, `read:portfolio`, `trade:equity`, `trade:fno`, `trade:crypto`), segment restrictions, optional CIDR allowlists, and Redis token-bucket rate limits.',
      link: { label: 'Read Authentication & RBAC guide →', route: 'docs', targetId: 'authentication' },
    };
  }
  if (s.includes('idempoten')) {
    return {
      text: 'Attach `X-Idempotency-Key: <uuid>` on `POST /api/v1/orders` and other mutating requests. Erandil caches the execution result per key in Redis/PostgreSQL: duplicate retries return the cached response with `X-Idempotency-Replayed: true`, while concurrent in-flight duplicates receive HTTP `409 IDEMPOTENCY_IN_FLIGHT`.',
      link: { label: 'Read Idempotency guide →', route: 'docs', targetId: 'idempotency' },
    };
  }
  if (s.includes('fee') || s.includes('stt') || s.includes('gst') || s.includes('square') || s.includes('15:15') || s.includes('brokerage') || s.includes('funding')) {
    return {
      text: 'India Equity/NFO charges ₹20 flat or 0.03% brokerage, STT (0.1% delivery, 0.025% intraday sell, 0.0625% options sell, 0.0125% futures sell), SEBI ₹10/Cr, 18% GST, and Stamp Duty — with automatic MIS square-off at 15:15 IST. US Equities use $0 paper commission on IEX L1 quotes (SEC/TAF modeled on sells). Crypto Spot uses 0.10%/0.10%, USDT-M Perps use 0.02% maker / 0.05% taker with 8h UTC funding (00:00, 08:00, 16:00).',
      link: { label: 'Read Market Segments & Fees →', route: 'docs', targetId: 'segments-fees' },
    };
  }
  if (s.includes('websocket') || s.includes('stream') || s.includes('tick') || s.includes('ws')) {
    return {
      text: 'Connect to `ws://localhost:8080/ws/v1/stream?api_key=<your_key>`, then send `{"op":"subscribe","channels":["ticks.BINANCE:BTCUSDT","orders.*","strategies.*"]}`. Send `{"op":"ping"}` to measure RTT; the server responds with `welcome`, `subscribed`, `pong`, and live JSON frames.',
      link: { label: 'Open WebSocket Inspector →', route: 'streams' },
    };
  }
  if (s.includes('webhook') || s.includes('hmac') || s.includes('signature') || s.includes('tradingview') || s.includes('pine')) {
    return {
      text: 'Outbound webhooks sign every raw request body with HMAC-SHA256 in the `X-Erandil-Signature` header (`sha256=<hex>`). Failed deliveries enter the DLQ for 1-click retry. For TradingView alerts, mint a token in Dev portal → TradingView Bridge and point PineScript alerts to `POST /api/v1/webhooks/inbound/{token}`.',
      link: { label: 'Read Webhooks & HMAC guide →', route: 'docs', targetId: 'webhooks-hmac' },
    };
  }
  if (s.includes('rate') || s.includes('429') || s.includes('error') || s.includes('rms') || s.includes('kill')) {
    return {
      text: 'Each API key is guarded by a Redis token bucket (`rate_limit_per_min`). Exceeding it returns HTTP `429` with `Retry-After` (automatically retried by `@erandil/sdk`). Pre-trade RMS rejects return `403 KillSwitchLocked`, `422 PriceBandBreach`, or `422 FatFingerNotional`; stale quotes return `503 StaleFeed`.',
      link: { label: 'Read Rate Limits & Errors →', route: 'docs', targetId: 'rate-limits-errors' },
    };
  }
  if (s.includes('sdk') || s.includes('python') || s.includes('typescript')) {
    return {
      text: 'Erandil ships two official workspace SDKs: `erandil-py` (`AsyncErandilClient`, `ErandilClient`, `ErandilStream`, `Strategy`) and `@erandil/sdk` (`ErandilClient`, `ErandilStream`). Both handle `X-Idempotency-Key` headers and WebSocket reconnect backoff automatically.',
      link: { label: 'Open SDKs documentation →', route: 'sdks' },
    };
  }
  return {
    text: 'I can help with Erandil authentication (`X-Api-Key` / JWT), RBAC scopes, order execution & L2 slippage previews, idempotency, rate limits, RMS kill-switches, WebSocket streams (`/ws/v1/stream`), outbound/inbound webhooks, TradingView PineScript bridges, statutory fee schedules, and the Python/TypeScript SDKs.',
    link: { label: 'Start with Quickstart →', route: 'docs', targetId: 'quickstart' },
  };
}

export function AssistantDialog({ open, initialPrompt, onClose, onNavigate }: AssistantDialogProps) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const seqRef = useRef(0);
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<Message[]>([]);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
      if (initialPrompt && initialPrompt.trim()) {
        const q = initialPrompt.trim();
        const ans = answerQuery(q);
        setMessages((prev) => [
          ...prev,
          { id: ++seqRef.current, role: 'user', text: q },
          { id: ++seqRef.current, role: 'assistant', text: ans.text, link: ans.link },
        ]);
      }
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open, initialPrompt]);

  const ask = (q: string) => {
    const clean = q.trim();
    if (!clean) return;
    const ans = answerQuery(clean);
    setMessages((prev) => [
      ...prev,
      { id: ++seqRef.current, role: 'user', text: clean },
      { id: ++seqRef.current, role: 'assistant', text: ans.text, link: ans.link },
    ]);
    setInput('');
  };

  return (
    <dialog
      ref={ref}
      aria-label="Ask Erandil Assistant"
      onClose={onClose}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div
        className="flex max-h-[80vh] flex-col overflow-hidden rounded-2xl border shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
        }}
      >
        {/* Header */}
        <div
          className="flex items-center justify-between border-b px-5 py-3.5"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="flex items-center gap-2">
            <div
              className="flex h-7 w-7 items-center justify-center rounded-lg"
              style={{ backgroundColor: 'var(--bg-active-nav)', color: 'var(--primary)' }}
            >
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <div className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                Erandil Docs Assistant
              </div>
              <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Answers grounded in Erandil REST, WS, RMS, and fee specifications
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => ref.current?.close()}
            aria-label="Close assistant"
            className="rounded-lg p-1.5 transition-colors hover:opacity-75"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Messages */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {messages.length === 0 ? (
            <div className="space-y-3">
              <div className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
                Suggested questions
              </div>
              <div className="flex flex-wrap gap-2">
                {SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => ask(s)}
                    className="rounded-xl border px-3 py-2 text-left text-xs transition-colors hover:opacity-85"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-hairline)',
                      color: 'var(--text-heading)',
                    }}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((m) => (
              <div
                key={m.id}
                className={`flex gap-2.5 ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                {m.role === 'assistant' && (
                  <div
                    className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full"
                    style={{ backgroundColor: 'var(--bg-active-nav)', color: 'var(--primary)' }}
                  >
                    <Bot className="h-3.5 w-3.5" />
                  </div>
                )}
                <div
                  className="max-w-[85%] rounded-2xl px-4 py-2.5 text-[13px] leading-relaxed"
                  style={{
                    backgroundColor:
                      m.role === 'user' ? 'var(--primary-cta)' : 'var(--bg-subtle)',
                    color: m.role === 'user' ? '#ffffff' : 'var(--text-heading)',
                  }}
                >
                  <div>{m.text}</div>
                  {m.link && onNavigate && (
                    <button
                      type="button"
                      onClick={() => {
                        onNavigate(m.link!.route, m.link!.targetId);
                        ref.current?.close();
                      }}
                      className="mt-2 inline-block text-xs font-semibold hover:underline"
                      style={{ color: 'var(--primary)' }}
                    >
                      {m.link.label}
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Input */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            ask(input);
          }}
          className="border-t p-3"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div
            className="flex items-center gap-2 rounded-full border py-1.5 pl-4 pr-1.5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
            }}
          >
            <input
              autoFocus
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Ask a question about Erandil APIs..."
              className="flex-1 bg-transparent text-sm focus:outline-none"
              style={{ color: 'var(--text-primary)' }}
            />
            <button
              type="submit"
              aria-label="Send question"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white transition-opacity hover:opacity-90"
              style={{ backgroundColor: 'var(--primary-cta)' }}
            >
              <ArrowUp className="h-4 w-4" />
            </button>
          </div>
        </form>
      </div>
    </dialog>
  );
}
