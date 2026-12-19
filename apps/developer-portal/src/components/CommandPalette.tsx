import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, BookOpen, Code2, Search, Terminal, X } from 'lucide-react';
import { ENDPOINT_CATALOG } from '../lib/endpointCatalog';
import { DOC_PAGES, RECIPES } from '../lib/docsContent';
import type { PortalRoute } from '../types';
import { MethodBadge } from './MethodBadge';

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onNavigate: (route: PortalRoute, targetId?: string) => void;
}

const CONSOLE_ITEMS: Array<{ route: PortalRoute; label: string; desc: string }> = [
  { route: 'overview', label: 'Developer Console Overview', desc: 'Live telemetry KPIs & API request logs' },
  { route: 'keys', label: 'Apps & API Keys', desc: 'RBAC scopes, CIDR allowlists, rotate & revoke' },
  { route: 'streams', label: 'WebSocket Inspector', desc: 'Real-time /ws/v1/stream client & channel chips' },
  { route: 'webhooks', label: 'Webhooks & DLQ', desc: 'Outbound pings, delivery logs, DLQ replay & HMAC verifier' },
  { route: 'tradingview', label: 'TradingView Bridge', desc: 'PineScript v5 alerts & /api/v1/webhooks/inbound' },
  { route: 'strategies', label: 'Deployed Algos', desc: 'Live StrategyRunner status, logs & kill-all' },
  { route: 'queue', label: 'Order Queue & DLQ', desc: 'p50/p95/p99 µs latency & dead-letter retries' },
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

  const filteredDocs = useMemo(
    () =>
      DOC_PAGES.filter(
        (d) =>
          !q ||
          d.title.toLowerCase().includes(q) ||
          d.category.toLowerCase().includes(q) ||
          d.lead.toLowerCase().includes(q)
      ).slice(0, 6),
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
      ).slice(0, 7),
    [q]
  );

  const filteredRecipes = useMemo(
    () =>
      RECIPES.filter(
        (r) =>
          !q ||
          r.title.toLowerCase().includes(q) ||
          r.summary.toLowerCase().includes(q) ||
          r.tags.some((t) => t.toLowerCase().includes(q))
      ).slice(0, 4),
    [q]
  );

  const filteredConsole = useMemo(
    () =>
      CONSOLE_ITEMS.filter(
        (p) => !q || p.label.toLowerCase().includes(q) || p.desc.toLowerCase().includes(q)
      ).slice(0, 5),
    [q]
  );

  return (
    <dialog
      ref={ref}
      aria-label="Search documentation, APIs, and console"
      onClose={onClose}
      {...({ closedby: 'any' } as Record<string, string>)}
    >
      <div
        className="overflow-hidden rounded-2xl border shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
        }}
      >
        <div
          className="flex items-center gap-2.5 border-b px-4 py-3"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <Search className="h-4 w-4" style={{ color: 'var(--text-muted)' }} />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search docs, REST endpoints, recipes, or console..."
            className="flex-1 bg-transparent text-sm focus:outline-none"
            style={{ color: 'var(--text-primary)' }}
          />
          <button
            type="button"
            onClick={() => ref.current?.close()}
            aria-label="Close search"
            className="rounded-lg p-1 hover:opacity-75"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[440px] space-y-4 overflow-y-auto p-3">
          {filteredDocs.length > 0 && (
            <div>
              <div
                className="mb-1.5 px-2 text-[10.5px] font-semibold uppercase tracking-wider"
                style={{ color: 'var(--text-faint)' }}
              >
                Documentation
              </div>
              <div className="space-y-0.5">
                {filteredDocs.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => {
                      onNavigate('docs', d.id);
                      ref.current?.close();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs transition-colors hover:opacity-85"
                    style={{ color: 'var(--text-heading)' }}
                    onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--bg-subtle)')}
                    onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
                  >
                    <BookOpen className="h-4 w-4 shrink-0" style={{ color: 'var(--primary)' }} />
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold">{d.title}</div>
                      <div className="truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {d.category} · {d.lead}
                      </div>
                    </div>
                    <ArrowRight className="h-3.5 w-3.5" style={{ color: 'var(--text-faint)' }} />
                  </button>
                ))}
              </div>
            </div>
          )}

          {filteredEndpoints.length > 0 && (
            <div>
              <div
                className="mb-1.5 px-2 text-[10.5px] font-semibold uppercase tracking-wider"
                style={{ color: 'var(--text-faint)' }}
              >
                API Reference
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
                    className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs transition-colors"
                    style={{ color: 'var(--text-heading)' }}
                    onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--bg-subtle)')}
                    onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
                  >
                    <MethodBadge method={ep.method} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate mono text-[11.5px] font-medium">{ep.path}</div>
                      <div className="truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {ep.summary}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {filteredRecipes.length > 0 && (
            <div>
              <div
                className="mb-1.5 px-2 text-[10.5px] font-semibold uppercase tracking-wider"
                style={{ color: 'var(--text-faint)' }}
              >
                Recipes
              </div>
              <div className="space-y-0.5">
                {filteredRecipes.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => {
                      onNavigate('recipes', r.id);
                      ref.current?.close();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs transition-colors"
                    style={{ color: 'var(--text-heading)' }}
                    onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--bg-subtle)')}
                    onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
                  >
                    <Code2 className="h-4 w-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold">{r.title}</div>
                      <div className="truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {r.summary}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {filteredConsole.length > 0 && (
            <div>
              <div
                className="mb-1.5 px-2 text-[10.5px] font-semibold uppercase tracking-wider"
                style={{ color: 'var(--text-faint)' }}
              >
                Dev Portal Console
              </div>
              <div className="space-y-0.5">
                {filteredConsole.map((p) => (
                  <button
                    key={p.route}
                    type="button"
                    onClick={() => {
                      onNavigate(p.route);
                      ref.current?.close();
                    }}
                    className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs transition-colors"
                    style={{ color: 'var(--text-heading)' }}
                    onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--bg-subtle)')}
                    onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
                  >
                    <Terminal className="h-4 w-4 shrink-0" style={{ color: 'var(--text-muted)' }} />
                    <div className="min-w-0 flex-1">
                      <div className="font-semibold">{p.label}</div>
                      <div className="truncate text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {p.desc}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
