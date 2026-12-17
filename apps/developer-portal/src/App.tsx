import { useState } from 'react';
import { Code2, KeyRound, Terminal, Webhook } from 'lucide-react';
import { ApiKeysPage } from './pages/ApiKeysPage';
import { ApiExplorerPage } from './pages/ApiExplorerPage';
import { WebhooksPage } from './pages/WebhooksPage';
import { TradingViewWizard } from './pages/TradingViewWizard';

type Tab = 'keys' | 'explorer' | 'webhooks' | 'tradingview';

export function App() {
  const [tab, setTab] = useState<Tab>('keys');
  const [jwt, setJwt] = useState(() => localStorage.getItem('erandil_dev_jwt') ?? '');

  const saveJwt = (v: string) => {
    setJwt(v);
    localStorage.setItem('erandil_dev_jwt', v);
  };

  return (
    <div className="flex min-h-screen flex-col bg-[#0B0E14] text-[#EAECEF]">
      <header className="flex h-12 items-center justify-between border-b border-[#1E2433] bg-[#12161F] px-4">
        <div className="flex items-center gap-2">
          <Terminal className="h-4 w-4 text-[#3B82F6]" />
          <span className="text-sm font-bold tracking-wide">ERANDIL DEVELOPER PORTAL</span>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="text-[#848E9C]">Session JWT:</span>
          <input
            type="password"
            value={jwt}
            onChange={(e) => saveJwt(e.target.value)}
            placeholder="Paste Bearer JWT..."
            className="h-7 w-56 rounded border border-[#1E2433] bg-[#0B0E14] px-2 mono text-xs text-[#EAECEF]"
          />
        </div>
      </header>

      <div className="flex flex-1">
        <aside className="w-56 shrink-0 space-y-1 border-r border-[#1E2433] bg-[#12161F] p-3 text-xs">
          {[
            { id: 'keys' as Tab, label: 'API Keys & RBAC', icon: KeyRound },
            { id: 'explorer' as Tab, label: 'OpenAPI Explorer', icon: Code2 },
            { id: 'webhooks' as Tab, label: 'Webhooks & DLQ', icon: Webhook },
            { id: 'tradingview' as Tab, label: 'TradingView Bridge', icon: Terminal },
          ].map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`flex w-full items-center gap-2 rounded px-3 py-2 font-medium ${
                tab === id
                  ? 'bg-[#3B82F6]/15 text-[#3B82F6] ring-1 ring-[#3B82F6]/40'
                  : 'text-[#848E9C] hover:bg-[#171C28] hover:text-[#EAECEF]'
              }`}
            >
              <Icon className="h-4 w-4" />
              {label}
            </button>
          ))}
        </aside>

        <main className="flex-1 p-6">
          {tab === 'keys' && <ApiKeysPage />}
          {tab === 'explorer' && <ApiExplorerPage />}
          {tab === 'webhooks' && <WebhooksPage />}
          {tab === 'tradingview' && <TradingViewWizard />}
        </main>
      </div>
    </div>
  );
}
