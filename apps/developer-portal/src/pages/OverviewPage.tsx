import { useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Bot,
  Cpu,
  KeyRound,
  Layers,
  Radio,
  ShieldCheck,
  Webhook,
} from 'lucide-react';
import { MethodBadge } from '../components/MethodBadge';
import { devFetch, formatRelativeTime } from '../lib/api';
import type {
  DeveloperTelemetryResponse,
  PortalEnvironment,
  PortalRoute,
  SystemTelemetryResponse,
} from '../types';

interface OverviewPageProps {
  env: PortalEnvironment;
  hasJwt: boolean;
  onNavigate: (route: PortalRoute, targetId?: string) => void;
  onOpenVault: () => void;
}

export function OverviewPage({ env, hasJwt, onNavigate, onOpenVault }: OverviewPageProps) {
  const [sysTel, setSysTel] = useState<SystemTelemetryResponse | null>(null);
  const [devTel, setDevTel] = useState<DeveloperTelemetryResponse | null>(null);

  useEffect(() => {
    let active = true;
    const load = () => {
      fetch('/api/v1/system/telemetry')
        .then((r) => (r.ok ? r.json() : null))
        .then((d: SystemTelemetryResponse | null) => {
          if (active && d) setSysTel(d);
        })
        .catch(() => {});

      if (hasJwt) {
        devFetch<DeveloperTelemetryResponse>('/api/v1/developer/telemetry')
          .then((d) => {
            if (active) setDevTel(d);
          })
          .catch(() => {});
      }
    };
    load();
    const id = window.setInterval(load, 10_000);
    return () => {
      active = false;
      window.clearInterval(id);
    };
  }, [hasJwt]);

  const kpis = [
    {
      label: 'Requests (24h)',
      value: devTel ? devTel.total_requests_24h.toLocaleString() : '—',
      sub: devTel ? `${devTel.success_rate_pct.toFixed(1)}% HTTP 2xx` : 'Add JWT to inspect logs',
      icon: Activity,
    },
    {
      label: 'API Latency (p50 / p95)',
      value: devTel ? `${Math.round(devTel.p50_latency_ms)} / ${Math.round(devTel.p95_latency_ms)} ms` : '—',
      sub: 'Measured across REST middleware',
      icon: Layers,
    },
    {
      label: 'Active Keys · Live Quotes',
      value: `${devTel?.active_keys ?? 0} · ${sysTel?.quotes_active ?? 0}`,
      sub: env === 'LIVE_PAPER' ? 'LIVE_PAPER environment' : 'REPLAY_SANDBOX environment',
      icon: KeyRound,
    },
    {
      label: 'Queue · Running Algos',
      value: sysTel ? `${sysTel.queued_orders} · ${sysTel.active_strategies}` : '—',
      sub: sysTel?.ws_connected ? 'WS multiplex gateway LIVE' : 'Gateway checking',
      icon: Cpu,
    },
  ];

  const tools: Array<{ label: string; desc: string; route: PortalRoute; icon: typeof KeyRound }> = [
    { label: 'Apps & API Keys', desc: 'RBAC scopes, CIDR allowlists & rotation', route: 'keys', icon: KeyRound },
    { label: 'WebSocket Inspector', desc: 'Live /ws/v1/stream client & RTT', route: 'streams', icon: Activity },
    { label: 'Webhooks & DLQ', desc: 'HMAC signatures, pings & retry queue', route: 'webhooks', icon: Webhook },
    { label: 'TradingView Bridge', desc: 'PineScript v5 alerts & inbound tokens', route: 'tradingview', icon: Radio },
    { label: 'Deployed Algos', desc: 'StrategyRunner logs & kill-all', route: 'strategies', icon: Bot },
    { label: 'Order Queue & DLQ', desc: 'p50/p95/p99 µs latency telemetry', route: 'queue', icon: Layers },
  ];

  return (
    <div className="mx-auto max-w-[1180px] space-y-8 px-6 py-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b pb-5" style={{ borderColor: 'var(--border-hairline)' }}>
        <div className="space-y-1">
          <div className="text-xs font-semibold" style={{ color: 'var(--primary)' }}>
            DEV PORTAL CONSOLE · {env}
          </div>
          <h1 className="text-2xl font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            Console Overview &amp; Telemetry
          </h1>
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            Manage scoped API credentials, inspect live streams, monitor queued orders, and test
            webhooks.
          </p>
        </div>
        <button
          type="button"
          onClick={onOpenVault}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl border px-3.5 text-xs font-semibold transition-colors hover:opacity-80"
          style={{
            backgroundColor: hasJwt ? 'var(--bg-callout-success)' : 'var(--bg-surface)',
            borderColor: hasJwt ? 'var(--border-callout-success)' : 'var(--border-default)',
            color: hasJwt ? 'var(--text-callout-success)' : 'var(--text-primary)',
          }}
        >
          <ShieldCheck className="h-3.5 w-3.5" />
          {hasJwt ? 'JWT Configured' : 'Configure Credentials'}
        </button>
      </div>

      {/* KPI Strip */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {kpis.map((k) => {
          const Icon = k.icon;
          return (
            <div
              key={k.label}
              className="rounded-2xl border p-5"
              style={{
                backgroundColor: 'var(--bg-card)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                  {k.label}
                </span>
                <Icon className="h-4 w-4" style={{ color: 'var(--primary)' }} />
              </div>
              <div className="mt-2 mono text-2xl font-bold" style={{ color: 'var(--text-primary)' }}>
                {k.value}
              </div>
              <div className="mt-1 text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                {k.sub}
              </div>
            </div>
          );
        })}
      </div>

      {/* Console Tool Grid */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {tools.map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.route}
              type="button"
              onClick={() => onNavigate(t.route)}
              className="group flex items-start gap-3 rounded-2xl border p-4 text-left transition-all hover:shadow-sm"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
              }}
            >
              <div
                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
                style={{ backgroundColor: 'var(--bg-active-nav)', color: 'var(--primary)' }}
              >
                <Icon className="h-4 w-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {t.label}
                  </span>
                  <ArrowRight
                    className="h-3.5 w-3.5 shrink-0 transition-transform group-hover:translate-x-0.5"
                    style={{ color: 'var(--text-faint)' }}
                  />
                </div>
                <p className="mt-0.5 text-xs" style={{ color: 'var(--text-secondary)' }}>
                  {t.desc}
                </p>
              </div>
            </button>
          );
        })}
      </div>

      {/* Recent API Request Logs */}
      <section
        className="overflow-hidden rounded-2xl border"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
        }}
      >
        <div
          className="flex items-center justify-between border-b px-5 py-3.5"
          style={{
            borderColor: 'var(--border-hairline)',
            backgroundColor: 'var(--bg-subtle)',
          }}
        >
          <h2 className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--text-heading)' }}>
            Recent API Request Logs (24h)
          </h2>
          <span className="mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {devTel?.recent_logs.length ?? 0} entries
          </span>
        </div>

        {!devTel || devTel.recent_logs.length === 0 ? (
          <div className="p-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            {hasJwt
              ? 'No API key requests logged in the last 24 hours.'
              : 'Paste a Bearer JWT in the header or click Configure Credentials to view request logs.'}
          </div>
        ) : (
          <div className="table-wrapper" role="region" aria-label="API request logs" tabIndex={0}>
            <table className="w-full text-left text-xs">
              <thead>
                <tr>
                  {['Method', 'Path', 'Key Prefix', 'Status', 'Latency', 'When'].map((h) => (
                    <th
                      key={h}
                      className="border-b px-4 py-2.5 text-[10.5px] font-semibold uppercase tracking-wider"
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
                {devTel.recent_logs.slice(0, 15).map((log) => (
                  <tr key={log.id}>
                    <td className="px-4 py-2.5">
                      <MethodBadge
                        method={
                          (['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(log.method)
                            ? log.method
                            : 'GET') as 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
                        }
                      />
                    </td>
                    <td className="px-4 py-2.5 mono font-medium" style={{ color: 'var(--text-primary)' }}>
                      {log.path}
                    </td>
                    <td className="px-4 py-2.5 mono" style={{ color: 'var(--text-muted)' }}>
                      {log.key_prefix ?? 'JWT'}
                    </td>
                    <td
                      className="px-4 py-2.5 mono font-semibold"
                      style={{ color: log.status_code < 400 ? '#16a34a' : '#dc2626' }}
                    >
                      {log.status_code}
                    </td>
                    <td className="px-4 py-2.5 mono" style={{ color: 'var(--text-secondary)' }}>
                      {log.latency_ms.toFixed(1)} ms
                    </td>
                    <td className="px-4 py-2.5 mono" style={{ color: 'var(--text-muted)' }}>
                      {formatRelativeTime(log.ts)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
