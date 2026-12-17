import { useEffect, useState } from 'react';
import { Copy, KeyRound, Plus, Trash2 } from 'lucide-react';
import { devFetch } from '../lib/api';

interface ApiKeyRow {
  id: string;
  name: string;
  key_prefix: string;
  scopes: string[];
  status: string;
  created_at: string;
}

const ALL_SCOPES = [
  { id: 'read:market', group: 'Read' },
  { id: 'read:portfolio', group: 'Read' },
  { id: 'trade:equity', group: 'Trade' },
  { id: 'trade:fno', group: 'Trade' },
  { id: 'trade:crypto', group: 'Trade' },
  { id: 'admin:webhooks', group: 'Admin' },
];

export function ApiKeysPage() {
  const [keys, setKeys] = useState<ApiKeyRow[]>([]);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<string[]>(['read:market', 'read:portfolio']);
  const [ipAllowlist, setIpAllowlist] = useState('');
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const load = () => {
    devFetch<ApiKeyRow[]>('/api/v1/developer/keys')
      .then(setKeys)
      .catch((e) => setErr(e.message));
  };

  useEffect(load, []);

  const toggleScope = (s: string) => {
    setScopes((prev) => (prev.includes(s) ? prev.filter((x) => x !== s) : [...prev, s]));
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    try {
      const res = await devFetch<{ plaintext_secret: string }>('/api/v1/developer/keys', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim() || 'Quant Bot Key',
          environment: 'LIVE_PAPER',
          scopes,
          ip_allowlist: ipAllowlist.trim() ? ipAllowlist.split(',').map((s) => s.trim()) : undefined,
        }),
      });
      setCreatedSecret(res.plaintext_secret);
      setName('');
      load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to create key');
    }
  };

  const handleRevoke = async (id: string) => {
    await devFetch(`/api/v1/developer/keys/${id}`, { method: 'DELETE' });
    load();
  };

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-base font-bold text-[#EAECEF]">API Key &amp; RBAC Scope Manager</h1>
        <p className="text-xs text-[#848E9C]">
          Enforce segment-isolated scopes (`trade:equity`, `trade:fno`, `trade:crypto`) and CIDR IP allowlists.
        </p>
      </div>

      {err && (
        <div className="rounded border border-[#F23645]/40 bg-[#F23645]/10 p-3 text-xs text-[#F23645]">
          {err}
        </div>
      )}

      {createdSecret && (
        <div className="rounded border border-[#089981]/50 bg-[#089981]/10 p-3 text-xs">
          <div className="font-semibold text-[#089981]">
            Copy your API secret now — it will never be shown again:
          </div>
          <div className="mt-2 flex items-center gap-2">
            <code className="flex-1 rounded bg-[#0B0E14] px-2.5 py-1.5 mono text-[#EAECEF]">
              {createdSecret}
            </code>
            <button
              type="button"
              onClick={() => navigator.clipboard.writeText(createdSecret)}
              className="flex items-center gap-1 rounded bg-[#089981] px-2.5 py-1.5 font-semibold text-white"
            >
              <Copy className="h-3.5 w-3.5" />
              Copy
            </button>
          </div>
        </div>
      )}

      <form
        onSubmit={handleCreate}
        className="space-y-3 rounded-md border border-[#1E2433] bg-[#12161F] p-4 text-xs"
      >
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div>
            <label className="mb-1 block text-[#848E9C]">Key Name</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. NFO Scalper Bot"
              className="h-8 w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 text-[#EAECEF]"
            />
          </div>
          <div>
            <label className="mb-1 block text-[#848E9C]">CIDR IP Allowlist (Optional, comma-separated)</label>
            <input
              value={ipAllowlist}
              onChange={(e) => setIpAllowlist(e.target.value)}
              placeholder="203.0.113.10/32"
              className="h-8 w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 mono text-[#EAECEF]"
            />
          </div>
        </div>

        <div>
          <label className="mb-1.5 block text-[#848E9C]">RBAC Scopes</label>
          <div className="flex flex-wrap gap-2">
            {ALL_SCOPES.map((s) => {
              const active = scopes.includes(s.id);
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => toggleScope(s.id)}
                  className={`rounded border px-2.5 py-1 mono text-[11px] ${
                    active
                      ? 'border-[#3B82F6] bg-[#3B82F6]/15 text-[#3B82F6]'
                      : 'border-[#1E2433] bg-[#0B0E14] text-[#848E9C]'
                  }`}
                >
                  {s.group}: {s.id}
                </button>
              );
            })}
          </div>
        </div>

        <button
          type="submit"
          className="flex items-center gap-1.5 rounded bg-[#3B82F6] px-3 py-1.5 font-semibold text-white hover:bg-[#2563EB]"
        >
          <Plus className="h-3.5 w-3.5" />
          Generate Scoped Key
        </button>
      </form>

      <div className="overflow-hidden rounded-md border border-[#1E2433] bg-[#12161F]">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-[#1E2433] bg-[#0B0E14] text-[#848E9C]">
            <tr>
              <th className="px-3 py-2">Name</th>
              <th className="px-3 py-2">Prefix</th>
              <th className="px-3 py-2">Scopes</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#1E2433]">
            {keys.map((k) => (
              <tr key={k.id}>
                <td className="px-3 py-2 font-medium text-[#EAECEF]">
                  <span className="inline-flex items-center gap-1.5">
                    <KeyRound className="h-3.5 w-3.5 text-[#3B82F6]" />
                    {k.name}
                  </span>
                </td>
                <td className="px-3 py-2 mono text-[#848E9C]">{k.key_prefix}***</td>
                <td className="px-3 py-2 mono text-[11px] text-[#EAECEF]">
                  {(k.scopes ?? []).join(', ')}
                </td>
                <td className="px-3 py-2">
                  {k.status !== 'ACTIVE' ? (
                    <span className="text-[#F23645]">{k.status}</span>
                  ) : (
                    <span className="text-[#089981]">ACTIVE</span>
                  )}
                </td>
                <td className="px-3 py-2 text-right">
                  {k.status === 'ACTIVE' && (
                    <button
                      type="button"
                      onClick={() => void handleRevoke(k.id)}
                      className="rounded p-1 text-[#848E9C] hover:bg-[#171C28] hover:text-[#F23645]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </td>
              </tr>
            ))}
            {keys.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-center text-[#848E9C]">
                  No API keys found. Paste your Bearer JWT in the top bar or generate a key above.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
