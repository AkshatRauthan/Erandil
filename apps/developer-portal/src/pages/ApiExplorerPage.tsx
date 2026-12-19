import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  Play,
  RefreshCw,
  Search,
} from 'lucide-react';
import { CoinbaseCodeBlock } from '../components/CoinbaseCodeBlock';
import { CopyPageButton } from '../components/CopyPageButton';
import { MethodBadge } from '../components/MethodBadge';
import { devRawRequest, type RawApiResult } from '../lib/api';
import { generateEndpointMarkdown, generateSnippet } from '../lib/codegen';
import { ENDPOINT_CATALOG, ENDPOINT_CATEGORIES } from '../lib/endpointCatalog';
import type { SampleLanguage } from '../types';

interface ApiExplorerPageProps {
  lang: SampleLanguage;
  onLangChange: (lang: SampleLanguage) => void;
  apiKey: string;
  initialEndpointId?: string | null;
  onAskAssistant?: (prompt?: string) => void;
}

export function ApiExplorerPage({
  lang,
  onLangChange,
  apiKey,
  initialEndpointId,
  onAskAssistant,
}: ApiExplorerPageProps) {
  const [productFilter, setProductFilter] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string>(initialEndpointId || 'orders-preview');
  const [customPath, setCustomPath] = useState('');
  const [body, setBody] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [running, setRunning] = useState(false);
  const [resp, setResp] = useState<RawApiResult | null>(null);
  const [respTab, setRespTab] = useState<'200' | 'default' | 'live'>('200');
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [livePathCount, setLivePathCount] = useState<number | null>(null);

  useEffect(() => {
    fetch('/api/v1/openapi.json')
      .then((r) => r.json())
      .then((spec: { paths?: Record<string, unknown> }) => {
        if (spec?.paths) setLivePathCount(Object.keys(spec.paths).length);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (initialEndpointId && ENDPOINT_CATALOG.some((e) => e.id === initialEndpointId)) {
      setSelectedId(initialEndpointId);
    }
  }, [initialEndpointId]);

  const doc = useMemo(
    () => ENDPOINT_CATALOG.find((e) => e.id === selectedId) ?? ENDPOINT_CATALOG[0],
    [selectedId]
  );

  useEffect(() => {
    setCustomPath(doc.path);
    setBody(doc.sampleBody ? JSON.stringify(doc.sampleBody, null, 2) : '');
    setResp(null);
    setRespTab('200');
    setIdempotencyKey(doc.idempotent ? crypto.randomUUID() : '');
  }, [doc]);

  const filteredByCategory = useMemo(() => {
    const q = search.trim().toLowerCase();
    return ENDPOINT_CATEGORIES.filter((cat) => productFilter === 'ALL' || cat === productFilter)
      .map((cat) => ({
        cat,
        items: ENDPOINT_CATALOG.filter(
          (ep) =>
            ep.category === cat &&
            (!q ||
              ep.path.toLowerCase().includes(q) ||
              ep.summary.toLowerCase().includes(q) ||
              ep.method.toLowerCase().includes(q))
        ),
      }))
      .filter((g) => g.items.length > 0);
  }, [productFilter, search]);

  const snippet = useMemo(
    () =>
      generateSnippet(
        lang,
        customPath ? { ...doc, path: customPath } : doc,
        body,
        window.location.origin,
        apiKey
      ),
    [lang, doc, customPath, body, apiKey]
  );

  const formattedResp = useMemo(() => {
    if (!resp) return '';
    try {
      return JSON.stringify(JSON.parse(resp.text), null, 2);
    } catch {
      return resp.text;
    }
  }, [resp]);

  const handleTryIt = async () => {
    setRunning(true);
    try {
      const result = await devRawRequest(doc.method, customPath || doc.path, body, {
        attachIdempotency: doc.idempotent,
        idempotencyKey: idempotencyKey || undefined,
      });
      setResp(result);
      setRespTab('live');
    } catch (e) {
      setResp({
        status: 0,
        statusText: 'Network Error',
        latencyMs: 0,
        text: e instanceof Error ? e.message : 'Request failed',
        rateLimitRemaining: null,
        rateLimitLimit: null,
        idempotencyReplayed: null,
        contentType: null,
      });
      setRespTab('live');
    } finally {
      setRunning(false);
    }
  };

  const copyPath = async () => {
    try {
      await navigator.clipboard.writeText(customPath || doc.path);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1400);
    } catch {
      // ignore
    }
  };

  const pathSegments = (customPath || doc.path).split('/').filter(Boolean);
  const hasBody = ['POST', 'PATCH', 'PUT'].includes(doc.method);
  const markdown = generateEndpointMarkdown(doc, body);

  const rightResponseCode =
    respTab === 'live' && resp
      ? formattedResp || '(empty body)'
      : respTab === 'default'
      ? JSON.stringify(
          {
            error: doc.errorHint || 'UNAUTHORIZED',
            message: 'Check Authorization header, X-Api-Key scopes, or RMS limits.',
          },
          null,
          2
        )
      : JSON.stringify(doc.sampleResponse, null, 2);

  return (
    <div className="mx-auto flex max-w-[1480px] min-h-[calc(100vh-96px)]">
      {/* Left Sidebar (272px): Product Switcher Dropdown + Endpoint Tree */}
      <aside
        className="sticky top-[96px] hidden h-[calc(100vh-96px)] w-[272px] shrink-0 flex-col border-r lg:flex"
        style={{
          borderColor: 'var(--border-hairline)',
          backgroundColor: 'var(--bg-page)',
        }}
      >
        <div className="space-y-3 p-4">
          {/* Coinbase-style API Product Switcher */}
          <div className="relative">
            <select
              aria-label="Select API product"
              value={productFilter}
              onChange={(e) => setProductFilter(e.target.value)}
              className="cdp-select h-11 w-full rounded-xl border pl-3.5 pr-8 text-[13px] font-semibold focus:outline-none"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
                color: 'var(--text-primary)',
              }}
            >
              <option value="ALL">Erandil Unified REST API</option>
              {ENDPOINT_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat} API
                </option>
              ))}
            </select>
            <ChevronDown
              className="pointer-events-none absolute right-3 top-3.5 h-4 w-4"
              style={{ color: 'var(--text-muted)' }}
            />
          </div>

          <div
            className="flex items-center gap-2 rounded-xl border px-3 py-1.5"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)',
            }}
          >
            <Search className="h-3.5 w-3.5" style={{ color: 'var(--text-faint)' }} />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter endpoints..."
              className="w-full bg-transparent text-xs focus:outline-none"
              style={{ color: 'var(--text-primary)' }}
            />
          </div>
        </div>

        <nav
          aria-label="API endpoints"
          className="flex-1 space-y-5 overflow-y-auto px-3 pb-6"
        >
          {filteredByCategory.map(({ cat, items }) => (
            <div key={cat}>
              <div
                className="mb-1.5 px-2.5 text-[11px] font-semibold uppercase tracking-wider"
                style={{ color: 'var(--text-primary)' }}
              >
                {cat}
              </div>
              <div className="space-y-0.5">
                {items.map((ep) => {
                  const active = ep.id === doc.id;
                  return (
                    <button
                      key={ep.id}
                      type="button"
                      onClick={() => setSelectedId(ep.id)}
                      className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[12.5px] transition-colors ${
                        active ? 'font-semibold' : 'font-normal hover:opacity-100'
                      }`}
                      style={{
                        backgroundColor: active ? 'var(--bg-active-nav)' : 'transparent',
                        color: active ? 'var(--primary)' : 'var(--text-secondary)',
                      }}
                    >
                      <MethodBadge method={ep.method} variant="sidebar" />
                      <span className="min-w-0 flex-1 truncate">{ep.summary}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </nav>
      </aside>

      {/* Center + Right Split */}
      <div className="grid min-w-0 flex-1 grid-cols-1 gap-8 px-6 py-8 sm:px-10 xl:grid-cols-[minmax(0,1fr)_420px]">
        {/* Center Schema & Try-It Bar */}
        <div className="min-w-0 space-y-8">
          {/* Mobile selector */}
          <select
            aria-label="Select endpoint"
            value={doc.id}
            onChange={(e) => setSelectedId(e.target.value)}
            className="h-9 w-full rounded-xl border px-3 mono text-xs lg:hidden"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            {ENDPOINT_CATALOG.map((ep) => (
              <option key={ep.id} value={ep.id}>
                {ep.method} {ep.path} — {ep.summary}
              </option>
            ))}
          </select>

          {/* Header */}
          <header className="space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="text-xs font-semibold" style={{ color: 'var(--primary)' }}>
                  {doc.category}
                  {livePathCount !== null ? ` · ${livePathCount} live OpenAPI paths` : ''}
                </div>
                <h1
                  className="text-3xl font-bold tracking-tight sm:text-[34px]"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {doc.summary}
                </h1>
              </div>
              <CopyPageButton
                markdown={markdown}
                onAskAssistant={
                  onAskAssistant
                    ? () => onAskAssistant(`Explain ${doc.method} ${doc.path}`)
                    : undefined
                }
                openApiUrl="/api/v1/openapi.json"
              />
            </div>
            <p className="text-[15px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              {doc.description}
            </p>
          </header>

          {/* Exact Coinbase Endpoint URL Bar + Blue "Try it ▸" Button */}
          <div
            className="flex flex-wrap items-center gap-2 rounded-2xl border p-1.5 sm:flex-nowrap"
            style={{
              borderColor: 'var(--border-default)',
              backgroundColor: 'var(--bg-surface)',
            }}
          >
            <div
              className="flex min-w-0 flex-1 items-center gap-2 rounded-xl border px-2.5 py-1.5"
              style={{
                borderColor: 'var(--border-hairline)',
                backgroundColor: 'var(--bg-subtle)',
              }}
            >
              <MethodBadge method={doc.method} variant="pill" />
              <div className="min-w-0 flex-1 truncate mono text-[13px]">
                {pathSegments.map((seg, i) => (
                  <span key={i}>
                    <span style={{ color: 'var(--text-faint)' }}> / </span>
                    <span className="font-medium" style={{ color: 'var(--text-heading)' }}>
                      {seg}
                    </span>
                  </span>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void copyPath()}
                title="Copy path"
                aria-label="Copy endpoint path"
                className="shrink-0 rounded-md p-1 hover:opacity-75"
                style={{ color: copiedUrl ? '#16a34a' : 'var(--text-muted)' }}
              >
                {copiedUrl ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              </button>
            </div>

            <button
              type="button"
              disabled={running}
              onClick={() => void handleTryIt()}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-xl px-4 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-60"
              style={{ backgroundColor: 'var(--api-post)' }}
            >
              {running ? 'Sending...' : 'Try it'}
              <Play className="h-3 w-3 fill-current" />
            </button>
          </div>

          {/* Authorizations Section */}
          <section className="space-y-3">
            <div
              className="flex items-center justify-between border-b pb-2.5"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <h2 className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>
                Authorizations
              </h2>
              <span className="mono text-xs" style={{ color: 'var(--text-muted)' }}>
                {doc.auth}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <span className="mono font-semibold" style={{ color: 'var(--primary)' }}>
                  {doc.scope || (doc.auth === 'Public' ? 'No scope required' : 'Authenticated session')}
                </span>
                <p className="mt-1" style={{ color: 'var(--text-secondary)' }}>
                  {doc.rateLimitNote}
                </p>
              </div>
            </div>
          </section>

          {/* Editable Path & Idempotency */}
          <section className="space-y-3">
            <div
              className="flex items-center justify-between border-b pb-2.5"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <h2 className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>
                Request Configuration
              </h2>
              <span className="mono text-xs" style={{ color: 'var(--text-muted)' }}>
                Live sandbox
              </span>
            </div>

            <div className="space-y-3 text-xs">
              <div className="space-y-1">
                <label className="font-semibold" style={{ color: 'var(--text-heading)' }}>
                  Path &amp; Query
                </label>
                <input
                  value={customPath}
                  onChange={(e) => setCustomPath(e.target.value)}
                  className="h-9 w-full rounded-xl border px-3 mono text-[12px] focus:outline-none"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-default)',
                    color: 'var(--text-primary)',
                  }}
                />
              </div>

              {doc.idempotent && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label className="font-semibold" style={{ color: 'var(--text-heading)' }}>
                      X-Idempotency-Key
                    </label>
                    <button
                      type="button"
                      onClick={() => setIdempotencyKey(crypto.randomUUID())}
                      className="inline-flex items-center gap-1 text-[11px] font-semibold hover:underline"
                      style={{ color: 'var(--primary)' }}
                    >
                      <RefreshCw className="h-3 w-3" />
                      Regenerate
                    </button>
                  </div>
                  <input
                    value={idempotencyKey}
                    onChange={(e) => setIdempotencyKey(e.target.value)}
                    className="h-9 w-full rounded-xl border px-3 mono text-[11.5px] focus:outline-none"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--text-primary)',
                    }}
                  />
                </div>
              )}

              {hasBody && (
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <label className="font-semibold" style={{ color: 'var(--text-heading)' }}>
                      Body
                    </label>
                    <span className="mono text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      application/json
                    </span>
                  </div>
                  <textarea
                    rows={8}
                    value={body}
                    onChange={(e) => setBody(e.target.value)}
                    spellCheck={false}
                    className="w-full rounded-xl border p-3 mono text-[12px] leading-relaxed focus:outline-none"
                    style={{
                      backgroundColor: 'var(--code-bg)',
                      borderColor: 'var(--border-default)',
                      color: 'var(--code-text)',
                    }}
                  />
                </div>
              )}
            </div>
          </section>

          {/* Parameter Schema Rows (Exact Coinbase CDP field styling) */}
          {doc.fields.length > 0 && (
            <section className="space-y-1">
              <div
                className="flex items-center justify-between border-b pb-2.5"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <h2 className="text-base font-bold" style={{ color: 'var(--text-primary)' }}>
                  Parameters &amp; Fields
                </h2>
                <span className="mono text-xs" style={{ color: 'var(--text-muted)' }}>
                  {doc.fields.length} fields
                </span>
              </div>

              <div className="cdp-divide">
                {doc.fields.map((f) => (
                  <div key={`${f.in}-${f.name}`} className="space-y-1.5 py-5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="mono text-[13px] font-semibold" style={{ color: 'var(--primary)' }}>
                        {f.name}
                      </span>
                      <span
                        className="rounded-md px-2 py-0.5 mono text-[11px]"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        {f.type}
                      </span>
                      <span
                        className="rounded-md px-2 py-0.5 text-[11px]"
                        style={{
                          backgroundColor: 'var(--bg-subtle)',
                          color: 'var(--text-muted)',
                        }}
                      >
                        {f.in}
                      </span>
                      {f.required && (
                        <span
                          className="rounded-md px-2 py-0.5 text-[11px] font-semibold"
                          style={{
                            backgroundColor: 'var(--bg-callout-danger)',
                            color: 'var(--text-callout-danger)',
                          }}
                        >
                          required
                        </span>
                      )}
                    </div>
                    <p className="text-[13.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                      {f.description}
                    </p>
                    {f.enumValues && (
                      <div className="flex flex-wrap gap-1.5 pt-1">
                        {f.enumValues.map((v) => (
                          <span key={v} className="inline-code">
                            {v}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>

        {/* Right Sticky Request/Response Panel (420px) */}
        <aside className="min-w-0 space-y-5 xl:sticky xl:top-[120px] xl:self-start">
          <CoinbaseCodeBlock
            title={doc.summary}
            language={lang === 'curl' ? 'bash' : lang}
            code={snippet}
            compact
            maxHeightClass="max-h-[320px]"
            languageDropdown={{
              value: lang,
              options: [
                { value: 'curl', label: 'cURL' },
                { value: 'python', label: 'Python' },
                { value: 'typescript', label: 'TypeScript' },
              ],
              onChange: (v) => onLangChange(v as SampleLanguage),
            }}
            onAskAssistant={
              onAskAssistant ? (s) => onAskAssistant(`Help debug this request:\n${s.slice(0, 200)}`) : undefined
            }
          />

          {/* Response Card with 200 / default / Live tabs */}
          <div
            className="rounded-2xl border p-0.5"
            style={{
              backgroundColor: 'var(--code-frame)',
              borderColor: 'var(--border-code)',
            }}
          >
            <div className="flex min-h-[38px] items-center justify-between gap-2 px-3">
              <div className="flex items-center gap-3">
                {(
                  [
                    ['200', '200'],
                    ['default', 'default'],
                    ...(resp ? ([['live', `Live · ${resp.status}`]] as const) : []),
                  ] as const
                ).map(([id, label]) => {
                  const active = respTab === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setRespTab(id)}
                      className="border-b-2 py-2 mono text-xs font-semibold transition-colors"
                      style={{
                        borderColor: active ? 'var(--primary)' : 'transparent',
                        color:
                          id === 'live' && resp
                            ? resp.status >= 200 && resp.status < 300
                              ? '#16a34a'
                              : '#dc2626'
                            : active
                            ? 'var(--primary)'
                            : 'var(--text-muted)',
                      }}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              {resp && respTab === 'live' && (
                <span className="mono text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                  HTTP {resp.status} · {resp.latencyMs}ms
                </span>
              )}
            </div>

            {resp && respTab === 'live' && (resp.rateLimitRemaining !== null || resp.idempotencyReplayed) && (
              <div
                className="flex flex-wrap gap-3 px-3 pb-2 mono text-[10.5px]"
                style={{ color: 'var(--text-muted)' }}
              >
                {resp.rateLimitRemaining !== null && (
                  <span>
                    Rate remaining: {resp.rateLimitRemaining}
                    {resp.rateLimitLimit ? `/${resp.rateLimitLimit}` : ''}
                  </span>
                )}
                {resp.idempotencyReplayed && <span>Replayed: {resp.idempotencyReplayed}</span>}
              </div>
            )}

            <div
              className="max-h-[340px] overflow-auto rounded-[14px] border px-4 py-3"
              style={{
                backgroundColor: 'var(--code-bg)',
                borderColor: 'var(--border-hairline)',
              }}
            >
              <pre
                className="mono whitespace-pre text-[12px] leading-[1.45]"
                style={{ color: 'var(--code-text)' }}
              >
                {rightResponseCode}
              </pre>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
