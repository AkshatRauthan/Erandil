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
    items: [{ id: 'admin:webhooks', desc: 'Create/manage outbound & inbound webhooks' }],
  },
];

const SEGMENT_OPTIONS = ['EQUITY', 'FNO', 'CRYPTO'];

export function ApiKeysPage({ env, onUseKey }: ApiKeysPageProps) {
  const [keys, setKeys] = useState<ApiKeyDto[]>([]);
  const [name, setName] = useState('');
  const [keyEnv, setKeyEnv] = useState<PortalEnvironment>(env);
  const [scopes, setScopes] = useState<string[]>(['read:market', 'read:portfolio']);
  const [segments, setSegments] = useState<string[]>(['EQUITY', 'FNO', 'CRYPTO']);
  const [ipAllowlist, setIpAllowlist] = useState('');
  const [rateLimitPerMin, setRateLimitPerMin] = useState(120);
  const [createdSecret, setCreatedSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setKeyEnv(env);
  }, [env]);

  const load = () => {
    devFetch<ApiKeyDto[]>('/api/v1/developer/keys')
      .then((data) => {
        setKeys(data);
        setErr(null);
      })
      .catch((e) => setErr(e instanceof Error ? e.message : 'Failed to load keys'));
  };

  useEffect(load, []);

  const toggle = (list: string[], val: string, setter: (next: string[]) => void) => {
    setter(list.includes(val) ? list.filter((x) => x !== val) : [...list, val]);
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setLoading(true);
    try {
      const res = await devFetch<CreatedApiKeyResponse>('/api/v1/developer/keys', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim() || 'Quant Bot Key',
          environment: keyEnv,
          scopes,
          allowed_segments: segments,
          ip_allowlist: ipAllowlist.trim()
            ? ipAllowlist
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            : undefined,
          rate_limit_per_min: Number(rateLimitPerMin) || 120,
        }),
      });
      setCreatedSecret(res.plaintext_secret);
      onUseKey(res.plaintext_secret);
      setName('');
      setIpAllowlist('');
      load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to create key');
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
      load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Rotate failed');
    }
  };

  const handleRevoke = async (id: string) => {
    setErr(null);
    try {
      await devFetch(`/api/v1/developer/keys/${id}`, { method: 'DELETE' });
      load();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Revoke failed');
    }
  };

  const copySecret = async () => {
    if (!createdSecret) return;
    await navigator.clipboard.writeText(createdSecret);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="mx-auto max-w-[1440px] space-y-5 p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-[#EAECEF]">
            Apps &amp; API Key Manager
          </h1>
          <p className="mt-1 text-xs text-[#8B96A8]">
            Kite Connect-style app keys with segment-isolated RBAC scopes, CIDR allowlisting, rotation &amp; Token Bucket rate caps.
          </p>
        </div>
        <div className="flex items-center gap-2 mono text-[11px]">
          <span className="rounded-md border border-[#1E2736] bg-[#0E131B] px-2.5 py-1 text-[#00C896]">
            {keys.filter((k) => k.status === 'ACTIVE').length} ACTIVE
          </span>
          <span className="rounded-md border border-[#1E2736] bg-[#0E131B] px-2.5 py-1 text-[#8B96A8]">
            {keys.length} TOTAL
          </span>
        </div>
      </div>

      {err && (
        <div className="flex items-center gap-2 rounded-lg border border-[#F23645]/40 bg-[#F23645]/10 px-4 py-3 text-xs text-[#F87171]">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          <span>{err}</span>
        </div>
      )}

      {createdSecret && (
        <div className="rounded-xl border border-[#00C896]/50 bg-[#00C896]/10 p-4 text-xs">
          <div className="flex items-center gap-2 font-bold text-[#00C896]">
            <ShieldCheck className="h-4 w-4" />
            Copy your API secret now — it will never be shown again (also saved in your Credentials Vault):
          </div>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <code className="flex-1 rounded-md border border-[#00C896]/30 bg-[#080C12] px-3 py-2 mono text-[12px] text-[#EAECEF]">
              {createdSecret}
            </code>
            <button
              type="button"
              onClick={() => void copySecret()}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#00C896] px-3.5 py-2 font-bold text-[#080B10] hover:opacity-90"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      )}

      {/* Create App Form */}
      <form onSubmit={handleCreate} className="dev-card space-y-4 rounded-xl p-5 text-xs">
        <div className="flex items-center justify-between border-b border-[#1E2736] pb-3">
          <span className="text-xs font-bold uppercase tracking-wider text-[#EAECEF]">
            Create New API App
          </span>
          <div className="flex rounded-md border border-[#1E2736] bg-[#0A0F17] p-0.5 text-[11px]">
            {(['LIVE_PAPER', 'REPLAY_SANDBOX'] as PortalEnvironment[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setKeyEnv(mode)}
                className={`rounded px-2.5 py-1 font-semibold transition-colors ${
                  keyEnv === mode
                    ? mode === 'LIVE_PAPER'
                      ? 'bg-[#00C896]/20 text-[#00C896]'
                      : 'bg-[#F5B700]/20 text-[#F5B700]'
                    : 'text-[#8B96A8] hover:text-[#EAECEF]'
                }`}
              >
                {mode}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div>
            <label className="mb-1.5 block text-[11px] font-medium text-[#8B96A8]">App / Key Name</label>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. NFO Scalper Bot"
              className="h-9 w-full rounded-md border border-[#1E2736] bg-[#0A0F17] px-3 text-[#EAECEF] placeholder-[#5D687B] focus:border-[#3B82F6] focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[11px] font-medium text-[#8B96A8]">
              CIDR IP Allowlist (optional)
            </label>
            <input
              value={ipAllowlist}
              onChange={(e) => setIpAllowlist(e.target.value)}
              placeholder="203.0.113.10/32, 10.0.0.0/8"
              className="h-9 w-full rounded-md border border-[#1E2736] bg-[#0A0F17] px-3 mono text-[#EAECEF] placeholder-[#5D687B] focus:border-[#3B82F6] focus:outline-none"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[11px] font-medium text-[#8B96A8]">
              Rate Limit (req/min)
            </label>
            <input
              type="number"
              min={10}
              max={6000}
              value={rateLimitPerMin}
              onChange={(e) => setRateLimitPerMin(Number(e.target.value) || 120)}
              className="h-9 w-full rounded-md border border-[#1E2736] bg-[#0A0F17] px-3 mono text-[#EAECEF] focus:border-[#3B82F6] focus:outline-none"
            />
          </div>
        </div>

        {/* RBAC Scope Matrix */}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          {SCOPE_GROUPS.map((g) => (
            <div key={g.group} className="rounded-lg border border-[#1E2736] bg-[#0A0F17] p-3">
              <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-[#5D687B]">
                {g.group} Scopes
              </div>
              <div className="space-y-1.5">
                {g.items.map((item) => {
                  const active = scopes.includes(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => toggle(scopes, item.id, setScopes)}
                      className={`flex w-full items-start gap-2 rounded-md border p-2 text-left transition-colors ${
                        active
                          ? 'border-[#3B82F6]/60 bg-[#3B82F6]/10'
                          : 'border-[#1E2736] bg-[#0E131B] hover:border-[#2C384E]'
                      }`}
                    >
                      <span
                        className={`mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${
                          active
                            ? 'border-[#3B82F6] bg-[#3B82F6] text-white'
                            : 'border-[#2C384E]'
                        }`}
                      >
                        {active && <Check className="h-2.5 w-2.5" />}
                      </span>
                      <div className="min-w-0">
                        <div className="mono text-[11px] font-semibold text-[#EAECEF]">
                          {item.id}
                        </div>
                        <div className="text-[10.5px] text-[#8B96A8]">{item.desc}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-medium text-[#8B96A8]">Allowed Segments:</span>
            {SEGMENT_OPTIONS.map((seg) => {
              const active = segments.includes(seg);
              return (
                <button
                  key={seg}
                  type="button"
                  onClick={() => toggle(segments, seg, setSegments)}
                  className={`rounded-md border px-2.5 py-1 mono text-[11px] font-semibold transition-colors ${
                    active
                      ? 'border-[#00C896]/50 bg-[#00C896]/15 text-[#00C896]'
                      : 'border-[#1E2736] bg-[#0A0F17] text-[#8B96A8]'
                  }`}
                >
                  {seg}
                </button>
              );
            })}
          </div>

          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#3B82F6] px-4 py-2 font-semibold text-white transition-colors hover:bg-[#2563EB] disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            {loading ? 'Generating...' : 'Generate Scoped Key'}
          </button>
        </div>
      </form>

      {/* Kite-Style App Cards */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {keys.map((k) => {
          const isActive = k.status === 'ACTIVE';
          return (
            <div
              key={k.id}
              className={`dev-card rounded-xl p-4 text-xs ${!isActive ? 'opacity-65' : ''}`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg border border-[#1E2736] bg-[#141B26]">
                    <KeyRound className={`h-4 w-4 ${isActive ? 'text-[#F5B700]' : 'text-[#5D687B]'}`} />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-[#EAECEF]">{k.name}</span>
                      <span
                        className={`rounded px-1.5 py-0.5 mono text-[10px] font-bold ${
                          k.environment === 'REPLAY_SANDBOX'
                            ? 'bg-[#F5B700]/15 text-[#F5B700]'
                            : 'bg-[#00C896]/15 text-[#00C896]'
                        }`}
                      >
                        {k.environment}
                      </span>
                    </div>
                    <div className="mt-0.5 mono text-[11px] text-[#8B96A8]">
                      {k.key_prefix}•••••••••• · {k.rate_limit_per_min}/min
                    </div>
                  </div>
                </div>

                <span
                  className={`rounded-full px-2 py-0.5 mono text-[10px] font-bold ${
                    isActive
                      ? 'bg-[#00C896]/15 text-[#00C896]'
                      : 'bg-[#F23645]/15 text-[#F87171]'
                  }`}
                >
                  {k.status}
                </span>
              </div>

              <div className="mt-3 flex flex-wrap gap-1.5">
                {(k.scopes ?? []).map((s) => (
                  <span
                    key={s}
                    className="rounded border border-[#1E2736] bg-[#0A0F17] px-2 py-0.5 mono text-[10.5px] text-[#60A5FA]"
                  >
                    {s}
                  </span>
                ))}
                {(k.ip_allowlist ?? []).map((ip) => (
                  <span
                    key={ip}
                    className="rounded border border-[#F5B700]/30 bg-[#F5B700]/10 px-2 py-0.5 mono text-[10.5px] text-[#F5B700]"
                  >
                    IP {ip}
                  </span>
                ))}
              </div>

              <div className="mt-4 flex items-center justify-between border-t border-[#1E2736] pt-3">
                <span className="mono text-[10.5px] text-[#5D687B]">
                  Last used: {formatRelativeTime(k.last_used_at)} · Created {formatRelativeTime(k.created_at)}
                </span>
                {isActive && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleRotate(k.id)}
                      className="inline-flex items-center gap-1 rounded border border-[#1E2736] bg-[#141B26] px-2.5 py-1 text-[11px] font-medium text-[#EAECEF] hover:border-[#F5B700]/60 hover:text-[#F5B700]"
                    >
                      <RefreshCw className="h-3 w-3" />
                      Rotate
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRevoke(k.id)}
                      className="inline-flex items-center gap-1 rounded border border-[#1E2736] bg-[#141B26] px-2.5 py-1 text-[11px] font-medium text-[#8B96A8] hover:border-[#F23645]/60 hover:text-[#F87171]"
                    >
                      <Trash2 className="h-3 w-3" />
                      Revoke
                    </button>
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {keys.length === 0 && (
          <div className="dev-card col-span-full rounded-xl p-10 text-center text-xs text-[#8B96A8]">
            No API keys found yet. Paste your Session Bearer JWT in the top header (or Credentials Vault) and generate your first scoped key above.
          </div>
        )}
      </div>
    </div>
  );
}
