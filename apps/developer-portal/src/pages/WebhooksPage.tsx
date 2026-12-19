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
} from 'lucide-react';
import { CoinbaseCodeBlock } from '../components/CoinbaseCodeBlock';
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

const VERIFY_TABS = [
  {
    id: 'python',
    label: 'verify.py',
    language: 'python',
    code: `import hmac, hashlib

def verify_erandil_signature(secret: str, raw_body: bytes, header_sig: str) -> bool:
    expected = hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header_sig.removeprefix("sha256="))`,
  },
  {
    id: 'node',
    label: 'verify.ts',
    language: 'typescript',
    code: `import crypto from 'node:crypto';

export function verifyErandilSignature(secret: string, rawBody: Buffer, headerSig: string) {
  const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
  const provided = headerSig.replace(/^sha256=/, '');
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(provided));
}`,
  },
  {
    id: 'rust',
    label: 'verify.rs',
    language: 'rust',
    code: `use hmac::{Hmac, Mac};
use sha2::Sha256;

fn verify_signature(secret: &str, raw_body: &[u8], header_sig: &str) -> bool {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).unwrap();
    mac.update(raw_body);
    let expected = hex::encode(mac.finalize().into_bytes());
    expected.eq_ignore_ascii_case(header_sig.trim_start_matches("sha256="))
}`,
  },
];

export function WebhooksPage() {
  const [webhooks, setWebhooks] = useState<WebhookDto[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [deliveries, setDeliveries] = useState<WebhookDeliveryDto[]>([]);
  const [expandedDeliv, setExpandedDeliv] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [targetUrl, setTargetUrl] = useState('https://httpbin.org/post');
  const [events, setEvents] = useState<string[]>(['order.filled', 'order.rejected', 'rms.breach']);
  const [creating, setCreating] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [verifySecret, setVerifySecret] = useState('whsec_demo_secret');
  const [verifyPayload, setVerifyPayload] = useState(
    '{"event":"order.filled","symbol":"BINANCE:BTCUSDT","qty":"0.05","price":"98420.50"}'
  );
  const [verifyInputSig, setVerifyInputSig] = useState('');
  const [computedSig, setComputedSig] = useState('');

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
    <div className="mx-auto max-w-[1180px] space-y-6 px-6 py-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b pb-5" style={{ borderColor: 'var(--border-hairline)' }}>
        <div className="space-y-1">
          <div className="text-xs font-semibold" style={{ color: 'var(--primary)' }}>
            DEV PORTAL · EVENT DELIVERY
          </div>
          <h1 className="text-2xl font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            Webhooks &amp; Dead-Letter Queue
          </h1>
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            Register signed HTTPS listeners. Every payload includes{' '}
            <span className="inline-code">X-Erandil-Signature</span>.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadWebhooks()}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl border px-3.5 text-xs font-semibold"
          style={{
            backgroundColor: 'var(--bg-surface)',
            borderColor: 'var(--border-default)',
            color: 'var(--text-primary)',
          }}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div
          className="rounded-2xl border px-4 py-3 text-xs"
          style={{
            backgroundColor: 'var(--bg-callout-danger)',
            borderColor: 'var(--border-callout-danger)',
            color: 'var(--text-callout-danger)',
          }}
        >
          {error}
        </div>
      )}
      {notice && (
        <div
          className="rounded-2xl border px-4 py-3 text-xs"
          style={{
            backgroundColor: 'var(--bg-callout-success)',
            borderColor: 'var(--border-callout-success)',
            color: 'var(--text-callout-success)',
          }}
        >
          {notice}
        </div>
      )}

      {/* Register Form */}
      <form
        onSubmit={(e) => void handleCreate(e)}
        className="space-y-4 rounded-2xl border p-5"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
        }}
      >
        <div className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
          Register Outbound Webhook
        </div>
        <div className="grid gap-3 md:grid-cols-[240px_1fr_auto]">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Discord Fill Notifier"
            required
            className="h-9 rounded-xl border px-3 text-xs focus:outline-none"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          />
          <input
            value={targetUrl}
            onChange={(e) => setTargetUrl(e.target.value)}
            placeholder="https://example.com/webhooks/erandil"
            type="url"
            required
            className="h-9 rounded-xl border px-3 mono text-xs focus:outline-none"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          />
          <button
            type="submit"
            disabled={creating || events.length === 0}
            className="h-9 rounded-full px-5 text-xs font-semibold text-white disabled:opacity-50"
            style={{ backgroundColor: 'var(--primary-cta)' }}
          >
            {creating ? 'Registering...' : 'Add Endpoint'}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium" style={{ color: 'var(--text-muted)' }}>
            Events:
          </span>
          {AVAILABLE_EVENTS.map((ev) => {
            const active = events.includes(ev);
            return (
              <button
                key={ev}
                type="button"
                onClick={() => toggleEvent(ev)}
                className="rounded-full px-3 py-1 mono text-[11px] font-medium transition-colors"
                style={{
                  backgroundColor: active ? 'var(--bg-active-nav)' : 'var(--bg-card)',
                  color: active ? 'var(--primary)' : 'var(--text-secondary)',
                }}
              >
                {ev}
              </button>
            );
          })}
        </div>
      </form>

      {/* Endpoints + Deliveries */}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
            Registered Endpoints ({webhooks.length})
          </div>
          {webhooks.length === 0 ? (
            <div
              className="rounded-2xl border p-6 text-center text-xs"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)',
                color: 'var(--text-muted)',
              }}
            >
              No outbound webhooks registered yet.
            </div>
          ) : (
            webhooks.map((wh) => {
              const selected = wh.id === selectedId;
              return (
                <div
                  key={wh.id}
                  onClick={() => setSelectedId(wh.id)}
                  className="cursor-pointer rounded-2xl border p-4 transition-colors"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: selected ? 'var(--primary)' : 'var(--border-default)',
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {wh.name}
                      </div>
                      <div className="mt-0.5 truncate mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {wh.target_url}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handlePing(wh);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium"
                        style={{
                          borderColor: 'var(--border-default)',
                          color: 'var(--text-heading)',
                        }}
                      >
                        <Send className="h-3 w-3" />
                        Ping
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDelete(wh.id);
                        }}
                        className="rounded-lg border p-1"
                        style={{
                          borderColor: 'var(--border-default)',
                          color: 'var(--text-callout-danger)',
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t pt-2 text-[11px]" style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void copySecret(wh.id, wh.signing_secret);
                      }}
                      className="inline-flex items-center gap-1 mono"
                    >
                      {copiedId === wh.id ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                      {wh.signing_secret.slice(0, 14)}…
                    </button>
                    <span className="mono">{formatRelativeTime(wh.last_delivery_at)}</span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="min-w-0 space-y-3">
          <div className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
            Delivery Log ({deliveries.length})
          </div>
          <div
            className="overflow-hidden rounded-2xl border"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
            }}
          >
            {deliveries.length === 0 ? (
              <div className="p-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                Select a webhook and click Ping to inspect deliveries and DLQ retries.
              </div>
            ) : (
              <div className="table-wrapper" role="region" aria-label="Webhook delivery log" tabIndex={0}>
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr>
                      {['', 'Event', 'Status', 'HTTP', 'Latency', 'Action'].map((h, i) => (
                        <th
                          key={i}
                          className="border-b px-3 py-2.5 text-[10.5px] font-semibold uppercase tracking-wider"
                          style={{
                            borderColor: 'var(--border-hairline)',
                            color: 'var(--text-muted)',
                          }}
                        >
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                    {deliveries.map((d) => {
                      const open = expandedDeliv === d.id;
                      const ok = d.status === 'DELIVERED' || (d.http_status !== null && d.http_status < 300);
                      return (
                        <tr key={d.id} className="align-top">
                          <td className="px-2 py-2.5">
                            <button type="button" onClick={() => setExpandedDeliv(open ? null : d.id)}>
                              {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                            </button>
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="mono font-medium" style={{ color: 'var(--text-primary)' }}>
                              {d.event_type}
                            </div>
                            {open && (
                              <pre
                                className="mt-2 max-w-md overflow-x-auto rounded-xl border p-2.5 mono text-[10.5px]"
                                style={{
                                  backgroundColor: 'var(--code-bg)',
                                  borderColor: 'var(--border-hairline)',
                                }}
                              >
                                {JSON.stringify(d.payload_json, null, 2)}
                              </pre>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            <span
                              className="rounded-md px-2 py-0.5 mono text-[10px] font-bold"
                              style={{
                                backgroundColor: ok ? 'var(--bg-callout-success)' : 'var(--bg-callout-danger)',
                                color: ok ? 'var(--text-callout-success)' : 'var(--text-callout-danger)',
                              }}
                            >
                              {d.status}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 mono">{d.http_status ?? '—'}</td>
                          <td className="px-3 py-2.5 mono">{d.response_time_ms !== null ? `${d.response_time_ms}ms` : '—'}</td>
                          <td className="px-3 py-2.5">
                            <button
                              type="button"
                              onClick={() => void handleRetryDelivery(d.id)}
                              className="inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-medium"
                              style={{ borderColor: 'var(--border-default)' }}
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
      <section
        className="space-y-5 rounded-2xl border p-6"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
        }}
      >
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4" style={{ color: 'var(--primary)' }} />
          <h2 className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>
            HMAC-SHA256 Verification
          </h2>
        </div>

        <div className="grid gap-5 lg:grid-cols-2">
          <div className="min-w-0 space-y-3 text-xs">
            <div className="space-y-1">
              <label className="font-semibold" style={{ color: 'var(--text-heading)' }}>
                Signing Secret
              </label>
              <input
                value={verifySecret}
                onChange={(e) => setVerifySecret(e.target.value)}
                className="h-9 w-full rounded-xl border px-3 mono text-xs focus:outline-none"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>
            <div className="space-y-1">
              <label className="font-semibold" style={{ color: 'var(--text-heading)' }}>
                Raw Request Body
              </label>
              <textarea
                rows={3}
                value={verifyPayload}
                onChange={(e) => setVerifyPayload(e.target.value)}
                className="w-full rounded-xl border p-2.5 mono text-[11px] focus:outline-none"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>
            <div className="space-y-1">
              <label className="font-semibold" style={{ color: 'var(--text-heading)' }}>
                Expected Digest (<span className="mono">crypto.subtle</span>)
              </label>
              <div
                className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2 mono text-[11px]"
                style={{
                  backgroundColor: 'var(--bg-callout-info)',
                  borderColor: 'var(--border-callout-info)',
                  color: 'var(--text-callout-info)',
                }}
              >
                <span className="min-w-0 truncate">sha256={computedSig}</span>
                <button
                  type="button"
                  onClick={() => setVerifyInputSig(`sha256=${computedSig}`)}
                  className="shrink-0 rounded-lg px-2 py-0.5 text-[10.5px] font-semibold text-white"
                  style={{ backgroundColor: 'var(--primary-cta)' }}
                >
                  Paste
                </button>
              </div>
            </div>
            <div className="space-y-1">
              <label className="font-semibold" style={{ color: 'var(--text-heading)' }}>
                Compare Header Signature
              </label>
              <input
                value={verifyInputSig}
                onChange={(e) => setVerifyInputSig(e.target.value)}
                placeholder="Paste X-Erandil-Signature header..."
                className="h-9 w-full rounded-xl border px-3 mono text-xs focus:outline-none"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
              {verifyInputSig.trim() && (
                <div
                  className="text-xs font-semibold"
                  style={{ color: sigMatches ? '#16a34a' : '#dc2626' }}
                >
                  {sigMatches
                    ? 'Signature verified — payload is authentic.'
                    : 'Mismatch — secret or raw body differs from header digest.'}
                </div>
              )}
            </div>
          </div>

          <div className="min-w-0">
            <CoinbaseCodeBlock tabs={VERIFY_TABS} compact />
          </div>
        </div>
      </section>
    </div>
  );
}
