import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, Play, Plus, RefreshCw, Zap } from 'lucide-react';
import { CoinbaseCodeBlock } from '../components/CoinbaseCodeBlock';
import { devFetch, formatRelativeTime } from '../lib/api';
import type {
  CreatedInboundWebhookResponse,
  InboundWebhookDto,
  TradingAccountDto,
} from '../types';

export function TradingViewWizard() {
  const [accounts, setAccounts] = useState<TradingAccountDto[]>([]);
  const [tokens, setTokens] = useState<InboundWebhookDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [accountId, setAccountId] = useState('');
  const [name, setName] = useState('TradingView Alert Bridge');
  const [allowedSegments, setAllowedSegments] = useState<string[]>(['EQUITY', 'FNO', 'CRYPTO']);
  const [maxNotional, setMaxNotional] = useState('500000');
  const [creating, setCreating] = useState(false);
  const [latestCreated, setLatestCreated] = useState<CreatedInboundWebhookResponse | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  const [symbol, setSymbol] = useState('{{ticker}}');
  const [segment, setSegment] = useState<'EQUITY' | 'FNO' | 'CRYPTO'>('CRYPTO');
  const [side, setSide] = useState<'BUY' | 'SELL'>('BUY');
  const [qty, setQty] = useState('0.01');
  const [orderType, setOrderType] = useState<'MARKET' | 'LIMIT'>('MARKET');
  const [productType, setProductType] = useState<'MIS' | 'CNC' | 'NRML'>('MIS');

  const [testUrl, setTestUrl] = useState('');
  const [testSymbol, setTestSymbol] = useState('BINANCE:BTCUSDT');
  const [testResult, setTestResult] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [accts, whs] = await Promise.all([
        devFetch<TradingAccountDto[]>('/api/v1/accounts').catch(() => []),
        devFetch<InboundWebhookDto[]>('/api/v1/developer/inbound-webhooks').catch(() => []),
      ]);
      setAccounts(accts);
      if (accts.length > 0 && !accountId) {
        setAccountId(accts[0].id);
      }
      setTokens(whs);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load inbound webhooks');
    } finally {
      setLoading(false);
    }
  }, [accountId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const toggleSeg = (seg: string) => {
    setAllowedSegments((prev) =>
      prev.includes(seg) ? prev.filter((s) => s !== seg) : [...prev, seg]
    );
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accountId.trim() || !name.trim() || allowedSegments.length === 0) return;
    setCreating(true);
    setError(null);
    try {
      const res = await devFetch<CreatedInboundWebhookResponse>(
        '/api/v1/developer/inbound-webhooks',
        {
          method: 'POST',
          body: JSON.stringify({
            account_id: accountId.trim(),
            name: name.trim(),
            allowed_segments: allowedSegments,
            max_order_notional: Number(maxNotional) || 500000,
          }),
        }
      );
      setLatestCreated(res);
      setTestUrl(res.trigger_url);
      await loadData();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to mint inbound webhook');
    } finally {
      setCreating(false);
    }
  };

  const alertPayload = useMemo(
    () => ({
      symbol,
      segment,
      side,
      qty,
      order_type: orderType,
      product_type: productType,
    }),
    [symbol, segment, side, qty, orderType, productType]
  );

  const alertJsonString = JSON.stringify(alertPayload, null, 2);
  const pineSnippet = `//@version=5
strategy("Erandil Webhook Bridge", overlay=true)
fast = ta.ema(close, 9)
slow = ta.ema(close, 21)

if ta.crossover(fast, slow)
    strategy.entry("Long", strategy.long, alert_message='${JSON.stringify({
      symbol: symbol === '{{ticker}}' ? 'BINANCE:BTCUSDT' : symbol,
      segment,
      side: 'BUY',
      qty,
      order_type: orderType,
      product_type: productType,
    })}')

if ta.crossunder(fast, slow)
    strategy.close("Long", alert_message='${JSON.stringify({
      symbol: symbol === '{{ticker}}' ? 'BINANCE:BTCUSDT' : symbol,
      segment,
      side: 'SELL',
      qty,
      order_type: orderType,
      product_type: productType,
    })}')`;

  const displayTriggerUrl = latestCreated?.trigger_url ?? '/api/v1/webhooks/inbound/er_wh_your_token';

  const handleFireTest = async () => {
    const url = testUrl.trim() || latestCreated?.trigger_url;
    if (!url) {
      setTestResult('Create an inbound webhook token first (or paste a full trigger URL).');
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const payload = {
        ...alertPayload,
        symbol: symbol === '{{ticker}}' ? testSymbol : symbol,
      };
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const text = await res.text();
      setTestResult(`HTTP ${res.status}: ${text}`);
      await loadData();
    } catch (e) {
      setTestResult(e instanceof Error ? e.message : 'Network error');
    } finally {
      setTesting(false);
    }
  };

  const copyTriggerUrl = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${displayTriggerUrl}`);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1500);
    } catch {
      // ignore
    }
  };

  return (
    <div className="mx-auto max-w-[1180px] space-y-6 px-6 py-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b pb-5" style={{ borderColor: 'var(--border-hairline)' }}>
        <div className="space-y-1">
          <div className="text-xs font-semibold" style={{ color: 'var(--primary)' }}>
            DEV PORTAL · TRADINGVIEW
          </div>
          <h1 className="text-2xl font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            TradingView Webhook Bridge
          </h1>
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            Route PineScript alerts straight into Erandil via{' '}
            <span className="inline-code">POST /api/v1/webhooks/inbound/&#123;token&#125;</span>.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadData()}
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

      {/* Trigger URL Banner */}
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border px-5 py-3.5"
        style={{
          backgroundColor: 'var(--bg-callout-info)',
          borderColor: 'var(--border-callout-info)',
        }}
      >
        <div className="min-w-0">
          <div className="text-[11px] font-bold uppercase tracking-wider" style={{ color: 'var(--text-callout-info)' }}>
            {latestCreated ? 'Active Trigger URL (shown once)' : 'Inbound Trigger Endpoint Format'}
          </div>
          <div className="mt-0.5 truncate mono text-xs font-semibold" style={{ color: 'var(--text-primary)' }}>
            POST {displayTriggerUrl}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void copyTriggerUrl()}
          className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold text-white"
          style={{ backgroundColor: 'var(--primary-cta)' }}
        >
          {copiedUrl ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
          {copiedUrl ? 'Copied' : 'Copy URL'}
        </button>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="min-w-0 space-y-5">
          <form
            onSubmit={(e) => void handleCreate(e)}
            className="space-y-4 rounded-2xl border p-5"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
            }}
          >
            <div className="flex items-center gap-2 text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
              <Plus className="h-4 w-4" style={{ color: 'var(--primary)' }} />
              Generate Inbound Webhook Token
            </div>

            <div className="grid gap-3 sm:grid-cols-2 text-xs">
              <div className="space-y-1">
                <label className="font-semibold" style={{ color: 'var(--text-heading)' }}>
                  Bridge Name
                </label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  className="h-9 w-full min-w-0 rounded-xl border px-3 focus:outline-none"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
              <div className="space-y-1">
                <label className="font-semibold" style={{ color: 'var(--text-heading)' }}>
                  Target Account
                </label>
                {accounts.length > 0 ? (
                  <select
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                    className="h-9 w-full min-w-0 rounded-xl border px-2.5 mono text-[11px] focus:outline-none"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.mode} · {a.currency} ({a.id.slice(0, 8)})
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                    placeholder="Account UUID"
                    required
                    className="h-9 w-full min-w-0 rounded-xl border px-3 mono text-[11px] focus:outline-none"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  />
                )}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 text-xs">
              <div className="space-y-1">
                <label className="font-semibold" style={{ color: 'var(--text-heading)' }}>
                  Allowed Segments
                </label>
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {(['EQUITY', 'FNO', 'CRYPTO'] as const).map((seg) => {
                    const active = allowedSegments.includes(seg);
                    return (
                      <button
                        key={seg}
                        type="button"
                        onClick={() => toggleSeg(seg)}
                        className="rounded-full px-3 py-1 text-[11px] font-semibold"
                        style={{
                          backgroundColor: active ? 'var(--filter-active-bg)' : 'var(--bg-card)',
                          color: active ? 'var(--filter-active-text)' : 'var(--text-heading)',
                        }}
                      >
                        {seg}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="space-y-1">
                <label className="font-semibold" style={{ color: 'var(--text-heading)' }}>
                  Max Order Notional
                </label>
                <input
                  value={maxNotional}
                  onChange={(e) => setMaxNotional(e.target.value)}
                  type="number"
                  min={1}
                  className="h-9 w-full min-w-0 rounded-xl border px-3 mono focus:outline-none"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={creating || !accountId.trim()}
              className="inline-flex h-9 items-center gap-1.5 rounded-full px-5 text-xs font-semibold text-white disabled:opacity-50"
              style={{ backgroundColor: 'var(--primary-cta)' }}
            >
              <Zap className="h-3.5 w-3.5" />
              {creating ? 'Generating...' : 'Generate Trigger URL'}
            </button>
          </form>

          {/* Existing Tokens */}
          <div
            className="overflow-hidden rounded-2xl border"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
            }}
          >
            <div
              className="border-b px-4 py-3 text-xs font-semibold uppercase tracking-wider"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-subtle)',
                color: 'var(--text-muted)',
              }}
            >
              Active Inbound Bridges ({tokens.length})
            </div>
            {tokens.length === 0 ? (
              <div className="p-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                No inbound webhook tokens minted yet.
              </div>
            ) : (
              <div className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                {tokens.map((t) => (
                  <div key={t.id} className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
                    <div className="min-w-0">
                      <div className="font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {t.name}
                      </div>
                      <div className="mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {t.allowed_segments.join(', ')} · Max {t.max_order_notional.toLocaleString()} ·{' '}
                        {formatRelativeTime(t.last_triggered_at)}
                      </div>
                    </div>
                    <span
                      className="shrink-0 rounded-md px-2 py-0.5 mono text-[10px] font-bold"
                      style={{
                        backgroundColor: 'var(--bg-callout-success)',
                        color: 'var(--text-callout-success)',
                      }}
                    >
                      {t.is_active ? 'LIVE' : 'OFF'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Fire Test Signal */}
          <div
            className="space-y-3 rounded-2xl border p-5 text-xs"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
            }}
          >
            <div className="font-bold" style={{ color: 'var(--text-primary)' }}>
              Fire Test Signal
            </div>
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,160px)]">
              <input
                value={testUrl}
                onChange={(e) => setTestUrl(e.target.value)}
                placeholder="/api/v1/webhooks/inbound/er_wh_..."
                className="h-9 w-full min-w-0 rounded-xl border px-3 mono text-[11px] focus:outline-none"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
              <input
                value={testSymbol}
                onChange={(e) => setTestSymbol(e.target.value)}
                className="h-9 w-full min-w-0 rounded-xl border px-3 mono text-[11px] focus:outline-none"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-default)',
                  color: 'var(--text-primary)',
                }}
              />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={testing}
                onClick={() => void handleFireTest()}
                className="inline-flex h-8 items-center gap-1.5 rounded-full px-4 font-semibold text-white disabled:opacity-50"
                style={{ backgroundColor: 'var(--api-post)' }}
              >
                <Play className="h-3 w-3 fill-current" />
                {testing ? 'Sending...' : 'Fire Test Signal'}
              </button>
              {testResult && (
                <span className="min-w-0 truncate mono text-[11px]" style={{ color: 'var(--text-heading)' }}>
                  {testResult}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Right: JSON Builder + PineScript */}
        <div className="min-w-0 space-y-5">
          <div
            className="space-y-4 rounded-2xl border p-5 text-xs"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
            }}
          >
            <div className="text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
              Alert Message Builder
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              {[
                { label: 'Symbol', value: symbol, onChange: setSymbol, type: 'input' as const },
                { label: 'Quantity', value: qty, onChange: setQty, type: 'input' as const },
              ].map((f) => (
                <div key={f.label} className="space-y-1">
                  <label className="font-medium" style={{ color: 'var(--text-muted)' }}>
                    {f.label}
                  </label>
                  <input
                    value={f.value}
                    onChange={(e) => f.onChange(e.target.value)}
                    className="h-8 w-full min-w-0 rounded-xl border px-2.5 mono text-[11px]"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
              ))}
              <div className="space-y-1">
                <label className="font-medium" style={{ color: 'var(--text-muted)' }}>
                  Segment
                </label>
                <select
                  value={segment}
                  onChange={(e) => setSegment(e.target.value as 'EQUITY' | 'FNO' | 'CRYPTO')}
                  className="h-8 w-full min-w-0 rounded-xl border px-2 mono text-[11px]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <option value="CRYPTO">CRYPTO</option>
                  <option value="EQUITY">EQUITY</option>
                  <option value="FNO">FNO</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="font-medium" style={{ color: 'var(--text-muted)' }}>
                  Side
                </label>
                <select
                  value={side}
                  onChange={(e) => setSide(e.target.value as 'BUY' | 'SELL')}
                  className="h-8 w-full min-w-0 rounded-xl border px-2 mono text-[11px]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <option value="BUY">BUY</option>
                  <option value="SELL">SELL</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="font-medium" style={{ color: 'var(--text-muted)' }}>
                  Order Type
                </label>
                <select
                  value={orderType}
                  onChange={(e) => setOrderType(e.target.value as 'MARKET' | 'LIMIT')}
                  className="h-8 w-full min-w-0 rounded-xl border px-2 mono text-[11px]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <option value="MARKET">MARKET</option>
                  <option value="LIMIT">LIMIT</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="font-medium" style={{ color: 'var(--text-muted)' }}>
                  Product Type
                </label>
                <select
                  value={productType}
                  onChange={(e) => setProductType(e.target.value as 'MIS' | 'CNC' | 'NRML')}
                  className="h-8 w-full min-w-0 rounded-xl border px-2 mono text-[11px]"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                >
                  <option value="MIS">MIS</option>
                  <option value="CNC">CNC</option>
                  <option value="NRML">NRML</option>
                </select>
              </div>
            </div>

            <CoinbaseCodeBlock title="TradingView Alert JSON Payload" language="json" code={alertJsonString} compact />
          </div>

          <CoinbaseCodeBlock title="PineScript v5 Strategy Template" language="pinescript" code={pineSnippet} compact />
        </div>
      </div>
    </div>
  );
}
