import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, Play, Plus, Radio, RefreshCw, Zap } from 'lucide-react';
import { CodeBlock } from '../components/CodeBlock';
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

  // Create form
  const [accountId, setAccountId] = useState('');
  const [name, setName] = useState('TradingView Alert Bridge');
  const [allowedSegments, setAllowedSegments] = useState<string[]>(['EQUITY', 'FNO', 'CRYPTO']);
  const [maxNotional, setMaxNotional] = useState('500000');
  const [creating, setCreating] = useState(false);
  const [latestCreated, setLatestCreated] = useState<CreatedInboundWebhookResponse | null>(null);
  const [copiedUrl, setCopiedUrl] = useState(false);

  // Alert JSON builder
  const [symbol, setSymbol] = useState('{{ticker}}');
  const [segment, setSegment] = useState<'EQUITY' | 'FNO' | 'CRYPTO'>('CRYPTO');
  const [side, setSide] = useState<'BUY' | 'SELL'>('BUY');
  const [qty, setQty] = useState('0.01');
  const [orderType, setOrderType] = useState<'MARKET' | 'LIMIT'>('MARKET');
  const [productType, setProductType] = useState<'MIS' | 'CNC' | 'NRML'>('MIS');

  // Fire test signal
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
    <div className="mx-auto max-w-[1380px] space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#1E2736] pb-4">
        <div>
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#F5B700]">
            <Radio className="h-3.5 w-3.5" />
            TradingView &amp; External Alerts
          </div>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-[#EAECEF]">
            TradingView Webhook Bridge
          </h1>
          <p className="mt-1 text-xs text-[#8B96A8]">
            Route TradingView PineScript alerts directly into Erandil&apos;s order queue via{' '}
            <span className="mono text-[#EAECEF]">POST /api/v1/webhooks/inbound/&#123;token&#125;</span>.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadData()}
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

      {/* Trigger URL preview always visible */}
      <div className="dev-card flex flex-wrap items-center justify-between gap-3 border-[#F5B700]/30 bg-[#12161E] px-4 py-3">
        <div className="min-w-0">
          <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#F5B700]">
            {latestCreated ? 'Active Trigger URL (save now — shown once)' : 'Inbound Trigger Endpoint Format'}
          </div>
          <div className="mt-0.5 truncate mono text-xs text-[#EAECEF]">
            POST {displayTriggerUrl}
          </div>
        </div>
        <button
          type="button"
          onClick={() => void copyTriggerUrl()}
          className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[#1E2736] bg-[#141B26] px-3 py-1.5 text-xs font-medium text-[#EAECEF] hover:border-[#F5B700]/60"
        >
          {copiedUrl ? <Check className="h-3.5 w-3.5 text-[#00C896]" /> : <Copy className="h-3.5 w-3.5" />}
          {copiedUrl ? 'Copied' : 'Copy Full URL'}
        </button>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        {/* Left: Create Token + Active Tokens */}
        <div className="min-w-0 space-y-5">
          <form onSubmit={(e) => void handleCreate(e)} className="dev-card space-y-4 p-5">
            <div className="flex items-center gap-2 text-sm font-semibold text-[#EAECEF]">
              <Plus className="h-4 w-4 text-[#3B82F6]" />
              Generate Inbound Webhook Token
            </div>

            <div className="grid gap-3 sm:grid-cols-2 text-xs">
              <div className="space-y-1">
                <label className="font-medium text-[#8B96A8]">Bridge Name</label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  className="h-9 w-full rounded-md border border-[#1E2736] bg-[#080B10] px-3 text-[#EAECEF] focus:border-[#3B82F6] focus:outline-none"
                />
              </div>
              <div className="space-y-1">
                <label className="font-medium text-[#8B96A8]">Target Account</label>
                {accounts.length > 0 ? (
                  <select
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                    className="h-9 w-full rounded-md border border-[#1E2736] bg-[#080B10] px-2.5 mono text-[11px] text-[#EAECEF] focus:border-[#3B82F6] focus:outline-none"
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
                    className="h-9 w-full rounded-md border border-[#1E2736] bg-[#080B10] px-3 mono text-[11px] text-[#EAECEF] focus:border-[#3B82F6] focus:outline-none"
                  />
                )}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2 text-xs">
              <div className="space-y-1">
                <label className="font-medium text-[#8B96A8]">Allowed Segments</label>
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {(['EQUITY', 'FNO', 'CRYPTO'] as const).map((seg) => (
                    <button
                      key={seg}
                      type="button"
                      onClick={() => toggleSeg(seg)}
                      className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold ${
                        allowedSegments.includes(seg)
                          ? 'border-[#3B82F6]/60 bg-[#3B82F6]/15 text-[#93C5FD]'
                          : 'border-[#1E2736] bg-[#080B10] text-[#8B96A8]'
                      }`}
                    >
                      {seg}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-1">
                <label className="font-medium text-[#8B96A8]">Max Order Notional</label>
                <input
                  value={maxNotional}
                  onChange={(e) => setMaxNotional(e.target.value)}
                  type="number"
                  min={1}
                  className="h-9 w-full rounded-md border border-[#1E2736] bg-[#080B10] px-3 mono text-[#EAECEF] focus:border-[#3B82F6] focus:outline-none"
                />
              </div>
            </div>

            <button
              type="submit"
              disabled={creating || !accountId.trim()}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#3B82F6] px-4 text-xs font-semibold text-white hover:bg-[#2563EB] disabled:opacity-50"
            >
              <Zap className="h-3.5 w-3.5" />
              {creating ? 'Generating...' : 'Generate Trigger URL'}
            </button>
          </form>

          {/* Existing Inbound Tokens */}
          <div className="dev-card overflow-hidden">
            <div className="border-b border-[#1E2736] px-4 py-3 text-xs font-semibold uppercase tracking-wider text-[#8B96A8]">
              Active Inbound Bridges ({tokens.length})
            </div>
            {tokens.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#8B96A8]">
                No inbound webhook tokens minted yet.
              </div>
            ) : (
              <div className="divide-y divide-[#1E2736]">
                {tokens.map((t) => (
                  <div key={t.id} className="flex items-center justify-between gap-3 px-4 py-3 text-xs">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-[#EAECEF]">{t.name}</span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                            t.is_active
                              ? 'bg-[#00C896]/15 text-[#00C896]'
                              : 'bg-[#F23645]/15 text-[#F87171]'
                          }`}
                        >
                          {t.is_active ? 'LIVE' : 'OFF'}
                        </span>
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 mono text-[10.5px] text-[#8B96A8]">
                        <span>{t.allowed_segments.join(', ')}</span>
                        <span>·</span>
                        <span>Max {t.max_order_notional.toLocaleString()}</span>
                        <span>·</span>
                        <span>Last: {formatRelativeTime(t.last_triggered_at)}</span>
                      </div>
                    </div>
                    <span className="shrink-0 mono text-[10px] text-[#5D687B]">{t.id.slice(0, 8)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Fire Test Signal */}
          <div className="dev-card space-y-3 p-5 text-xs">
            <div className="font-semibold text-[#EAECEF]">Fire Test Signal</div>
            <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,160px)]">
              <input
                value={testUrl}
                onChange={(e) => setTestUrl(e.target.value)}
                placeholder="/api/v1/webhooks/inbound/er_wh_..."
                className="h-9 w-full min-w-0 rounded-md border border-[#1E2736] bg-[#080B10] px-3 mono text-[11px] text-[#EAECEF] placeholder-[#5D687B] focus:border-[#3B82F6] focus:outline-none"
              />
              <input
                value={testSymbol}
                onChange={(e) => setTestSymbol(e.target.value)}
                placeholder="BINANCE:BTCUSDT"
                className="h-9 w-full min-w-0 rounded-md border border-[#1E2736] bg-[#080B10] px-3 mono text-[11px] text-[#EAECEF] focus:border-[#3B82F6] focus:outline-none"
              />
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                disabled={testing}
                onClick={() => void handleFireTest()}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#00C896]/50 bg-[#00C896]/15 px-3 font-semibold text-[#00C896] hover:bg-[#00C896]/25 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                {testing ? 'Sending...' : 'Fire Test Signal'}
              </button>
              {testResult && <span className="truncate mono text-[11px] text-[#EAECEF]">{testResult}</span>}
            </div>
          </div>
        </div>

        {/* Right: JSON Builder + PineScript v5 */}
        <div className="min-w-0 space-y-5">
          <div className="dev-card space-y-4 p-5 text-xs">
            <div className="text-sm font-semibold text-[#EAECEF]">Alert Message Builder</div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <label className="text-[#8B96A8]">Symbol</label>
                <input
                  value={symbol}
                  onChange={(e) => setSymbol(e.target.value)}
                  className="h-8 w-full rounded border border-[#1E2736] bg-[#080B10] px-2.5 mono text-[11px] text-[#EAECEF]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[#8B96A8]">Segment</label>
                <select
                  value={segment}
                  onChange={(e) => setSegment(e.target.value as 'EQUITY' | 'FNO' | 'CRYPTO')}
                  className="h-8 w-full rounded border border-[#1E2736] bg-[#080B10] px-2 mono text-[11px] text-[#EAECEF]"
                >
                  <option value="CRYPTO">CRYPTO</option>
                  <option value="EQUITY">EQUITY</option>
                  <option value="FNO">FNO</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[#8B96A8]">Side</label>
                <select
                  value={side}
                  onChange={(e) => setSide(e.target.value as 'BUY' | 'SELL')}
                  className="h-8 w-full rounded border border-[#1E2736] bg-[#080B10] px-2 mono text-[11px] text-[#EAECEF]"
                >
                  <option value="BUY">BUY</option>
                  <option value="SELL">SELL</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[#8B96A8]">Quantity</label>
                <input
                  value={qty}
                  onChange={(e) => setQty(e.target.value)}
                  className="h-8 w-full rounded border border-[#1E2736] bg-[#080B10] px-2.5 mono text-[11px] text-[#EAECEF]"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[#8B96A8]">Order Type</label>
                <select
                  value={orderType}
                  onChange={(e) => setOrderType(e.target.value as 'MARKET' | 'LIMIT')}
                  className="h-8 w-full rounded border border-[#1E2736] bg-[#080B10] px-2 mono text-[11px] text-[#EAECEF]"
                >
                  <option value="MARKET">MARKET</option>
                  <option value="LIMIT">LIMIT</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[#8B96A8]">Product Type</label>
                <select
                  value={productType}
                  onChange={(e) => setProductType(e.target.value as 'MIS' | 'CNC' | 'NRML')}
                  className="h-8 w-full rounded border border-[#1E2736] bg-[#080B10] px-2 mono text-[11px] text-[#EAECEF]"
                >
                  <option value="MIS">MIS</option>
                  <option value="CNC">CNC</option>
                  <option value="NRML">NRML</option>
                </select>
              </div>
            </div>

            <CodeBlock title="TradingView Alert JSON Payload" language="json" code={alertJsonString} />
          </div>

          <CodeBlock
            title="PineScript v5 Strategy Template"
            language="pinescript"
            code={pineSnippet}
            showLineNumbers
          />
        </div>
      </div>
    </div>
  );
}
