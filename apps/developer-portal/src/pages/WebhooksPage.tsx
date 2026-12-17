import { useEffect, useState } from 'react';
import { RefreshCw, Webhook } from 'lucide-react';
import { devFetch } from '../lib/api';

interface DeliveryRow {
  id: string;
  event_type: string;
  http_status: number | null;
  latency_ms: number | null;
  status: string;
  created_at: string;
}

const HMAC_SNIPPET = `import hmac, hashlib
def verify_erandil_sig(secret: str, raw_body: bytes, header_sig: str) -> bool:
    expected = hmac.new(secret.encode(), raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header_sig)`;

export function WebhooksPage() {
  const [deliveries, setDeliveries] = useState<DeliveryRow[]>([]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const load = () => {
    devFetch<DeliveryRow[]>('/api/v1/developer/webhooks/deliveries')
      .then(setDeliveries)
      .catch(() => {});
  };

  useEffect(load, []);

  const retry = async (id: string) => {
    await devFetch(`/api/v1/developer/webhooks/deliveries/${id}/retry`, { method: 'POST' });
    setStatusMsg(`Redelivered webhook ${id.slice(0, 8)}`);
    load();
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-base font-bold text-[#EAECEF]">Webhook Delivery &amp; DLQ Replay Inspector</h1>
        <p className="text-xs text-[#848E9C]">
          Inspect outbound `X-Erandil-Signature` deliveries and replay failed events from the DLQ.
        </p>
      </div>

      {statusMsg && (
        <div className="rounded border border-[#089981]/40 bg-[#089981]/10 p-2.5 text-xs text-[#089981]">
          {statusMsg}
        </div>
      )}

      <div className="rounded-md border border-[#1E2433] bg-[#12161F] p-3">
        <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-[#EAECEF]">
          <Webhook className="h-3.5 w-3.5 text-[#3B82F6]" />
          HMAC-SHA256 Verification (Python)
        </div>
        <pre className="overflow-x-auto rounded bg-[#0B0E14] p-2.5 mono text-[11px] text-[#848E9C]">
          {HMAC_SNIPPET}
        </pre>
      </div>

      <div className="overflow-hidden rounded-md border border-[#1E2433] bg-[#12161F]">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[#1E2433] bg-[#0B0E14] text-[#848E9C]">
            <tr>
              <th className="px-3 py-2">Event</th>
              <th className="px-3 py-2">HTTP</th>
              <th className="px-3 py-2">Latency</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2 text-right">DLQ Replay</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1E2433]">
            {deliveries.map((d) => (
              <tr key={d.id}>
                <td className="px-3 py-2 mono text-[#EAECEF]">{d.event_type}</td>
                <td className="px-3 py-2 mono text-[#848E9C]">{d.http_status ?? '—'}</td>
                <td className="px-3 py-2 mono text-[#848E9C]">{d.latency_ms ?? 0} ms</td>
                <td className="px-3 py-2 mono text-[#EAECEF]">{d.status}</td>
                <td className="px-3 py-2 text-right">
                  <button
                    type="button"
                    onClick={() => void retry(d.id)}
                    className="inline-flex items-center gap-1 rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 text-[11px] text-[#EAECEF] hover:border-[#3B82F6]"
                  >
                    <RefreshCw className="h-3 w-3" />
                    Replay
                  </button>
                </td>
              </tr>
            ))}
            {deliveries.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-center text-[#848E9C]">
                  No webhook deliveries recorded yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
