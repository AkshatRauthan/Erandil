import { useState } from 'react';
import { Copy, Send } from 'lucide-react';
import { devFetch } from '../lib/api';

export function TradingViewWizard() {
  const [token, setToken] = useState('tv_live_demo_token');
  const [segment, setSegment] = useState<'EQUITY_IN' | 'EQUITY_US' | 'FNO_IN' | 'CRYPTO'>('FNO_IN');
  const [qty, setQty] = useState('50');
  const [slPct, setSlPct] = useState('1.0');
  const [tpPct, setTpPct] = useState('2.5');
  const [testResult, setTestResult] = useState<string | null>(null);

  const webhookUrl = `${window.location.origin}/api/v1/developer/inbound/${token}`;
  const payload = JSON.stringify(
    {
      segment,
      symbol: '{{ticker}}',
      side: '{{strategy.order.action}}',
      qty: Number(qty) || 1,
      order_type: 'MARKET',
      bracket: { sl_pct: Number(slPct) || 1.0, tp_pct: Number(tpPct) || 2.5 },
      idempotency_key: '{{timenow}}-{{ticker}}',
    },
    null,
    2
  );

  const sendTest = async () => {
    try {
      const res = await devFetch<unknown>(`/api/v1/developer/inbound/${token}`, {
        method: 'POST',
        body: payload
          .replace('{{ticker}}', segment === 'CRYPTO' ? 'BTCUSDT' : 'NIFTY_FUT')
          .replace('{{strategy.order.action}}', 'BUY')
          .replace('{{timenow}}-{{ticker}}', crypto.randomUUID()),
      });
      setTestResult(JSON.stringify(res, null, 2));
    } catch (e) {
      setTestResult(e instanceof Error ? e.message : 'Test failed');
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-base font-bold text-[#EAECEF]">TradingView PineScript Webhook Wizard</h1>
        <p className="text-xs text-[#848E9C]">
          Generate ready-to-paste TradingView Alert JSON payloads targeting your paper account.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-3 rounded-md border border-[#1E2433] bg-[#12161F] p-4 text-xs md:grid-cols-4">
        <div>
          <label className="mb-1 block text-[#848E9C]">Inbound Token</label>
          <input
            value={token}
            onChange={(e) => setToken(e.target.value)}
            className="h-8 w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 mono text-[#EAECEF]"
          />
        </div>
        <div>
          <label className="mb-1 block text-[#848E9C]">Segment</label>
          <select
            value={segment}
            onChange={(e) => setSegment(e.target.value as typeof segment)}
            className="h-8 w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 text-[#EAECEF]"
          >
            <option value="EQUITY_IN">EQUITY_IN</option>
            <option value="EQUITY_US">EQUITY_US</option>
            <option value="FNO_IN">FNO_IN</option>
            <option value="CRYPTO">CRYPTO</option>
          </select>
        </div>
        <div>
          <label className="mb-1 block text-[#848E9C]">Qty / Lot</label>
          <input
            value={qty}
            onChange={(e) => setQty(e.target.value)}
            className="h-8 w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 mono text-[#EAECEF]"
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="mb-1 block text-[#848E9C]">SL %</label>
            <input
              value={slPct}
              onChange={(e) => setSlPct(e.target.value)}
              className="h-8 w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 mono text-[#EAECEF]"
            />
          </div>
          <div>
            <label className="mb-1 block text-[#848E9C]">TP %</label>
            <input
              value={tpPct}
              onChange={(e) => setTpPct(e.target.value)}
              className="h-8 w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 mono text-[#EAECEF]"
            />
          </div>
        </div>
      </div>

      <div className="space-y-3 rounded-md border border-[#1E2433] bg-[#12161F] p-4 text-xs">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-[#EAECEF]">Webhook URL</span>
          <button
            type="button"
            onClick={() => navigator.clipboard.writeText(webhookUrl)}
            className="flex items-center gap-1 text-[#3B82F6]"
          >
            <Copy className="h-3.5 w-3.5" /> Copy URL
          </button>
        </div>
        <div className="rounded bg-[#0B0E14] p-2.5 mono text-[#EAECEF]">{webhookUrl}</div>

        <div className="flex items-center justify-between pt-2">
          <span className="font-semibold text-[#EAECEF]">TradingView Alert Message JSON</span>
          <button
            type="button"
            onClick={() => navigator.clipboard.writeText(payload)}
            className="flex items-center gap-1 text-[#3B82F6]"
          >
            <Copy className="h-3.5 w-3.5" /> Copy JSON
          </button>
        </div>
        <pre className="rounded bg-[#0B0E14] p-3 mono text-[11px] text-[#089981]">{payload}</pre>

        <button
          type="button"
          onClick={() => void sendTest()}
          className="flex items-center gap-1.5 rounded bg-[#3B82F6] px-3 py-1.5 font-semibold text-white hover:bg-[#2563EB]"
        >
          <Send className="h-3.5 w-3.5" />
          Send Test Alert
        </button>

        {testResult && (
          <pre className="rounded border border-[#1E2433] bg-[#0B0E14] p-2.5 mono text-[11px] text-[#EAECEF]">
            {testResult}
          </pre>
        )}
      </div>
    </div>
  );
}
