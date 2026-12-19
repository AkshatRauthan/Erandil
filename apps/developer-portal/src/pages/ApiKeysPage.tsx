import { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  KeyRound,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { devFetch, formatRelativeTime } from '../lib/api';
import type { ApiKeyDto, CreatedApiKeyResponse, PortalEnvironment } from '../types';

interface ApiKeysPageProps {
  env: PortalEnvironment;
  onUseKey: (secret: string) => void;
}

const SCOPE_GROUPS = [
  {
    group: 'Read',
    items: [
      { id: 'read:market', desc: 'Quotes, candles, instruments & option chain' },
      { id: 'read:portfolio', desc: 'Accounts, positions, orders & coach exports' },
    ],
  },
  {
    group: 'Trade',
    items: [
      { id: 'trade:equity', desc: 'India NSE/BSE & US NASDAQ/NYSE orders' },
      { id: 'trade:fno', desc: 'Indian NFO Futures & Options orders' },
      { id: 'trade:crypto', desc: 'Binance Spot & USDT-M Perpetual orders' },
    ],
  },
  {
    group: 'Admin',
    items: [{ id: 'webhooks:write', desc: 'Register, ping & retry signed webhooks' }],
  },
];

const SEGMENTS = ['EQUITY', 'FNO', 'CRYPTO'];

export function ApiKeysPage({ env, onUseKey }: ApiKeysPageProps) {
  const [keys, setKeys] = useState<ApiKeyDto[]>([]);
  const [name, setName] = useState('');
  const [selectedEnv, setSelectedEnv] = useState<PortalEnvironment>(env);
  const [scopes, setScopes] = useState<string[]>([
    'read:market',
    'read:portfolio',
    'trade:equity',
    'trade:crypto',
  ]);
  const [segments, setSegments] = useState<string[]>(['EQUITY', 'CRYPTO']);
  const [ipAllowlist, setIpAllowlist] = useState('');
  const [rateLimit, setRateLimit] = useState('120');
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setSelectedEnv(env);
  }, [env]);

  const load = async () => {
    try {
      const list = await devFetch<ApiKeyDto[]>('/api/v1/developer/keys');
      setKeys(list);
      setErr(null);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to load API keys');
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const toggle = (list: string[], val: string, set: (v: string[]) => void) => {
    set(list.includes(val) ? list.filter((x) => x !== val) : [...list, val]);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setLoading(true);
    setErr(null);
    try {
      const ips = ipAllowlist
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await devFetch<CreatedApiKeyResponse>('/api/v1/developer/keys', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          environment: selectedEnv,
          scopes,
          allowed_segments: segments,
          ip_allowlist: ips,
          rate_limit_per_min: Math.max(10, Number(rateLimit) || 120),
        }),
      });
      setCreatedSecret(res.plaintext_secret);
      onUseKey(res.plaintext_secret);
      setName('');
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to generate API key');
    } finally {
      setLoading(false);
    }
  };

  const handleRotate = async (id: string) => {
    setErr(null);
    try {
      const res = await devFetch<CreatedApiKeyResponse>(`/api/v1/developer/keys/${id}/rotate`, {
        method: 'POST',
      });
      setCreatedSecret(res.plaintext_secret);
      onUseKey(res.plaintext_secret);
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to rotate key');
    }
  };

  const handleRevoke = async (id: string) => {
    setErr(null);
    try {
      await devFetch(`/api/v1/developer/keys/${id}`, { method: 'DELETE' });
      await load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to revoke key');
    }
  };

  const copySecret = async () => {
    if (!createdSecret) return;
    await navigator.clipboard.writeText(createdSecret);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="mx-auto max-w-[1180px] space-y-6 px-6 py-8">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b pb-5" style={{ borderColor: 'var(--border-hairline)' }}>
        <div className="space-y-1">
          <div className="text-xs font-semibold" style={{ color: 'var(--primary)' }}>
            DEV PORTAL · CREDENTIALS
          </div>
          <h1 className="text-2xl font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            Apps &amp; API Key Manager
          </h1>
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            Issue segment-isolated RBAC keys with CIDR allowlists, rotation, and Redis token-bucket
            rate limits.
          </p>
        </div>
        <div className="flex items-center gap-2 mono text-xs">
          <span
            className="rounded-full px-3 py-1 font-semibold"
            style={{
              backgroundColor: 'var(--bg-callout-success)',
              color: 'var(--text-callout-success)',
            }}
          >
            {keys.filter((k) => k.status === 'ACTIVE').length} ACTIVE
          </span>
          <span
            className="rounded-full px-3 py-1 font-medium"
            style={{ backgroundColor: 'var(--bg-card)', color: 'var(--text-secondary)' }}
          >
            {keys.length} TOTAL
          </span>
        </div>
      </div>

      {err && (
        <div
          className="flex items-center gap-2 rounded-2xl border px-4 py-3 text-xs"
          style={{
            backgroundColor: 'var(--bg-callout-danger)',
            borderColor: 'var(--border-callout-danger)',
            color: 'var(--text-callout-danger)',
          }}
        >
          <ShieldAlert className="h-4 w-4 shrink-0" />
          <span>{err}</span>
        </div>
      )}

      {createdSecret && (
        <div
          className="space-y-2.5 rounded-2xl border p-4"
          style={{
            backgroundColor: 'var(--bg-callout-success)',
            borderColor: 'var(--border-callout-success)',
          }}
        >
          <div
            className="flex items-center gap-2 text-xs font-semibold"
            style={{ color: 'var(--text-callout-success)' }}
          >
            <ShieldCheck className="h-4 w-4" />
            <span>
              Copy your API secret now — it will never be shown again (also saved in your
              Credentials Vault):
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <code
              className="min-w-0 flex-1 truncate rounded-xl border px-3 py-2 mono text-xs font-semibold"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-callout-success)',
                color: 'var(--text-primary)',
              }}
            >
              {createdSecret}
            </code>
            <button
              type="button"
              onClick={() => void copySecret()}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold text-white"
              style={{ backgroundColor: 'var(--primary-cta)' }}
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied' : 'Copy Secret'}
            </button>
          </div>
        </div>
      )}

      {/* Create Key Form */}
      <form
        onSubmit={(e) => void handleCreate(e)}
        className="space-y-5 rounded-2xl border p-6"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
        }}
      >
        <div className="flex items-center gap-2 text-sm font-bold" style={{ color: 'var(--text-primary)' }}>
          <Plus className="h-4 w-4" style={{ color: 'var(--primary)' }} />
          Create New API App
        </div>

        <div className="grid gap-4 md:grid-cols-4">
          <div className="space-y-1.5 text-xs">
            <label className="font-semibold" style={{ color: 'var(--text-heading)' }}>
              App Name
            </label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. NFO Scalper Bot"
              required
              className="h-9 w-full rounded-xl border px-3 focus:outline-none"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          <div className="space-y-1.5 text-xs">
            <label className="font-semibold" style={{ color: 'var(--text-heading)' }}>
              Environment
            </label>
            <select
              value={selectedEnv}
              onChange={(e) => setSelectedEnv(e.target.value as PortalEnvironment)}
              className="h-9 w-full rounded-xl border px-3 py-0 mono text-xs leading-9 focus:outline-none"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="LIVE_PAPER">LIVE_PAPER</option>
              <option value="REPLAY_SANDBOX">REPLAY_SANDBOX</option>
            </select>
          </div>

          <div className="space-y-1.5 text-xs">
            <label className="font-semibold" style={{ color: 'var(--text-heading)' }}>
              CIDR Allowlist (optional)
            </label>
            <input
              value={ipAllowlist}
              onChange={(e) => setIpAllowlist(e.target.value)}
              placeholder="203.0.113.10/32"
              className="h-9 w-full rounded-xl border px-3 mono text-xs focus:outline-none"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            />
          </div>

          <div className="space-y-1.5 text-xs">
            <label className="font-semibold" style={{ color: 'var(--text-heading)' }}>
              Rate Limit / Min
            </label>
            <input
              type="number"
              min={10}
              value={rateLimit}
              onChange={(e) => setRateLimit(e.target.value)}
              className="h-9 w-full rounded-xl border px-3 mono text-xs focus:outline-none"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            />
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-3">
          {SCOPE_GROUPS.map((g) => (
            <div
              key={g.group}
              className="space-y-2 rounded-xl border p-3.5"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              <div
                className="text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: 'var(--text-muted)' }}
              >
                {g.group}
              </div>
              {g.items.map((item) => (
                <label key={item.id} className="flex cursor-pointer items-start gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={scopes.includes(item.id)}
                    onChange={() => toggle(scopes, item.id, setScopes)}
                    className="mt-0.5"
                  />
                  <div>
                    <div className="mono font-semibold" style={{ color: 'var(--primary)' }}>
                      {item.id}
                    </div>
                    <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {item.desc}
                    </div>
                  </div>
                </label>
              ))}
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-semibold" style={{ color: 'var(--text-heading)' }}>
              Allowed Segments:
            </span>
            {SEGMENTS.map((seg) => {
              const active = segments.includes(seg);
              return (
                <button
                  key={seg}
                  type="button"
                  onClick={() => toggle(segments, seg, setSegments)}
                  className="rounded-full px-3 py-1 mono text-[11px] font-semibold transition-colors"
                  style={{
                    backgroundColor: active ? 'var(--filter-active-bg)' : 'var(--bg-card)',
                    color: active ? 'var(--filter-active-text)' : 'var(--text-heading)',
                  }}
                >
                  {seg}
                </button>
              );
            })}
          </div>

          <button
            type="submit"
            disabled={loading || !name.trim() || scopes.length === 0 || segments.length === 0}
            className="inline-flex h-10 items-center gap-2 rounded-full px-5 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
            style={{ backgroundColor: 'var(--primary-cta)' }}
          >
            <KeyRound className="h-3.5 w-3.5" />
            {loading ? 'Generating...' : 'Generate Scoped Key'}
          </button>
        </div>
      </form>

      {/* Keys Table */}
      <div
        className="overflow-hidden rounded-2xl border"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
        }}
      >
        {keys.length === 0 ? (
          <div className="p-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            No API keys issued yet. Create your first scoped app key above.
          </div>
        ) : (
          <div className="table-wrapper" role="region" aria-label="API keys" tabIndex={0}>
            <table className="w-full text-left text-xs">
              <thead>
                <tr>
                  {['App', 'Prefix', 'Environment', 'Scopes', 'Rate', 'Status', 'Last Used', 'Actions'].map((h) => (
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
                {keys.map((k) => (
                  <tr key={k.id}>
                    <td className="px-4 py-3 font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {k.name}
                    </td>
                    <td className="px-4 py-3 mono" style={{ color: 'var(--text-heading)' }}>
                      {k.key_prefix}…
                    </td>
                    <td className="px-4 py-3 mono text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                      {k.environment}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {k.scopes.map((s) => (
                          <span key={s} className="inline-code text-[10px]">
                            {s}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="px-4 py-3 mono" style={{ color: 'var(--text-secondary)' }}>
                      {k.rate_limit_per_min}/m
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className="rounded-md px-2 py-0.5 mono text-[10px] font-bold"
                        style={{
                          backgroundColor:
                            k.status === 'ACTIVE'
                              ? 'var(--bg-callout-success)'
                              : 'var(--bg-callout-danger)',
                          color:
                            k.status === 'ACTIVE'
                              ? 'var(--text-callout-success)'
                              : 'var(--text-callout-danger)',
                        }}
                      >
                        {k.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 mono" style={{ color: 'var(--text-muted)' }}>
                      {formatRelativeTime(k.last_used_at)}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          title="Rotate secret"
                          onClick={() => void handleRotate(k.id)}
                          className="rounded-lg border p-1.5 hover:opacity-75"
                          style={{
                            borderColor: 'var(--border-default)',
                            color: 'var(--text-secondary)',
                          }}
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </button>
                        {k.status === 'ACTIVE' && (
                          <button
                            type="button"
                            title="Revoke key"
                            onClick={() => void handleRevoke(k.id)}
                            className="rounded-lg border p-1.5 hover:opacity-75"
                            style={{
                              borderColor: 'var(--border-default)',
                              color: 'var(--text-callout-danger)',
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
