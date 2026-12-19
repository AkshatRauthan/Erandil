import { useEffect, useState } from 'react';
import { ArrowLeft, BookOpen } from 'lucide-react';
import { CoinbaseCodeBlock } from '../components/CoinbaseCodeBlock';
import { RECIPES } from '../lib/docsContent';

export function RecipesPage({ initialRecipeId }: { initialRecipeId?: string }) {
  const [selectedId, setSelectedId] = useState<string | null>(initialRecipeId ?? null);
  const [tagFilter, setTagFilter] = useState<string>('All');

  useEffect(() => {
    if (initialRecipeId && RECIPES.some((r) => r.id === initialRecipeId)) {
      setSelectedId(initialRecipeId);
    }
  }, [initialRecipeId]);

  const allTags = ['All', 'Python', 'TypeScript', 'Webhooks', 'TradingView', 'WebSocket', 'RMS'];
  const visible = RECIPES.filter((r) => tagFilter === 'All' || r.tags.includes(tagFilter));
  const selected = RECIPES.find((r) => r.id === selectedId);

  if (selected) {
    return (
      <div className="mx-auto max-w-[920px] space-y-6 px-6 py-10">
        <button
          type="button"
          onClick={() => setSelectedId(null)}
          className="inline-flex items-center gap-1.5 text-xs font-semibold hover:underline"
          style={{ color: 'var(--primary)' }}
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          Back to all recipes
        </button>

        <header className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            {selected.tags.map((tag) => (
              <span
                key={tag}
                className="rounded-md px-2 py-0.5 text-[11px] font-semibold"
                style={{ backgroundColor: 'var(--tag-warm-bg)', color: 'var(--tag-warm-text)' }}
              >
                {tag}
              </span>
            ))}
            <span
              className="rounded-md px-2 py-0.5 text-[11px] font-medium"
              style={{ backgroundColor: 'var(--bg-subtle)', color: 'var(--text-muted)' }}
            >
              {selected.difficulty}
            </span>
          </div>
          <h1 className="text-3xl font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            {selected.title}
          </h1>
          <p className="text-[15.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {selected.summary}
          </p>
        </header>

        <div className="cdp-steps pt-2">
          {selected.steps.map((step, i) => (
            <div key={i} className="cdp-step">
              <div className="cdp-step-num">{i + 1}</div>
              <div className="pt-1 text-[14.5px]" style={{ color: 'var(--text-body)' }}>
                {step}
              </div>
            </div>
          ))}
        </div>

        <CoinbaseCodeBlock
          title={selected.title}
          language={selected.language}
          code={selected.code}
          maxHeightClass="max-h-[520px]"
        />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1160px] space-y-8 px-6 py-10">
      <header className="max-w-2xl space-y-3">
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold" style={{ color: 'var(--primary)' }}>
          <BookOpen className="h-3.5 w-3.5" />
          RECIPES &amp; COOKBOOK
        </div>
        <h1 className="text-3xl font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
          Build an app within minutes
        </h1>
        <p className="text-[15.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          Copy-ready blueprints for momentum bots, TradingView alert bridges, L2 slippage guards,
          WebSocket streamers, and verified webhook listeners.
        </p>
      </header>

      <div className="flex flex-wrap gap-2">
        {allTags.map((tag) => {
          const active = tagFilter === tag;
          return (
            <button
              key={tag}
              type="button"
              onClick={() => setTagFilter(tag)}
              className="rounded-full px-4 py-1.5 text-xs font-semibold transition-colors"
              style={{
                backgroundColor: active ? 'var(--filter-active-bg)' : 'var(--bg-card)',
                color: active ? 'var(--filter-active-text)' : 'var(--text-heading)',
              }}
            >
              {tag}
            </button>
          );
        })}
      </div>

      <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
        {visible.map((r) => (
          <button
            key={r.id}
            type="button"
            onClick={() => setSelectedId(r.id)}
            className="group flex flex-col overflow-hidden rounded-2xl border text-left transition-all hover:shadow-sm"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
            }}
          >
            <div
              className="cdp-preview-frame h-[126px] overflow-hidden border-b p-4"
              style={{ borderColor: 'var(--border-hairline)' }}
            >
              <pre
                className="line-clamp-5 overflow-hidden mono text-[10.5px] leading-relaxed"
                style={{ color: 'var(--text-secondary)' }}
              >
                {r.code}
              </pre>
            </div>
            <div className="flex flex-1 flex-col p-5">
              <div
                className="text-sm font-bold group-hover:underline"
                style={{ color: 'var(--text-primary)' }}
              >
                {r.title}
              </div>
              <p
                className="mt-1.5 flex-1 text-xs leading-relaxed"
                style={{ color: 'var(--text-secondary)' }}
              >
                {r.summary}
              </p>
              <div className="mt-4 flex flex-wrap gap-1.5">
                {r.tags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-md px-2 py-0.5 text-[10.5px] font-semibold"
                    style={{ backgroundColor: 'var(--tag-warm-bg)', color: 'var(--tag-warm-text)' }}
                  >
                    {tag}
                  </span>
                ))}
              </div>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
