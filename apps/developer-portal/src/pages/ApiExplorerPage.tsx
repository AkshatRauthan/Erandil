import { useEffect, useState } from 'react';
import { Play } from 'lucide-react';
import { getAuthHeaders } from '../lib/api';

interface OpenApiSpec {
  openapi: string;
  info: { title: string; version: string };
  paths: Record<string, Record<string, { summary?: string; tags?: string[] }>>;
}

export function ApiExplorerPage() {
  const [spec, setSpec] = useState<OpenApiSpec | null>(null);
  const [selected, setSelected] = useState<{ path: string; method: string }>({
    path: '/api/v1/orders/preview',
    method: 'post',
  });
  const [body, setBody] = useState('{\n  "symbol_id": 1,\n  "side": "BUY",\n  "qty": "10",\n  "product_type": "MIS"\n}');
  const [resp, setResp] = useState<{ status: number; latencyMs: number; text: string } | null>(null);

  useEffect(() => {
    fetch('/api/v1/openapi.json')
      .then((r) => r.json())
      .then(setSpec)
      .catch(() => {});
  }, []);

  const execute = async () => {
    const t0 = performance.now();
    const headers: Record<string, string> = {
      ...getAuthHeaders(),
      'X-Idempotency-Key': crypto.randomUUID(),
    };
    const res = await fetch(selected.path, {
      method: selected.method.toUpperCase(),
      headers,
      body: ['post', 'patch', 'put'].includes(selected.method) ? body : undefined,
    });
    const text = await res.text();
    setResp({
      status: res.status,
      latencyMs: Math.round(performance.now() - t0),
      text,
    });
  };

  const endpoints = spec
    ? Object.entries(spec.paths).flatMap(([p, methods]) =>
        Object.entries(methods).map(([m, meta]) => ({ path: p, method: m, summary: meta.summary ?? '' }))
      )
    : [];

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-base font-bold text-[#EAECEF]">Interactive OpenAPI 3.1 Explorer</h1>
        <p className="text-xs text-[#848E9C]">
          Live spec served from `/api/v1/openapi.json` · Auto-attaches `X-Idempotency-Key` UUID.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="space-y-1 rounded-md border border-[#1E2433] bg-[#12161F] p-2 lg:col-span-5">
          {endpoints.map((ep) => {
            const active = ep.path === selected.path && ep.method === selected.method;
            return (
              <button
                key={`${ep.method}:${ep.path}`}
                type="button"
                onClick={() => setSelected({ path: ep.path, method: ep.method })}
                className={`flex w-full items-center gap-2 rounded px-2.5 py-2 text-left text-xs ${
                  active ? 'bg-[#3B82F6]/15 text-[#EAECEF]' : 'text-[#848E9C] hover:bg-[#171C28]'
                }`}
              >
                <span className="w-12 rounded bg-[#0B0E14] px-1.5 py-0.5 text-center mono text-[10px] font-bold uppercase text-[#3B82F6]">
                  {ep.method}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate mono text-[#EAECEF]">{ep.path}</div>
                  <div className="truncate text-[10px] text-[#848E9C]">{ep.summary}</div>
                </div>
              </button>
            );
          })}
        </div>

        <div className="space-y-3 rounded-md border border-[#1E2433] bg-[#12161F] p-4 lg:col-span-7">
          <div className="flex items-center justify-between">
            <span className="mono text-xs font-semibold text-[#EAECEF]">
              {selected.method.toUpperCase()} {selected.path}
            </span>
            <button
              type="button"
              onClick={() => void execute()}
              className="flex items-center gap-1.5 rounded bg-[#089981] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#078470]"
            >
              <Play className="h-3.5 w-3.5" />
              Try It
            </button>
          </div>

          {['post', 'patch', 'put'].includes(selected.method) && (
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              rows={7}
              className="w-full rounded border border-[#1E2433] bg-[#0B0E14] p-2.5 mono text-xs text-[#EAECEF]"
            />
          )}

          {resp && (
            <div className="space-y-1.5">
              <div className="flex items-center gap-3 mono text-xs">
                <span className={resp.status < 300 ? 'text-[#089981]' : 'text-[#F23645]'}>
                  HTTP {resp.status}
                </span>
                <span className="text-[#848E9C]">{resp.latencyMs} ms</span>
              </div>
              <pre className="max-h-72 overflow-auto rounded border border-[#1E2433] bg-[#0B0E14] p-3 mono text-[11px] text-[#EAECEF]">
                {resp.text}
              </pre>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
