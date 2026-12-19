import { useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  Code2,
  Cpu,
  KeyRound,
  Layers,
  Radio,
  ShieldCheck,
  Terminal,
  Webhook,
  Zap,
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
  onNavigate: (route: PortalRoute) => void;
  onOpenVault: () => void;
}

const ONBOARDING_STEPS: Array<{
  num: string;
  title: string;
  desc: string;
  cta: string;
  route: PortalRoute;
}> = [
  {
    num: '01',
    title: 'Create App & Key',
    desc: 'Mint a scoped key with segment isolation (EQUITY, FNO, CRYPTO).',
    cta: 'Open Keys',
    route: 'keys',
  },
  {
    num: '02',
    title: 'Verify Auth & RMS',
    desc: 'Test X-Api-Key auth, Token Bucket headers, and Kill-Switch state.',
    cta: 'Test API',
    route: 'explorer',
  },
  {
    num: '03',
    title: 'Stream Live Ticks',
    desc: 'Connect to /ws/v1/stream for sub-ms ticks, orders & algo events.',
    cta: 'Inspect WS',
    route: 'streams',
  },
  {
    num: '04',
    title: 'Automate & Deploy',
    desc: 'Wire TradingView PineScript webhooks or ship erandil-py bots.',
    cta: 'Bridge Setup',
    route: 'tradingview',
  },
];

export function OverviewPage({ env, hasJwt, onNavigate, onOpenVault }: OverviewPageProps) {
  const [sysTel, setSysTel] = useState<SystemTelemetryResponse | null>(null);
  const [devTel, setDevTel] = useState<DeveloperTelemetryResponse | null>(null);

  useEffect(() => {
    let active = true;
    const load = () => {
      devFetch<SystemTelemetryResponse>('/api/v1/system/telemetry')
        .then((d) => {
          if (active) setSysTel(d);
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
      sub: devTel ? `${devTel.success_rate_pct.toFixed(1)}% HTTP 2xx` : 'Sign in for key metrics',
      icon: Activity,
      accent: 'text-[#3B82F6]',
    },
    {
      label: 'API Latency (p50 / p95)',
      value: devTel ? `${devTel.p50_latency_ms.toFixed(1)} / ${devTel.p95_latency_ms.toFixed(1)} ms` : '—',
      sub: 'Redis Token Bucket active',
      icon: Zap,
      accent: 'text-[#F5B700]',
    },
    {
      label: 'Active Keys · Live Quotes',
      value: `${devTel?.active_keys ?? '—'} · ${sysTel?.quotes_active ?? '—'}`,
      sub: sysTel ? `DB Pool ${sysTel.db_pool_idle}/${sysTel.db_pool_size} idle` : 'Checking engine...',
      icon: KeyRound,
      accent: 'text-[#00C896]',
    },
    {
      label: 'Queue · Running Algos',
      value: sysTel ? `${sysTel.queued_orders} · ${sysTel.active_strategies}` : '—',
      sub: sysTel?.ws_connected ? 'WS multiplex gateway LIVE' : 'Gateway checking',
      icon: Cpu,
      accent: 'text-[#22D3EE]',
    },
  ];

  return (
    <div className="mx-auto max-w-[1440px] space-y-6 p-6">
      {/* Fyers v3 + Binance-inspired Technical Grid Hero */}
      <section className="tech-grid-hero relative overflow-hidden rounded-xl border border-[#1E2736] p-6 md:p-8">
        <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-center">
          <div className="max-w-2xl space-y-3">
            <div className="inline-flex items-center gap-2 rounded-full border border-[#3B82F6]/30 bg-[#3B82F6]/10 px-3 py-1 text-[11px] font-semibold text-[#60A5FA]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#00C896]" />
              <span>Erandil API v1 · {env === 'LIVE_PAPER' ? 'Live Paper Cluster' : 'Replay Sandbox'}</span>
            </div>
            <h1 className="text-2xl font-extrabold tracking-tight text-[#EAECEF] md:text-3xl">
              Build institutional trading systems across{' '}
              <span className="text-[#3B82F6]">India</span>,{' '}
              <span className="text-[#00C896]">US</span> &amp;{' '}
              <span className="text-[#F5B700]">Crypto</span>.
            </h1>
            <p className="text-sm leading-relaxed text-[#8B96A8]">
              Deterministic L2 orderbook matching, Redis Lua Token Bucket rate limiting,
              idempotent order placement (<span className="mono text-[#EAECEF]">X-Idempotency-Key</span>),
              SHA-256 hash-chained ledgers, and real-time WebSocket multiplexing — all from one unified API.
            </p>
            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => onNavigate('explorer')}
                className="inline-flex items-center gap-2 rounded-lg bg-[#3B82F6] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#2563EB]"
              >
                <Code2 className="h-4 w-4" />
                Open API Explorer
              </button>
              <button
                type="button"
                onClick={() => onNavigate('keys')}
                className="inline-flex items-center gap-2 rounded-lg border border-[#2C384E] bg-[#141B26] px-4 py-2 text-xs font-semibold text-[#EAECEF] transition-colors hover:border-[#3B82F6]/60"
              >
                <KeyRound className="h-4 w-4 text-[#F5B700]" />
                Manage API Keys
              </button>
              {!hasJwt && (
                <button
                  type="button"
                  onClick={onOpenVault}
                  className="inline-flex items-center gap-2 rounded-lg border border-[#F5B700]/40 bg-[#F5B700]/10 px-4 py-2 text-xs font-semibold text-[#F5B700] hover:bg-[#F5B700]/15"
                >
                  <ShieldCheck className="h-4 w-4" />
                  Connect Session JWT
                </button>
              )}
            </div>
          </div>

          {/* Right Quick Endpoint Telemetry Card */}
          <div className="w-full max-w-sm rounded-lg border border-[#1E2736] bg-[#080C12]/90 p-4 backdrop-blur">
            <div className="mb-3 flex items-center justify-between text-[11px]">
              <span className="font-semibold uppercase tracking-wider text-[#8B96A8]">Endpoints</span>
              <span className="inline-flex items-center gap-1.5 mono text-[#00C896]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#00C896]" />
                OpenAPI 3.1
              </span>
            </div>
            <div className="space-y-2 mono text-[11.5px]">
              <div className="flex items-center justify-between rounded bg-[#0E131B] px-2.5 py-1.5">
                <span className="text-[#8B96A8]">REST Base</span>
                <span className="text-[#EAECEF]">localhost:8080/api/v1</span>
              </div>
              <div className="flex items-center justify-between rounded bg-[#0E131B] px-2.5 py-1.5">
                <span className="text-[#8B96A8]">WebSocket</span>
                <span className="text-[#22D3EE]">ws://localhost:8080/ws/v1</span>
              </div>
              <div className="flex items-center justify-between rounded bg-[#0E131B] px-2.5 py-1.5">
                <span className="text-[#8B96A8]">TradingView</span>
                <span className="text-[#F5B700]">/webhooks/inbound/&#123;tok&#125;</span>
              </div>
              <div className="flex items-center justify-between rounded bg-[#0E131B] px-2.5 py-1.5">
                <span className="text-[#8B96A8]">Auth Header</span>
                <span className="text-[#00C896]">X-Api-Key / Bearer</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 4-Step Interactive Onboarding Strip (Fyers v3) */}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {ONBOARDING_STEPS.map((step) => (
          <button
            key={step.num}
            type="button"
            onClick={() => onNavigate(step.route)}
            className="dev-card-interactive group flex flex-col justify-between rounded-lg p-4 text-left"
          >
            <div>
              <div className="mb-2 flex items-center justify-between">
                <span className="mono text-[11px] font-bold text-[#F5B700]">STEP {step.num}</span>
                <ArrowRight className="h-3.5 w-3.5 text-[#5D687B] transition-transform group-hover:translate-x-0.5 group-hover:text-[#3B82F6]" />
              </div>
              <div className="text-sm font-bold text-[#EAECEF]">{step.title}</div>
              <p className="mt-1 text-xs leading-relaxed text-[#8B96A8]">{step.desc}</p>
            </div>
            <div className="mt-3 text-[11px] font-semibold text-[#3B82F6]">{step.cta} →</div>
          </button>
        ))}
      </section>

      {/* Live Telemetry KPI Strip */}
      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {kpis.map((k) => {
          const Icon = k.icon;
          return (
            <div key={k.label} className="dev-card rounded-lg p-4">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[#8B96A8]">
                  {k.label}
                </span>
                <Icon className={`h-4 w-4 ${k.accent}`} />
              </div>
              <div className="mt-2 mono text-xl font-bold text-[#EAECEF]">{k.value}</div>
              <div className="mt-1 text-[11px] text-[#5D687B]">{k.sub}</div>
            </div>
          );
        })}
      </section>

      {/* Lower Split: Recent API Request Logs + Platform Capability Grid */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="dev-card flex flex-col overflow-hidden rounded-lg xl:col-span-7">
          <div className="flex items-center justify-between border-b border-[#1E2736] px-4 py-3">
            <div>
              <h2 className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
                Recent API Request Logs (24h)
              </h2>
              <p className="text-[11px] text-[#8B96A8]">
                Live audit trail with HTTP codes, latency &amp; rate-limit remaining.
              </p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('queue')}
              className="text-[11px] font-semibold text-[#3B82F6] hover:underline"
            >
              Order Queue Ops →
            </button>
          </div>
          <div className="table-wrapper max-h-72" tabIndex={0} role="region" aria-label="Recent API request logs">
            <table className="text-left text-xs">
              <thead>
                <tr className="border-b border-[#1E2736] text-[10px] uppercase tracking-wider text-[#8B96A8]">
                  <th className="px-4 py-2">Method</th>
                  <th className="px-4 py-2">Path</th>
                  <th className="px-4 py-2">Status</th>
                  <th className="px-4 py-2 text-right">Latency</th>
                  <th className="px-4 py-2 text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2736]">
                {(devTel?.recent_logs ?? []).slice(0, 12).map((log) => (
                  <tr key={log.id} className="hover:bg-[#141B26]/60">
                    <td className="px-4 py-2">
                      <MethodBadge method={log.method} />
                    </td>
                    <td className="px-4 py-2 mono text-[11px] text-[#EAECEF]">{log.path}</td>
                    <td className="px-4 py-2 mono text-[11px]">
                      <span
                        className={
                          log.status_code >= 200 && log.status_code < 300
                            ? 'text-[#00C896]'
                            : log.status_code >= 400
                              ? 'text-[#F87171]'
                              : 'text-[#F5B700]'
                        }
                      >
                        {log.status_code}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-right mono text-[11px] text-[#8B96A8]">
                      {log.latency_ms.toFixed(1)} ms
                    </td>
                    <td className="px-4 py-2 text-right mono text-[11px] text-[#5D687B]">
                      {formatRelativeTime(log.ts)}
                    </td>
                  </tr>
                ))}
                {(!devTel || devTel.recent_logs.length === 0) && (
                  <tr>
                    <td colSpan={5} className="px-4 py-10 text-center text-xs text-[#8B96A8]">
                      {hasJwt
                        ? 'No API key requests recorded in the last 24 hours. Try an endpoint in API Explorer.'
                        : 'Add your Session Bearer JWT in Credentials Vault to view live request logs.'}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:col-span-5">
          {[
            { route: 'streams' as PortalRoute, icon: Radio, color: 'text-[#22D3EE]', title: 'WebSocket Stream', desc: 'Multiplex ticks, order fills & algo heartbeats.' },
            { route: 'webhooks' as PortalRoute, icon: Webhook, color: 'text-[#F5B700]', title: 'Webhooks & HMAC', desc: 'Signed event delivery, ping test & DLQ replay.' },
            { route: 'tradingview' as PortalRoute, icon: Terminal, color: 'text-[#00C896]', title: 'TradingView Bridge', desc: 'PineScript v5 alert JSON & live fire simulator.' },
            { route: 'sdks' as PortalRoute, icon: Layers, color: 'text-[#60A5FA]', title: 'Polyglot SDKs', desc: 'erandil-py (Polars/Pandas) & @erandil/sdk.' },
          ].map((c) => {
            const Icon = c.icon;
            return (
              <button
                key={c.route}
                type="button"
                onClick={() => onNavigate(c.route)}
                className="dev-card-interactive flex flex-col justify-between rounded-lg p-4 text-left"
              >
                <div>
                  <div className="mb-3 inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#1E2736] bg-[#141B26]">
                    <Icon className={`h-4 w-4 ${c.color}`} />
                  </div>
                  <div className="text-sm font-bold text-[#EAECEF]">{c.title}</div>
                  <p className="mt-1 text-xs leading-relaxed text-[#8B96A8]">{c.desc}</p>
                </div>
                <div className="mt-4 inline-flex items-center gap-1 text-[11px] font-semibold text-[#8B96A8]">
                  Launch <ArrowRight className="h-3 w-3" />
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
