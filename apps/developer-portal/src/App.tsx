import { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  BookOpen,
  Bot,
  ChevronLeft,
  ChevronRight,
  Compass,
  KeyRound,
  Layers,
  LayoutDashboard,
  Package,
  Radio,
  Search,
  Shield,
  Webhook,
} from 'lucide-react';
import { CommandPalette } from './components/CommandPalette';
import { CredentialsDialog } from './components/CredentialsDialog';
import {
  getStoredApiKey,
  getStoredEnv,
  getStoredJwt,
  getStoredLang,
  setStoredApiKey,
  setStoredEnv,
  setStoredJwt,
  setStoredLang,
} from './lib/api';
import { ApiExplorerPage } from './pages/ApiExplorerPage';
import { ApiKeysPage } from './pages/ApiKeysPage';
import { OverviewPage } from './pages/OverviewPage';
import { QueueOpsPage } from './pages/QueueOpsPage';
import { ReferencePage } from './pages/ReferencePage';
import { SdksPage } from './pages/SdksPage';
import { StrategiesPage } from './pages/StrategiesPage';
import { TradingViewWizard } from './pages/TradingViewWizard';
import { WebhooksPage } from './pages/WebhooksPage';
import { WebSocketInspectorPage } from './pages/WebSocketInspectorPage';
import type {
  PortalEnvironment,
  PortalRoute,
  SampleLanguage,
  SystemTelemetryResponse,
} from './types';

interface NavGroup {
  label: string;
  items: Array<{
    route: PortalRoute;
    label: string;
    icon: typeof LayoutDashboard;
    badge?: string;
  }>;
}

const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Console',
    items: [
      { route: 'overview', label: 'Overview', icon: LayoutDashboard },
      { route: 'keys', label: 'Apps & API Keys', icon: KeyRound },
    ],
  },
  {
    label: 'APIs & Streams',
    items: [
      { route: 'explorer', label: 'OpenAPI Explorer', icon: Compass, badge: '3.1' },
      { route: 'streams', label: 'WebSocket Inspector', icon: Activity, badge: 'WS' },
    ],
  },
  {
    label: 'Automation',
    items: [
      { route: 'webhooks', label: 'Webhooks & DLQ', icon: Webhook },
      { route: 'tradingview', label: 'TradingView Bridge', icon: Radio },
      { route: 'strategies', label: 'Deployed Algos', icon: Bot },
      { route: 'queue', label: 'Order Queue & DLQ', icon: Layers },
    ],
  },
  {
    label: 'SDKs & Reference',
    items: [
      { route: 'sdks', label: 'SDKs & Error Matrix', icon: Package },
      { route: 'reference', label: 'Segment & Fee Specs', icon: BookOpen },
    ],
  },
];

export function App() {
  const [route, setRoute] = useState<PortalRoute>('overview');
  const [selectedEndpointId, setSelectedEndpointId] = useState<string | undefined>(undefined);
  const [env, setEnv] = useState<PortalEnvironment>(() => getStoredEnv());
  const [lang, setLang] = useState<SampleLanguage>(() => getStoredLang());
  const [jwt, setJwt] = useState<string>(() => getStoredJwt());
  const [apiKey, setApiKey] = useState<string>(() => getStoredApiKey());

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [navFilter, setNavFilter] = useState('');
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [vaultOpen, setVaultOpen] = useState(false);
  const [telemetry, setTelemetry] = useState<SystemTelemetryResponse | null>(null);

  const handleSaveJwt = (val: string) => {
    setJwt(val);
    setStoredJwt(val);
  };

  const handleSaveApiKey = (val: string) => {
    setApiKey(val);
    setStoredApiKey(val);
  };

  const handleEnvChange = (next: PortalEnvironment) => {
    setEnv(next);
    setStoredEnv(next);
  };

  const handleLangChange = (next: SampleLanguage) => {
    setLang(next);
    setStoredLang(next);
  };

  const handleNavigate = (nextRoute: PortalRoute, endpointId?: string) => {
    setRoute(nextRoute);
    if (endpointId) setSelectedEndpointId(endpointId);
    window.scrollTo({ top: 0 });
  };

  // Global Cmd+K / Ctrl+K and '/' shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
        return;
      }
      if (
        e.key === '/' &&
        !paletteOpen &&
        !vaultOpen &&
        !(e.target instanceof HTMLInputElement) &&
        !(e.target instanceof HTMLTextAreaElement) &&
        !(e.target instanceof HTMLSelectElement)
      ) {
        e.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [paletteOpen, vaultOpen]);

  // Poll public system telemetry for status dot
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const res = await fetch('/api/v1/system/telemetry');
        if (res.ok && alive) {
          setTelemetry((await res.json()) as SystemTelemetryResponse);
        } else if (alive) {
          setTelemetry(null);
        }
      } catch {
        if (alive) setTelemetry(null);
      }
    };
    void poll();
    const id = window.setInterval(() => void poll(), 10000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  const filteredGroups = useMemo(() => {
    const q = navFilter.trim().toLowerCase();
    if (!q) return NAV_GROUPS;
    return NAV_GROUPS.map((g) => ({
      ...g,
      items: g.items.filter((i) => i.label.toLowerCase().includes(q)),
    })).filter((g) => g.items.length > 0);
  }, [navFilter]);

  const apiHealthy = telemetry !== null;
  const wsLive = telemetry?.ws_connected ?? false;

  return (
    <div className="flex min-h-screen flex-col bg-[#080B10] text-[#EAECEF]">
      {/* 2-Tier Institutional Header */}
      <header className="sticky top-0 z-30 border-b border-[#1E2736] bg-[#0B0F17]/95 backdrop-blur">
        {/* Tier 1: Primary Bar (52px) */}
        <div className="flex h-[52px] items-center justify-between gap-3 px-4">
          <div className="flex min-w-0 items-center gap-3">
            <button
              type="button"
              onClick={() => handleNavigate('overview')}
              className="flex shrink-0 items-center gap-2.5 text-left"
            >
              <img
                src="/erandil-logo.png"
                alt="Erandil logo"
                className="h-7 w-7 rounded-md border border-[#1E2736] object-cover"
              />
              <div className="leading-none">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-extrabold tracking-tight text-[#EAECEF]">
                    ERANDIL
                  </span>
                  <span className="rounded bg-[#F5B700]/15 px-1.5 py-0.5 mono text-[9.5px] font-bold tracking-wider text-[#F5B700]">
                    DEV
                  </span>
                </div>
                <div className="mt-0.5 text-[10px] text-[#8B96A8]">Algorithmic API Platform</div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="hidden h-8 w-56 items-center justify-between rounded-md border border-[#1E2736] bg-[#0E131B] px-2.5 text-xs text-[#8B96A8] transition-colors hover:border-[#2C384E] hover:text-[#EAECEF] md:flex"
            >
              <span className="flex items-center gap-2">
                <Search className="h-3.5 w-3.5" />
                Search docs &amp; APIs
              </span>
              <kbd className="rounded border border-[#2C384E] bg-[#141B26] px-1.5 py-0.5 mono text-[10px] text-[#8B96A8]">
                ⌘K
              </kbd>
            </button>
          </div>

          <div className="flex items-center gap-2.5">
            {/* Environment Switcher */}
            <div className="hidden items-center rounded-md border border-[#1E2736] bg-[#0E131B] p-0.5 sm:flex">
              {(['LIVE_PAPER', 'REPLAY_SANDBOX'] as const).map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => handleEnvChange(item)}
                  className={`rounded px-2 py-1 mono text-[10px] font-semibold transition-colors ${
                    env === item
                      ? item === 'LIVE_PAPER'
                        ? 'bg-[#00C896]/15 text-[#00C896]'
                        : 'bg-[#F5B700]/15 text-[#F5B700]'
                      : 'text-[#8B96A8] hover:text-[#EAECEF]'
                  }`}
                >
                  {item === 'LIVE_PAPER' ? 'LIVE_PAPER' : 'REPLAY'}
                </button>
              ))}
            </div>

            {/* Live Status Pill */}
            <button
              type="button"
              onClick={() => handleNavigate('reference')}
              className="hidden shrink-0 items-center gap-1.5 rounded-full border border-[#1E2736] bg-[#0E131B] px-2.5 py-1 mono text-[10px] font-semibold text-[#D6DCE5] hover:border-[#2C384E] md:inline-flex"
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  apiHealthy ? (wsLive ? 'bg-[#00C896]' : 'bg-[#F5B700]') : 'bg-[#F23645]'
                }`}
              />
              {apiHealthy ? (wsLive ? 'WS LIVE' : 'API OK') : 'OFFLINE'}
            </button>

            {/* Sample Language Selector */}
            <div className="hidden items-center rounded-md border border-[#1E2736] bg-[#0E131B] p-0.5 lg:flex">
              {(
                [
                  ['curl', 'cURL'],
                  ['python', 'Python'],
                  ['typescript', 'TS'],
                ] as const
              ).map(([code, label]) => (
                <button
                  key={code}
                  type="button"
                  onClick={() => handleLangChange(code)}
                  className={`rounded px-2 py-1 text-[10.5px] font-semibold transition-colors ${
                    lang === code
                      ? 'bg-[#1E2736] text-[#EAECEF]'
                      : 'text-[#8B96A8] hover:text-[#EAECEF]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Inline JWT Input (always accessible for quick auth & E2E) */}
            <input
              type="password"
              value={jwt}
              onChange={(e) => handleSaveJwt(e.target.value)}
              placeholder="Paste Bearer JWT..."
              aria-label="Bearer JWT"
              className="hidden h-8 w-40 rounded-md border border-[#1E2736] bg-[#080B10] px-2.5 mono text-[11px] text-[#EAECEF] placeholder-[#5D687B] focus:border-[#3B82F6] focus:outline-none sm:block"
            />

            {/* Vault Button */}
            <button
              type="button"
              onClick={() => setVaultOpen(true)}
              className={`inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold transition-colors ${
                jwt || apiKey
                  ? 'border-[#00C896]/40 bg-[#00C896]/10 text-[#00C896] hover:bg-[#00C896]/20'
                  : 'border-[#1E2736] bg-[#141B26] text-[#EAECEF] hover:border-[#3B82F6]/60'
              }`}
            >
              <Shield className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Vault</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Body: Sidebar + Content */}
      <div className="flex min-h-0 flex-1">
        <aside
          className={`shrink-0 border-r border-[#1E2736] bg-[#0B0F17] transition-[width] duration-200 ${
            sidebarOpen ? 'w-[232px]' : 'w-14'
          }`}
        >
          <div className="sticky top-[52px] flex h-[calc(100vh-52px)] flex-col">
            {/* Sidebar filter + collapse */}
            <div className="flex items-center justify-between gap-2 border-b border-[#1E2736] p-2.5">
              {sidebarOpen && (
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-2 top-2 h-3.5 w-3.5 text-[#5D687B]" />
                  <input
                    value={navFilter}
                    onChange={(e) => setNavFilter(e.target.value)}
                    placeholder="Filter menu..."
                    className="h-7 w-full rounded border border-[#1E2736] bg-[#080B10] pl-7 pr-2 text-[11px] text-[#EAECEF] placeholder-[#5D687B] focus:border-[#3B82F6] focus:outline-none"
                  />
                </div>
              )}
              <button
                type="button"
                aria-label={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
                onClick={() => setSidebarOpen((v) => !v)}
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-[#1E2736] bg-[#0E131B] text-[#8B96A8] hover:text-[#EAECEF]"
              >
                {sidebarOpen ? (
                  <ChevronLeft className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
              </button>
            </div>

            <nav aria-label="Developer Portal navigation" className="flex-1 space-y-5 overflow-y-auto p-2.5">
              {filteredGroups.map((group) => (
                <div key={group.label}>
                  {sidebarOpen && (
                    <div className="mb-1.5 px-2.5 text-[10px] font-bold uppercase tracking-wider text-[#5D687B]">
                      {group.label}
                    </div>
                  )}
                  <div className="space-y-0.5">
                    {group.items.map((item) => {
                      const Icon = item.icon;
                      const active = route === item.route;
                      return (
                        <button
                          key={item.route}
                          type="button"
                          title={item.label}
                          onClick={() => handleNavigate(item.route)}
                          className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                            active
                              ? 'border border-[#3B82F6]/30 bg-[#3B82F6]/12 text-[#EAECEF]'
                              : 'border border-transparent text-[#8B96A8] hover:bg-[#141B26] hover:text-[#EAECEF]'
                          }`}
                        >
                          <Icon
                            className={`h-4 w-4 shrink-0 ${
                              active ? 'text-[#3B82F6]' : 'text-[#5D687B]'
                            }`}
                          />
                          {sidebarOpen && (
                            <>
                              <span className="min-w-0 flex-1 truncate">{item.label}</span>
                              {item.badge && (
                                <span className="rounded bg-[#141B26] px-1.5 py-0.5 mono text-[9px] font-bold text-[#8B96A8]">
                                  {item.badge}
                                </span>
                              )}
                            </>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </nav>

            {sidebarOpen && (
              <div className="border-t border-[#1E2736] p-3 text-[10.5px] text-[#5D687B]">
                <div className="flex items-center justify-between">
                  <span>API Spec</span>
                  <span className="mono text-[#8B96A8]">OpenAPI 3.1</span>
                </div>
                <div className="mt-1 flex items-center justify-between">
                  <span>Quotes Active</span>
                  <span className="mono text-[#00C896]">{telemetry?.quotes_active ?? 0}</span>
                </div>
              </div>
            )}
          </div>
        </aside>

        <main className="min-w-0 flex-1">
          {route === 'overview' && (
            <OverviewPage
              env={env}
              hasJwt={Boolean(jwt.trim())}
              onNavigate={handleNavigate}
              onOpenVault={() => setVaultOpen(true)}
            />
          )}
          {route === 'keys' && (
            <ApiKeysPage
              env={env}
              onUseKey={(k) => handleSaveApiKey(k)}
            />
          )}
          {route === 'explorer' && (
            <ApiExplorerPage
              lang={lang}
              onLangChange={handleLangChange}
              apiKey={apiKey}
              initialEndpointId={selectedEndpointId ?? null}
            />
          )}
          {route === 'streams' && <WebSocketInspectorPage apiKey={apiKey} />}
          {route === 'webhooks' && <WebhooksPage />}
          {route === 'tradingview' && <TradingViewWizard />}
          {route === 'strategies' && <StrategiesPage />}
          {route === 'queue' && <QueueOpsPage />}
          {route === 'sdks' && <SdksPage />}
          {route === 'reference' && <ReferencePage />}
        </main>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onNavigate={handleNavigate}
      />

      <CredentialsDialog
        open={vaultOpen}
        jwt={jwt}
        apiKey={apiKey}
        onSaveJwt={handleSaveJwt}
        onSaveApiKey={handleSaveApiKey}
        onClose={() => setVaultOpen(false)}
      />
    </div>
  );
}
