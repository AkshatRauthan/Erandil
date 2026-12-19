import { useCallback, useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldCheck,
  Trash2,
  Webhook,
} from 'lucide-react';
import { CodeBlock } from '../components/CodeBlock';
import { computeHmacSha256Hex, devFetch, formatRelativeTime } from '../lib/api';
import type { WebhookDeliveryDto, WebhookDto } from '../types';

const AVAILABLE_EVENTS = [
  'order.filled',
  'order.rejected',
  'position.closed',
  'strategy.signal',
  'rms.breach',
  'webhook.ping',
];

const VERIFY_SNIPPETS: Record<'python' | 'node' | 'rust', string> = {
  python: `import hmac, hashlib

def verify_erandil_signature(secret: str, raw_body: bytes, header_sig: str) -> bool:
    expected = hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header_sig.removeprefix("sha256="))`,
  node: `import crypto from 'node:crypto';

export function verifyErandilSignature(secret, rawBody, headerSig) {
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const provided = headerSig.replace(/^sha256=/, '');
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(provided));
}`,
  rust: `use hmac::{Hmac, Mac};
use sha2::Sha256;

fn verify_signature(secret: &str, raw_body: &[u8], header_sig: &str) -> bool {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).unwrap();
    mac.update(raw_body);
    let expected = hex::encode(mac.finalize().into_bytes());
    expected.eq_ignore_ascii_case(header_sig.trim_start_matches("sha256="))
}`,
};

export function WebhooksPage() {
  const [webhooks, setWebhooks] = useState<WebhookDto[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [deliveries, setDeliveries] = useState<WebhookDeliveryDto[]>([]);
  const [expandedDeliv, setExpandedDeliv] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Create form
  const [name, setName] = useState('');
  const [targetUrl, setTargetUrl] = useState('https://httpbin.org/post');
  const [events, setEvents] = useState<string[]>(['order.filled', 'order.rejected', 'rms.breach']);
  const [creating, setCreating] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // HMAC studio
  const [verifySecret, setVerifySecret] = useState('whsec_demo_secret');
  const [verifyPayload, setVerifyPayload] = useState(
    '{"event":"order.filled","symbol":"BINANCE:BTCUSDT","qty":"0.05","price":"98420.50"}'
  );
  const [verifyInputSig, setVerifyInputSig] = useState('');
  const [computedSig, setComputedSig] = useState('');
  const [snippetLang, setSnippetLang] = useState<'python' | 'node' | 'rust'>('python');

  const loadWebhooks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await devFetch<WebhookDto[]>('/api/v1/developer/webhooks');
      setWebhooks(list);
      if (list.length > 0 && (!selectedId || !list.some((w) => w.id === selectedId))) {
        setSelectedId(list[0].id);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load webhooks');
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  const loadDeliveries = useCallback(async (whId: string) => {
    if (!whId) {
      setDeliveries([]);
      return;
    }
    try {
      const rows = await devFetch<WebhookDeliveryDto[]>(
        `/api/v1/developer/webhooks/${encodeURIComponent(whId)}/deliveries`
      );
      setDeliveries(rows);
    } catch {
      setDeliveries([]);
    }
  }, []);

  useEffect(() => {
    void loadWebhooks();
  }, [loadWebhooks]);

  useEffect(() => {
    void loadDeliveries(selectedId);
  }, [selectedId, loadDeliveries]);

  useEffect(() => {
    let alive = true;
    void computeHmacSha256Hex(verifySecret, verifyPayload).then((hex) => {
      if (alive) setComputedSig(hex);
    });
    return () => {
      alive = false;
    };
  }, [verifySecret, verifyPayload]);

  const toggleEvent = (ev: string) => {
    setEvents((prev) => (prev.includes(ev) ? prev.filter((x) => x !== ev) : [...prev, ev]));
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !targetUrl.trim() || events.length === 0) return;
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const created = await devFetch<WebhookDto>('/api/v1/developer/webhooks', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          target_url: targetUrl.trim(),
          subscribed_events: events,
        }),
      });
      setName('');
      setNotice(`Registered webhook "${created.name}".`);
      setVerifySecret(created.signing_secret);
      setSelectedId(created.id);
      await loadWebhooks();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to create webhook');
    } finally {
      setCreating(false);
    }
  };

  const handlePing = async (wh: WebhookDto) => {
    setNotice(null);
    setError(null);
    try {
      const res = await devFetch<{ http_status: number | null; latency_ms: number; status: string }>(
        `/api/v1/developer/webhooks/${wh.id}/ping`,
        { method: 'POST' }
      );
      setNotice(
        `Pinged ${wh.name}: status=${res.status}, HTTP ${res.http_status ?? 'ERR'} (${res.latency_ms}ms)`
      );
      setSelectedId(wh.id);
      await loadDeliveries(wh.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ping failed');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await devFetch(`/api/v1/developer/webhooks/${id}`, { method: 'DELETE' });
      if (selectedId === id) setSelectedId('');
      await loadWebhooks();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Delete failed');
    }
  };

  const handleRetryDelivery = async (delivId: string) => {
    setError(null);
    try {
      const res = await devFetch<{ http_status: number | null; status: string }>(
        `/api/v1/developer/webhooks/deliveries/${delivId}/retry`,
        { method: 'POST' }
      );
      setNotice(`Retried delivery: status=${res.status}, HTTP ${res.http_status ?? 'ERR'}`);
      await loadDeliveries(selectedId);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Retry failed');
    }
  };

  const copySecret = async (id: string, secret: string) => {
    try {
      await navigator.clipboard.writeText(secret);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // ignore
    }
  };

  const normalizedInput = verifyInputSig.trim().replace(/^sha256=/i, '').toLowerCase();
  const sigMatches = normalizedInput.length > 0 && normalizedInput === computedSig.toLowerCase();

  return (
    <div className="mx-auto max-w-[1380px] space-y-6 p-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#1E2736] pb-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#3B82F6]">
            <Webhook className="h-3.5 w-3.5" />
            Event Delivery &amp; DLQ
          </div>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-[#EAECEF]">
            Webhooks &amp; Dead-Letter Queue
          </h1>
          <p className="mt-1 text-xs text-[#8B96A8]">
            Register signed HTTPS listeners for order fills, RMS breaches, and strategy signals.
            Every payload includes <span className="mono text-[#EAECEF]">X-Erandil-Signature</span>.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadWebhooks()}
          className="inline-flex items-center gap-1.5 rounded-md border border-[#1E2736] bg-[#141B26] px-3 py-1.5 text-xs font-medium text-[#EAECEF] hover:border-[#3B82F6]/60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-[#F23645]/40 bg-[#F23645]/10 px-4 py-2.5 text-xs text-[#F87171]">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-lg border border-[#00C896]/40 bg-[#00C896]/10 px-4 py-2.5 text-xs text-[#00C896]">
          {notice}
        </div>
      )}

      {/* Create Outbound Webhook */}
      <form onSubmit={(e) => void handleCreate(e)} className="dev-card space-y-4 p-5">
        <div className="text-sm font-semibold text-[#EAECEF]">Register Outbound Webhook</div>
        <div className="grid gap-3 md:grid-cols-[240px_1fr_auto]">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Discord Fill Notifier"
            required
            className="h-9 rounded-md border border-[#1E2736] bg-[#080B10] px-3 text-xs text-[#EAECEF] placeholder-[#5D687B] focus:border-[#3B82F6] focus:outline-none"
          />
          <input
            value={targetUrl}
            onChange={(e) => setTargetUrl(e.target.value)}
            placeholder="https://example.com/webhooks/erandil"
            type="url"
            required
            className="h-9 rounded-md border border-[#1E2736] bg-[#080B10] px-3 mono text-xs text-[#EAECEF] placeholder-[#5D687B] focus:border-[#3B82F6] focus:outline-none"
          />
          <button
            type="submit"
            disabled={creating || events.length === 0}
            className="h-9 rounded-md bg-[#3B82F6] px-4 text-xs font-semibold text-white transition-colors hover:bg-[#2563EB] disabled:opacity-50"
          >
            {creating ? 'Registering...' : 'Add Endpoint'}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-medium text-[#8B96A8]">Events:</span>
          {AVAILABLE_EVENTS.map((ev) => {
            const active = events.includes(ev);
            return (
              <button
                key={ev}
                type="button"
                onClick={() => toggleEvent(ev)}
                className={`rounded-full border px-2.5 py-0.5 mono text-[10.5px] transition-colors ${
                  active
                    ? 'border-[#3B82F6]/60 bg-[#3B82F6]/15 text-[#93C5FD]'
                    : 'border-[#1E2736] bg-[#0A0F17] text-[#8B96A8] hover:text-[#EAECEF]'
                }`}
              >
                {ev}
              </button>
            );
          })}
        </div>
      </form>

      {/* Endpoints + Deliveries Split */}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wider text-[#8B96A8]">
            Registered Endpoints ({webhooks.length})
          </div>
          {webhooks.length === 0 ? (
            <div className="dev-card p-6 text-center text-xs text-[#8B96A8]">
              No outbound webhooks registered yet. Create one above to receive signed events.
            </div>
          ) : (
            webhooks.map((wh) => {
              const selected = wh.id === selectedId;
              return (
                <div
                  key={wh.id}
                  onClick={() => setSelectedId(wh.id)}
                  className={`cursor-pointer rounded-lg border p-4 transition-colors ${
                    selected
                      ? 'border-[#3B82F6]/60 bg-[#111827]'
                      : 'border-[#1E2736] bg-[#0E131B] hover:border-[#2C384E]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-semibold text-[#EAECEF]">
                          {wh.name}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            wh.is_active
                              ? 'bg-[#00C896]/15 text-[#00C896]'
                              : 'bg-[#F23645]/15 text-[#F87171]'
                          }`}
                        >
                          {wh.is_active ? 'ACTIVE' : 'PAUSED'}
                        </span>
                      </div>
                      <div className="mt-1 truncate mono text-[11px] text-[#8B96A8]">
                        {wh.target_url}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        title="Send test ping"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handlePing(wh);
                        }}
                        className="inline-flex items-center gap-1 rounded border border-[#1E2736] bg-[#141B26] px-2 py-1 text-[10.5px] text-[#EAECEF] hover:border-[#3B82F6]/60"
                      >
                        <Send className="h-3 w-3" />
                        Ping
                      </button>
                      <button
                        type="button"
                        title="Delete webhook"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDelete(wh.id);
                        }}
                        className="rounded border border-[#1E2736] p-1 text-[#8B96A8] hover:border-[#F23645]/50 hover:text-[#F87171]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="mt-3 flex flex-wrap gap-1">
                    {wh.subscribed_events.map((ev) => (
                      <span
                        key={ev}
                        className="rounded bg-[#0A0F17] px-1.5 py-0.5 mono text-[10px] text-[#8B96A8]"
                      >
                        {ev}
                      </span>
                    ))}
                  </div>

                  <div className="mt-3 flex items-center justify-between border-t border-[#1E2736] pt-2.5 text-[10.5px] text-[#8B96A8]">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void copySecret(wh.id, wh.signing_secret);
                      }}
                      className="inline-flex items-center gap-1 mono hover:text-[#EAECEF]"
                    >
                      {copiedId === wh.id ? (
                        <Check className="h-3 w-3 text-[#00C896]" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      {wh.signing_secret.slice(0, 14)}...
                    </button>
                    <span className="mono">
                      Failures: {wh.consecutive_failures} · Last: {formatRelativeTime(wh.last_delivery_at)}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Delivery Log */}
        <div className="min-w-0 space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#8B96A8]">
              Delivery Log ({deliveries.length})
            </div>
            {selectedId && (
              <button
                type="button"
                onClick={() => void loadDeliveries(selectedId)}
                className="text-[11px] text-[#3B82F6] hover:underline"
              >
                Reload log
              </button>
            )}
          </div>
          <div className="dev-card overflow-hidden">
            {deliveries.length === 0 ? (
              <div className="p-8 text-center text-xs text-[#8B96A8]">
                {selectedId
                  ? 'No deliveries recorded for this endpoint yet. Click Ping to dispatch a signed event.'
                  : 'Select a webhook endpoint to inspect deliveries and retry failed payloads.'}
              </div>
            ) : (
              <div className="table-wrapper" role="region" aria-label="Webhook delivery log" tabIndex={0}>
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#1E2736] bg-[#0A0F17] text-[10.5px] uppercase tracking-wider text-[#8B96A8]">
                      <th className="w-8 px-3 py-2.5" />
                      <th className="px-3 py-2.5">Event</th>
                      <th className="px-3 py-2.5">Status</th>
                      <th className="px-3 py-2.5">HTTP</th>
                      <th className="px-3 py-2.5">Latency</th>
                      <th className="px-3 py-2.5">Time</th>
                      <th className="px-3 py-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1E2736]">
                    {deliveries.map((d) => {
                      const open = expandedDeliv === d.id;
                      const ok = d.status === 'DELIVERED' || (d.http_status !== null && d.http_status < 300);
                      return (
                        <tr key={d.id} className="bg-[#0E131B] align-top">
                          <td className="px-3 py-2.5">
                            <button
                              type="button"
                              aria-label="Toggle payload"
                              onClick={() => setExpandedDeliv(open ? null : d.id)}
                              className="text-[#8B96A8] hover:text-[#EAECEF]"
                            >
                              {open ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                              )}
                            </button>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="mono text-[11px] text-[#EAECEF]">{d.event_type}</div>
                            {open && (
                              <pre className="mt-2 max-w-md overflow-x-auto rounded border border-[#1E2736] bg-[#080B10] p-2 mono text-[10.5px] text-[#94A3B8]">
                                {JSON.stringify(d.payload_json, null, 2)}
                              </pre>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            <span
                              className={`rounded px-1.5 py-0.5 mono text-[10px] font-bold ${
                                ok
                                  ? 'bg-[#00C896]/15 text-[#00C896]'
                                  : 'bg-[#F23645]/15 text-[#F87171]'
                              }`}
                            >
                              {d.status}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 mono text-[11px] text-[#EAECEF]">
                            {d.http_status ?? '—'}
                          </td>
                          <td className="px-3 py-2.5 mono text-[11px] text-[#8B96A8]">
                            {d.response_time_ms !== null ? `${d.response_time_ms}ms` : '—'}
                          </td>
                          <td className="px-3 py-2.5 mono text-[11px] text-[#8B96A8]">
                            {formatRelativeTime(d.created_at)}
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            <button
                              type="button"
                              onClick={() => void handleRetryDelivery(d.id)}
                              className="inline-flex items-center gap-1 rounded border border-[#1E2736] bg-[#141B26] px-2 py-1 text-[10.5px] text-[#EAECEF] hover:border-[#F5B700]/60"
                            >
                              <RotateCcw className="h-3 w-3" />
                              Retry
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* HMAC-SHA256 Verification Studio */}
      <section className="dev-card space-y-5 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-[#F5B700]" />
            <h2 className="text-sm font-bold text-[#EAECEF]">HMAC-SHA256 Verification</h2>
          </div>
          <div className="flex items-center gap-1 rounded-md border border-[#1E2736] bg-[#0A0F17] p-0.5">
            {(['python', 'node', 'rust'] as const).map((lang) => (
              <button
                key={lang}
                type="button"
                onClick={() => setSnippetLang(lang)}
                className={`rounded px-2.5 py-1 text-[11px] font-medium capitalize transition-colors ${
                  snippetLang === lang
                    ? 'bg-[#1E2736] text-[#EAECEF]'
                    : 'text-[#8B96A8] hover:text-[#EAECEF]'
                }`}
              >
                {lang}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-5 lg:grid-cols-2">
          <div className="min-w-0 space-y-3 text-xs">
            <div className="space-y-1">
              <label className="font-medium text-[#8B96A8]">Signing Secret</label>
              <input
                value={verifySecret}
                onChange={(e) => setVerifySecret(e.target.value)}
                className="h-9 w-full rounded-md border border-[#1E2736] bg-[#080B10] px-3 mono text-[11.5px] text-[#EAECEF] focus:border-[#3B82F6] focus:outline-none"
              />
            </div>
            <div className="space-y-1">
              <label className="font-medium text-[#8B96A8]">Raw Request Body</label>
              <textarea
                rows={3}
                value={verifyPayload}
                onChange={(e) => setVerifyPayload(e.target.value)}
                className="w-full rounded-md border border-[#1E2736] bg-[#080B10] p-2.5 mono text-[11px] text-[#EAECEF] focus:border-[#3B82F6] focus:outline-none"
              />
            </div>
            <div className="space-y-1">
              <label className="font-medium text-[#8B96A8]">
                Expected Digest (<span className="mono">crypto.subtle</span>)
              </label>
              <div className="flex items-center justify-between gap-2 rounded-md border border-[#1E2736] bg-[#0A0F17] px-3 py-2 mono text-[11px] text-[#F5B700]">
                <span className="truncate">sha256={computedSig}</span>
                <button
                  type="button"
                  onClick={() => setVerifyInputSig(`sha256=${computedSig}`)}
                  className="shrink-0 rounded bg-[#141B26] px-2 py-0.5 text-[10px] text-[#EAECEF] hover:bg-[#1E2736]"
                >
                  Paste
                </button>
              </div>
            </div>
            <div className="space-y-1">
              <label className="font-medium text-[#8B96A8]">Compare Header Signature</label>
              <input
                value={verifyInputSig}
                onChange={(e) => setVerifyInputSig(e.target.value)}
                placeholder="Paste X-Erandil-Signature header to verify..."
                className="h-9 w-full rounded-md border border-[#1E2736] bg-[#080B10] px-3 mono text-[11px] text-[#EAECEF] placeholder-[#5D687B] focus:border-[#3B82F6] focus:outline-none"
              />
              {verifyInputSig.trim() && (
                <div
                  className={`text-[11px] font-semibold ${
                    sigMatches ? 'text-[#00C896]' : 'text-[#F87171]'
                  }`}
                >
                  {sigMatches
                    ? 'Signature verified — payload is authentic.'
                    : 'Mismatch — secret or raw body differs from header digest.'}
                </div>
              )}
            </div>
          </div>

          <CodeBlock
            title={`Verify in ${snippetLang.toUpperCase()}`}
            language={snippetLang}
            code={VERIFY_SNIPPETS[snippetLang]}
            showLineNumbers
          />
        </div>
      </section>
    </div>
  );
}
