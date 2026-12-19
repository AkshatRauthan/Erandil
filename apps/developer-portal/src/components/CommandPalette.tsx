import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Search, X } from 'lucide-react';
import { ENDPOINT_CATALOG } from '../lib/endpointCatalog';
import type { PortalRoute } from '../types';
import { MethodBadge } from './MethodBadge';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (route: PortalRoute, endpointId?: string) => void;
}

const NAV_ITEMS: Array<{ route: PortalRoute; label: string; desc: string }> = [
  { route: 'overview', label: 'Overview & Telemetry', desc: '4-step onboarding, live API KPIs & request log' },
  { route: 'keys', label: 'Apps & API Keys', desc: 'RBAC scopes, CIDR allowlists, rotate & revoke' },
  { route: 'explorer', label: 'API Explorer (3-Col)', desc: 'OpenAPI 3.1 live sandbox & multi-language snippets' },
  { route: 'streams', label: 'WebSocket Inspector', desc: 'Real-time /ws/v1/stream client & channel chips' },
  { route: 'webhooks', label: 'Webhooks & HMAC Studio', desc: 'Outbound pings, delivery logs, DLQ replay & verifier' },
  { route: 'tradingview', label: 'TradingView Bridge', desc: 'PineScript v5 alert JSON & /api/v1/webhooks/inbound' },
  { route: 'strategies', label: 'Deployed Algos', desc: 'Live StrategyRunner status, logs & emergency kill-all' },
  { route: 'queue', label: 'Order Queue & DLQ', desc: 'p50/p95/p99 µs latency & dead-letter retries' },
  { route: 'sdks', label: 'SDKs & Error Matrix', desc: 'erandil-py, @erandil/sdk & RMS rejection codes' },
  { route: 'reference', label: 'Segment & Fee Specs', desc: 'NSE/NFO STT/GST, US IEX, Crypto 8h funding & health' },
];

export function CommandPalette({ open, onClose, onNavigate }: CommandPaletteProps) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      setQuery('');
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  // Fallback light-dismiss when closedby isn't supported
  useEffect(() => {
    const dlg = ref.current;
    if (!dlg || 'closedBy' in HTMLDialogElement.prototype) return;
    let pressedOutside = false;
    const isOutside = (e: PointerEvent) => {
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    const onDown = (e: PointerEvent) => {
      pressedOutside = isOutside(e);
    };
    const onUp = (e: PointerEvent) => {
      if (pressedOutside && isOutside(e)) dlg.close();
    };
    dlg.addEventListener('pointerdown', onDown);
    dlg.addEventListener('pointerup', onUp);
    return () => {
      dlg.removeEventListener('pointerdown', onDown);
      dlg.removeEventListener('pointerup', onUp);
    };
  }, []);

  const q = query.trim().toLowerCase();
  const filteredPages = useMemo(
    () => NAV_ITEMS.filter((p) => !q || p.label.toLowerCase().includes(q) || p.desc.toLowerCase().includes(q)),
    [q]
  );
  const filteredEndpoints = useMemo(
    () =>
      ENDPOINT_CATALOG.filter(
        (ep) =>
          !q ||
          ep.path.toLowerCase().includes(q) ||
          ep.summary.toLowerCase().includes(q) ||
          ep.category.toLowerCase().includes(q) ||
          ep.method.toLowerCase().includes(q)
      ).slice(0, 8),
    [q]
  );

  return (
    <dialog
      ref={ref}
      aria-label="Quick search commands and endpoints"
      onClose={onClose}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div className="overflow-hidden rounded-xl border border-[#2C384E] bg-[#0E131B] shadow-2xl">
        <div className="flex items-center gap-2.5 border-b border-[#1E2736] px-4 py-3">
          <Search className="h-4 w-4 text-[#8B96A8]" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to page, API endpoint, or feature..."
            className="flex-1 bg-transparent text-sm text-[#EAECEF] placeholder-[#5D687B] focus:outline-none"
          />
          <button
            type="button"
            onClick={() => ref.current?.close()}
            aria-label="Close search"
            className="rounded p-1 text-[#8B96A8] hover:bg-[#141B26] hover:text-[#EAECEF]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[420px] space-y-4 overflow-y-auto p-3">
          {filteredPages.length > 0 && (
            <div>
              <div className="mb-1.5 px-2 text-[10px] font-bold uppercase tracking-wider text-[#5D687B]">
                Console Pages
              </div>
              <div className="space-y-0.5">
                {filteredPages.map((p) => (
                  <button
                    key={p.route}
                    type="button"
                    onClick={() => {
                      onNavigate(p.route);
                      ref.current?.close();
                    }}
                    className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-xs transition-colors hover:bg-[#141B26]"
                  >
                    <div>
                      <div className="font-semibold text-[#EAECEF]">{p.label}</div>
                      <div className="text-[11px] text-[#8B96A8]">{p.desc}</div>
                    </div>
                    <ArrowRight className="h-3.5 w-3.5 text-[#5D687B]" />
                  </button>
                ))}
              </div>
            </div>
          )}

          {filteredEndpoints.length > 0 && (
            <div>
              <div className="mb-1.5 px-2 text-[10px] font-bold uppercase tracking-wider text-[#5D687B]">
                REST API Reference
              </div>
              <div className="space-y-0.5">
                {filteredEndpoints.map((ep) => (
                  <button
                    key={ep.id}
                    type="button"
                    onClick={() => {
                      onNavigate('explorer', ep.id);
                      ref.current?.close();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-xs transition-colors hover:bg-[#141B26]"
                  >
                    <MethodBadge method={ep.method} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate mono text-[11.5px] text-[#EAECEF]">{ep.path}</div>
                      <div className="truncate text-[11px] text-[#8B96A8]">{ep.summary}</div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {filteredPages.length === 0 && filteredEndpoints.length === 0 && (
            <div className="py-8 text-center text-xs text-[#8B96A8]">
              No matching pages or endpoints for &ldquo;{query}&rdquo;.
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
