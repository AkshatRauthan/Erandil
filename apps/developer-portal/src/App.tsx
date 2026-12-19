import { useEffect, useState } from 'react';
import {
  ChevronRight,
  HelpCircle,
  Moon,
  Search,
  Shield,
  Sparkles,
  Sun,
} from 'lucide-react';
import { AssistantDialog } from './components/AssistantDialog';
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
import { ChangelogsPage } from './pages/ChangelogsPage';
import { DocsGuidePage } from './pages/DocsGuidePage';
import { HomeLandingPage } from './pages/HomeLandingPage';
import { OverviewPage } from './pages/OverviewPage';
import { QueueOpsPage } from './pages/QueueOpsPage';
import { RecipesPage } from './pages/RecipesPage';
import { ReferencePage } from './pages/ReferencePage';
import { SdksPage } from './pages/SdksPage';
import { StrategiesPage } from './pages/StrategiesPage';
import { TradingViewWizard } from './pages/TradingViewWizard';
import { WebhooksPage } from './pages/WebhooksPage';
import { WebSocketInspectorPage } from './pages/WebSocketInspectorPage';
import type {
  PortalEnvironment,
  PortalRoute,
  PortalTheme,
  SampleLanguage,
  SystemTelemetryResponse,
} from './types';

const THEME_KEY = 'erandil_docs_theme';

const DOCS_TABS: Array<{ route: PortalRoute; label: string }> = [
  { route: 'docs', label: 'Docs' },
  { route: 'explorer', label: 'API Reference' },
  { route: 'sdks', label: 'SDKs' },
  { route: 'recipes', label: 'Recipes' },
  { route: 'changelogs', label: 'Changelogs' },
];

const CONSOLE_TABS: Array<{ route: PortalRoute; label: string }> = [
  { route: 'overview', label: 'Overview' },
  { route: 'keys', label: 'API Keys' },
  { route: 'streams', label: 'WebSockets' },
  { route: 'webhooks', label: 'Webhooks' },
  { route: 'tradingview', label: 'TradingView' },
  { route: 'strategies', label: 'Algos' },
  { route: 'queue', label: 'Queue' },
  { route: 'reference', label: 'Fees & Health' },
];

const CONSOLE_ROUTES = new Set<PortalRoute>(CONSOLE_TABS.map((t) => t.route));

export function App() {
  const [route, setRoute] = useState<PortalRoute>('home');
  const [targetId, setTargetId] = useState<string | undefined>(undefined);
  const [theme, setTheme] = useState<PortalTheme>(() =>
    localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light'
  );
  const [env, setEnv] = useState<PortalEnvironment>(() => getStoredEnv());
  const [lang, setLang] = useState<SampleLanguage>(() => getStoredLang());
  const [jwt, setJwt] = useState<string>(() => getStoredJwt());
  const [apiKey, setApiKey] = useState<string>(() => getStoredApiKey());

  const [paletteOpen, setPaletteOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantPrompt, setAssistantPrompt] = useState<string | undefined>(undefined);
  const [vaultOpen, setVaultOpen] = useState(false);
  const [telemetry, setTelemetry] = useState<SystemTelemetryResponse | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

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

  const handleNavigate = (nextRoute: PortalRoute, nextTargetId?: string) => {
    setRoute(nextRoute);
    setTargetId(nextTargetId);
    window.scrollTo({ top: 0 });
  };

  const openAssistant = (prompt?: string) => {
    setAssistantPrompt(prompt);
    setAssistantOpen(true);
  };

  // Global Ctrl+K / Cmd+K search & Ctrl+I Ask Assistant
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') {
        e.preventDefault();
        setAssistantOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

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
    const id = window.setInterval(() => void poll(), 10_000);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, []);

  const inConsole = CONSOLE_ROUTES.has(route);

  return (
    <div
      className="flex min-h-screen flex-col"
      style={{ backgroundColor: 'var(--bg-page)', color: 'var(--text-body)' }}
    >
      {/* Exact Coinbase CDP 2-Tier Sticky Header (96px: 56px Row 1 + 40px Row 2) */}
      <header
        className="sticky top-0 z-30 border-b backdrop-blur"
        style={{
          backgroundColor: 'var(--bg-header)',
          borderColor: 'var(--border-hairline)',
        }}
      >
        {/* Row 1 (56px) */}
        <div className="mx-auto flex h-[56px] max-w-[1480px] items-center justify-between gap-3 px-4 lg:px-6">
          {/* Left: Logo + DOCS wordmark */}
          <button
            type="button"
            onClick={() => handleNavigate('home')}
            className="flex shrink-0 items-center gap-2.5"
          >
            <img
              src="/erandil-logo.png"
              alt="Erandil logo"
              className="h-7 w-7 rounded-full object-cover"
            />
            <span
              className="text-[15px] font-bold tracking-tight"
              style={{ color: 'var(--text-primary)' }}
            >
              DOCS
            </span>
          </button>

          {/* Center: Pill Search + Pill Ask Assistant */}
          <div className="hidden flex-1 items-center justify-center gap-2 md:flex">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              className="flex h-9 w-[240px] items-center justify-between rounded-full px-3.5 text-[13px] transition-colors lg:w-[270px]"
              style={{
                backgroundColor: 'var(--bg-pill)',
                color: 'var(--text-muted)',
              }}
            >
              <span className="flex items-center gap-2">
                <Search className="h-3.5 w-3.5" />
                Search...
              </span>
              <kbd className="mono text-[11px] font-medium" style={{ color: 'var(--text-faint)' }}>
                Ctrl K
              </kbd>
            </button>

            <button
              type="button"
              onClick={() => openAssistant()}
              className="flex h-9 items-center gap-2 rounded-full px-3.5 text-[13px] transition-colors"
              style={{
                backgroundColor: 'var(--bg-pill)',
                color: 'var(--text-muted)',
              }}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Ask Assistant</span>
              <kbd className="mono text-[11px] font-medium" style={{ color: 'var(--text-faint)' }}>
                Ctrl+I
              </kbd>
            </button>
          </div>

          {/* Right: Get help + Dev portal > + Theme Toggle */}
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setPaletteOpen(true)}
              aria-label="Search"
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl md:hidden"
              style={{ backgroundColor: 'var(--bg-pill)', color: 'var(--text-muted)' }}
            >
              <Search className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={() => handleNavigate('docs', 'troubleshooting')}
              className="hidden h-9 items-center gap-1.5 rounded-xl px-3 text-[13px] font-semibold transition-colors sm:inline-flex"
              style={{
                backgroundColor: 'var(--bg-pill)',
                color: 'var(--text-primary)',
              }}
            >
              <HelpCircle className="h-3.5 w-3.5" />
              Get help
            </button>

            <button
              type="button"
              onClick={() => handleNavigate(inConsole ? 'home' : 'overview')}
              className="inline-flex h-9 items-center gap-1 rounded-xl px-3.5 text-[13px] font-semibold text-white transition-colors"
              style={{ backgroundColor: 'var(--primary-cta)' }}
              onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--primary-cta-hover)')}
              onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'var(--primary-cta)')}
            >
              {inConsole ? 'Docs home' : 'Dev portal'}
              <ChevronRight className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
              aria-label="Change theme preference"
              title={`Switch to ${theme === 'light' ? 'dark' : 'light'} mode`}
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl transition-colors"
              style={{
                backgroundColor: 'var(--bg-pill)',
                color: 'var(--text-heading)',
              }}
            >
              {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {/* Row 2 (40px): Navigation Tabs + Optional Console Auth Bar */}
        <div
          className="border-t"
          style={{ borderColor: 'var(--border-hairline)' }}
        >
          <div className="mx-auto flex h-[40px] max-w-[1480px] items-center justify-between gap-4 overflow-x-auto px-4 lg:px-6">
            <nav
              aria-label={inConsole ? 'Dev portal console navigation' : 'Primary documentation navigation'}
              className={`flex h-full shrink-0 items-center ${inConsole ? 'gap-4' : 'gap-5'}`}
            >
              {(inConsole ? CONSOLE_TABS : DOCS_TABS).map((tab) => {
                const active =
                  route === tab.route || (!inConsole && route === 'home' && tab.route === 'docs');
                return (
                  <button
                    key={tab.route}
                    type="button"
                    onClick={() => handleNavigate(tab.route)}
                    className={`relative flex h-full shrink-0 items-center whitespace-nowrap text-[13px] transition-colors ${
                      active ? 'font-semibold' : 'font-medium hover:opacity-100'
                    }`}
                    style={{
                      color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
                    }}
                  >
                    {tab.label}
                    {active && (
                      <span
                        className="absolute inset-x-0 bottom-0 h-[2px] rounded-full"
                        style={{ backgroundColor: 'var(--primary)' }}
                      />
                    )}
                  </button>
                );
              })}
            </nav>

            {inConsole && (
              <div className="flex shrink-0 items-center gap-2">
                <select
                  aria-label="Console environment"
                  value={env}
                  onChange={(e) => handleEnvChange(e.target.value as PortalEnvironment)}
                  className="hidden h-7 shrink-0 rounded-lg border px-2 py-0 mono text-[10.5px] font-semibold leading-7 sm:block"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-heading)',
                  }}
                >
                  <option value="LIVE_PAPER">LIVE_PAPER</option>
                  <option value="REPLAY_SANDBOX">REPLAY</option>
                </select>
                <input
                  type="password"
                  value={jwt}
                  onChange={(e) => handleSaveJwt(e.target.value)}
                  placeholder="Paste Bearer JWT..."
                  aria-label="Bearer JWT"
                  className="h-7 w-36 rounded-lg border px-2.5 mono text-[10.5px] focus:outline-none"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
                <button
                  type="button"
                  onClick={() => setVaultOpen(true)}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-semibold"
                  style={{
                    backgroundColor: jwt || apiKey ? 'var(--bg-callout-success)' : 'var(--bg-surface)',
                    borderColor: jwt || apiKey ? 'var(--border-callout-success)' : 'var(--border-default)',
                    color: jwt || apiKey ? 'var(--text-callout-success)' : 'var(--text-heading)',
                  }}
                >
                  <Shield className="h-3 w-3" />
                  Vault
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="min-w-0 flex-1">
        {route === 'home' && (
          <HomeLandingPage telemetry={telemetry} onNavigate={handleNavigate} />
        )}
        {route === 'docs' && (
          <DocsGuidePage
            initialDocId={targetId}
            onSelectDoc={(id) => setTargetId(id)}
            onAskAssistant={openAssistant}
          />
        )}
        {route === 'explorer' && (
          <ApiExplorerPage
            lang={lang}
            onLangChange={handleLangChange}
            apiKey={apiKey}
            initialEndpointId={targetId ?? null}
            onAskAssistant={openAssistant}
          />
        )}
        {route === 'sdks' && <SdksPage />}
        {route === 'recipes' && <RecipesPage initialRecipeId={targetId} />}
        {route === 'changelogs' && <ChangelogsPage />}

        {route === 'overview' && (
          <OverviewPage
            env={env}
            hasJwt={Boolean(jwt.trim())}
            onNavigate={handleNavigate}
            onOpenVault={() => setVaultOpen(true)}
          />
        )}
        {route === 'keys' && (
          <ApiKeysPage env={env} onUseKey={(k) => handleSaveApiKey(k)} />
        )}
        {route === 'streams' && <WebSocketInspectorPage apiKey={apiKey} />}
        {route === 'webhooks' && <WebhooksPage />}
        {route === 'tradingview' && <TradingViewWizard />}
        {route === 'strategies' && <StrategiesPage />}
        {route === 'queue' && <QueueOpsPage />}
        {route === 'reference' && <ReferencePage />}
      </main>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onNavigate={handleNavigate}
      />

      <AssistantDialog
        open={assistantOpen}
        initialPrompt={assistantPrompt}
        onClose={() => {
          setAssistantOpen(false);
          setAssistantPrompt(undefined);
        }}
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
