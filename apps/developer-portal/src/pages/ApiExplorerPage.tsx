import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileCode2,
  Play,
  RefreshCw,
  Search,
  Shield,
  Zap,
} from 'lucide-react';
import { CodeBlock } from '../components/CodeBlock';
import { MethodBadge } from '../components/MethodBadge';
import { devRawRequest, type RawApiResult } from '../lib/api';
import { generateEndpointMarkdown, generateSnippet } from '../lib/codegen';
import { ENDPOINT_CATALOG, ENDPOINT_CATEGORIES } from '../lib/endpointCatalog';
import type { EndpointDoc, SampleLanguage } from '../types';

interface ApiExplorerPageProps {
  lang: SampleLanguage;
  onLangChange: (lang: SampleLanguage) => void;
  apiKey: string;
  initialEndpointId?: string | null;
}

export function ApiExplorerPage({
  lang,
  onLangChange,
  apiKey,
  initialEndpointId,
}: ApiExplorerPageProps) {
  const [filter, setFilter] = useState('');
  const [selectedId, setSelectedId] = useState<string>(initialEndpointId || 'orders-preview');
  const [customPath, setCustomPath] = useState('');
  const [body, setBody] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [resp, setResp] = useState<RawApiResult | null>(null);
  const [running, setRunning] = useState(false);
  const [copiedMd, setCopiedMd] = useState(false);
  const [livePathCount, setLivePathCount] = useState<number | null>(null);

  useEffect(() => {
    if (initialEndpointId) setSelectedId(initialEndpointId);
  }, [initialEndpointId]);

  useEffect(() => {
    fetch('/api/v1/openapi.json')
      .then((r) => r.json())
      .then((spec) => {
        if (spec?.paths && typeof spec.paths === 'object') {
          setLivePathCount(Object.keys(spec.paths).length);
        }
      })
      .catch(() => {});
  }, []);

  const doc: EndpointDoc = useMemo(
    () => ENDPOINT_CATALOG.find((e) => e.id === selectedId) ?? ENDPOINT_CATALOG[0],
    [selectedId]
  );

  useEffect(() => {
    setCustomPath(doc.path);
    setBody(doc.sampleBody ? JSON.stringify(doc.sampleBody, null, 2) : '');
    setIdempotencyKey(doc.idempotent ? crypto.randomUUID() : '');
    setResp(null);
  }, [doc]);

  const filteredByCategory = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return ENDPOINT_CATEGORIES.map((cat) => ({
      cat,
      items: ENDPOINT_CATALOG.filter(
        (ep) =>
          ep.category === cat &&
          (!q ||
            ep.path.toLowerCase().includes(q) ||
            ep.summary.toLowerCase().includes(q) ||
            ep.method.toLowerCase().includes(q))
      ),
    })).filter((g) => g.items.length > 0);
  }, [filter]);

  const snippet = useMemo(
    () =>
      generateSnippet(
        lang,
        { ...doc, path: customPath || doc.path },
        body,
        window.location.origin,
        apiKey
      ),
    [lang, doc, customPath, body, apiKey]
  );

  const handleTryIt = async () => {
    setRunning(true);
    try {
      const result = await devRawRequest(doc.method, customPath || doc.path, body, {
        attachIdempotency: Boolean(doc.idempotent),
        idempotencyKey,
      });
      setResp(result);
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
    } finally {
      setRunning(false);
    }
  };

  const formattedResp = useMemo(() => {
    if (!resp) return '';
    try {
      return JSON.stringify(JSON.parse(resp.text), null, 2);
    } catch {
      return resp.text;
    }
  }, [resp]);

  const copyMarkdown = async () => {
    await navigator.clipboard.writeText(generateEndpointMarkdown(doc, body));
    setCopiedMd(true);
    window.setTimeout(() => setCopiedMd(false), 1600);
  };

  const hasBody = ['POST', 'PATCH', 'PUT'].includes(doc.method);

  return (
    <div className="mx-auto max-w-[1600px] space-y-4 p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-[#EAECEF]">
            Interactive OpenAPI 3.1 Explorer
          </h1>
          <p className="mt-1 text-xs text-[#8B96A8]">
            3-column live sandbox synced with <span className="mono text-[#EAECEF]">/api/v1/openapi.json</span>
            {livePathCount !== null ? ` (${livePathCount} OpenAPI paths online)` : ''} · Auto-injects{' '}
            <span className="mono text-[#60A5FA]">X-Idempotency-Key</span>.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void copyMarkdown()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#1E2736] bg-[#0E131B] px-3 py-1.5 text-[11px] font-medium text-[#EAECEF] hover:border-[#2C384E]"
          >
            {copiedMd ? <Check className="h-3.5 w-3.5 text-[#00C896]" /> : <Copy className="h-3.5 w-3.5 text-[#8B96A8]" />}
            {copiedMd ? 'Copied MD' : 'Copy as Markdown'}
          </button>
          <a
            href="/api/v1/openapi.json"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 rounded-md border border-[#1E2736] bg-[#0E131B] px-3 py-1.5 text-[11px] font-medium text-[#EAECEF] hover:border-[#3B82F6]/60"
          >
            <Download className="h-3.5 w-3.5 text-[#3B82F6]" />
            openapi.json
          </a>
        </div>
      </div>

      {/* True 3-Column Binance/Stripe/Alpaca Explorer */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Col 1: Endpoint Tree */}
        <aside className="dev-card flex max-h-[calc(100vh-190px)] min-w-0 flex-col overflow-hidden rounded-xl lg:col-span-3">
          <div className="border-b border-[#1E2736] p-2.5">
            <div className="flex items-center gap-2 rounded-md border border-[#1E2736] bg-[#0A0F17] px-2.5 py-1.5">
              <Search className="h-3.5 w-3.5 text-[#5D687B]" />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter endpoints..."
                className="w-full bg-transparent text-xs text-[#EAECEF] placeholder-[#5D687B] focus:outline-none"
              />
            </div>
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto p-2.5">
            {filteredByCategory.map(({ cat, items }) => (
              <div key={cat}>
                <div className="mb-1 px-2 text-[10px] font-bold uppercase tracking-wider text-[#5D687B]">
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
                        className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors ${
                          active
                            ? 'bg-[#3B82F6]/15 text-[#EAECEF] ring-1 ring-[#3B82F6]/35'
                            : 'text-[#8B96A8] hover:bg-[#141B26] hover:text-[#EAECEF]'
                        }`}
                      >
                        <MethodBadge method={ep.method} />
                        <span className="truncate mono text-[11px]">{ep.path.replace('/api/v1', '')}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </aside>

        {/* Col 2: Contract, Auth/Rate Callouts & Request Builder */}
        <section className="dev-card min-w-0 space-y-5 rounded-xl p-5 lg:col-span-5">
          <div className="space-y-2 border-b border-[#1E2736] pb-4">
            <div className="flex flex-wrap items-center gap-2">
              <MethodBadge method={doc.method} />
              <code className="mono text-sm font-bold text-[#EAECEF]">{doc.path}</code>
            </div>
            <h2 className="text-base font-bold text-[#EAECEF]">{doc.summary}</h2>
            <p className="text-xs leading-relaxed text-[#8B96A8]">{doc.description}</p>
          </div>

          {/* Binance-style Auth & Rate-Limit Callouts */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <div className="rounded-lg border border-[#1E2736] bg-[#0A0F17] p-3">
              <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-[#F5B700]">
                <Shield className="h-3.5 w-3.5" />
                Authorization
              </div>
              <div className="mt-1 mono text-[11.5px] font-semibold text-[#EAECEF]">{doc.auth}</div>
              {doc.scope && <div className="mt-0.5 mono text-[10.5px] text-[#60A5FA]">{doc.scope}</div>}
            </div>
            <div className="rounded-lg border border-[#1E2736] bg-[#0A0F17] p-3">
              <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-[#00C896]">
                <Zap className="h-3.5 w-3.5" />
                Rate Limit &amp; Safety
              </div>
              <div className="mt-1 text-[11.5px] text-[#EAECEF]">{doc.rateLimitNote}</div>
              {doc.idempotent && (
                <div className="mt-0.5 mono text-[10.5px] text-[#00C896]">Idempotent (24h TTL)</div>
              )}
            </div>
          </div>

          {/* Editable Request Path & Body */}
          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-[11px] font-semibold text-[#8B96A8]">
                Target Path &amp; Query
              </label>
              <input
                value={customPath}
                onChange={(e) => setCustomPath(e.target.value)}
                className="h-9 w-full rounded-md border border-[#1E2736] bg-[#0A0F17] px-3 mono text-xs text-[#EAECEF] focus:border-[#3B82F6] focus:outline-none"
              />
            </div>

            {doc.idempotent && (
              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-[11px] font-semibold text-[#8B96A8]">
                    X-Idempotency-Key
                  </label>
                  <button
                    type="button"
                    onClick={() => setIdempotencyKey(crypto.randomUUID())}
                    className="inline-flex items-center gap-1 text-[10.5px] text-[#3B82F6] hover:underline"
                  >
                    <RefreshCw className="h-3 w-3" /> Regenerate
                  </button>
                </div>
                <input
                  value={idempotencyKey}
                  onChange={(e) => setIdempotencyKey(e.target.value)}
                  className="h-8 w-full rounded-md border border-[#1E2736] bg-[#0A0F17] px-3 mono text-[11px] text-[#00C896] focus:border-[#3B82F6] focus:outline-none"
                />
              </div>
            )}

            {hasBody && (
              <div>
                <label className="mb-1 block text-[11px] font-semibold text-[#8B96A8]">
                  Request Body (JSON)
                </label>
                <textarea
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  rows={8}
                  className="w-full rounded-md border border-[#1E2736] bg-[#0A0F17] p-3 mono text-[11.5px] text-[#EAECEF] focus:border-[#3B82F6] focus:outline-none"
                />
              </div>
            )}
          </div>

          {/* Parameter Schema Table */}
          {doc.fields.length > 0 && (
            <div className="space-y-2">
              <div className="text-[11px] font-bold uppercase tracking-wider text-[#8B96A8]">
                Parameters &amp; Attributes
              </div>
              <div className="divide-y divide-[#1E2736] rounded-lg border border-[#1E2736] bg-[#0A0F17]">
                {doc.fields.map((f) => (
                  <div key={f.name} className="space-y-1 p-3 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="mono font-bold text-[#EAECEF]">{f.name}</span>
                      <span className="rounded bg-[#141B26] px-1.5 py-0.5 mono text-[10px] text-[#8B96A8]">
                        {f.in}
                      </span>
                      <span className="mono text-[10.5px] text-[#60A5FA]">{f.type}</span>
                      {f.required && (
                        <span className="mono text-[10px] font-bold text-[#F87171]">required</span>
                      )}
                    </div>
                    <p className="text-[11.5px] text-[#8B96A8]">{f.description}</p>
                    {f.enumValues && (
                      <div className="flex flex-wrap gap-1 pt-0.5">
                        {f.enumValues.map((v) => (
                          <span
                            key={v}
                            className="rounded border border-[#1E2736] bg-[#0E131B] px-1.5 py-0.5 mono text-[10px] text-[#EAECEF]"
                          >
                            {v}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {doc.errorHint && (
            <div className="rounded-lg border border-[#F5B700]/30 bg-[#F5B700]/5 px-3 py-2 mono text-[10.5px] text-[#F5B700]">
              Errors: {doc.errorHint}
            </div>
          )}
        </section>

        {/* Col 3: Sticky Codegen + Live Response Runner */}
        <aside className="min-w-0 space-y-4 lg:col-span-4">
          <div className="dev-card sticky top-4 space-y-3 rounded-xl p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1 rounded-md border border-[#1E2736] bg-[#0A0F17] p-0.5 text-[11px]">
                {(['curl', 'python', 'typescript'] as SampleLanguage[]).map((l) => (
                  <button
                    key={l}
                    type="button"
                    onClick={() => onLangChange(l)}
                    className={`rounded px-2.5 py-1 font-semibold capitalize transition-colors ${
                      lang === l
                        ? 'bg-[#3B82F6] text-white'
                        : 'text-[#8B96A8] hover:text-[#EAECEF]'
                    }`}
                  >
                    {l === 'curl' ? 'cURL' : l === 'python' ? 'Python' : 'TS'}
                  </button>
                ))}
              </div>

              <button
                type="button"
                disabled={running}
                onClick={() => void handleTryIt()}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-[#00C896] px-3.5 py-1.5 text-xs font-bold text-[#080B10] transition-opacity hover:opacity-90 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5 shrink-0 fill-current" />
                {running ? 'Sending...' : 'Try It'}
              </button>
            </div>

            <CodeBlock
              code={snippet}
              title="Live Request Snippet"
              language={lang === 'curl' ? 'bash' : lang}
              maxHeightClass="max-h-64"
            />

            {resp ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2 mono text-[11px]">
                  <span
                    className={`rounded px-2 py-0.5 font-bold ${
                      resp.status >= 200 && resp.status < 300
                        ? 'bg-[#00C896]/15 text-[#00C896]'
                        : 'bg-[#F23645]/15 text-[#F87171]'
                    }`}
                  >
                    HTTP {resp.status}
                  </span>
                  <span className="text-[#8B96A8]">{resp.latencyMs} ms</span>
                  {resp.rateLimitRemaining !== null && (
                    <span className="rounded bg-[#141B26] px-1.5 py-0.5 text-[10px] text-[#F5B700]">
                      RL-Left: {resp.rateLimitRemaining}
                    </span>
                  )}
                  {resp.idempotencyReplayed && (
                    <span className="rounded bg-[#3B82F6]/15 px-1.5 py-0.5 text-[10px] text-[#60A5FA]">
                      Replayed: {resp.idempotencyReplayed}
                    </span>
                  )}
                </div>
                <CodeBlock
                  code={formattedResp}
                  title="Live Response"
                  language="json"
                  maxHeightClass="max-h-80"
                />
              </div>
            ) : (
              <CodeBlock
                code={JSON.stringify(doc.sampleResponse, null, 2)}
                title="Example Response (200 OK)"
                language="json"
                maxHeightClass="max-h-72"
              />
            )}

            <div className="flex items-center gap-1.5 text-[10.5px] text-[#5D687B]">
              <FileCode2 className="h-3.5 w-3.5" />
              <span>Snippets update live as you edit the JSON body or path.</span>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
