import { History } from 'lucide-react';
import { CHANGELOGS } from '../lib/docsContent';

export function ChangelogsPage() {
  return (
    <div className="mx-auto max-w-[860px] space-y-10 px-6 py-10">
      <header className="space-y-3">
        <div
          className="inline-flex items-center gap-1.5 text-xs font-semibold"
          style={{ color: 'var(--primary)' }}
        >
          <History className="h-3.5 w-3.5" />
          CHANGELOGS
        </div>
        <h1 className="text-3xl font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
          Platform &amp; API Updates
        </h1>
        <p className="text-[15.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
          Chronological release notes across Erandil REST APIs, execution realism, RMS guardrails,
          SDKs, and the developer portal.
        </p>
      </header>

      <div className="space-y-8 border-l pl-6" style={{ borderColor: 'var(--border-default)' }}>
        {CHANGELOGS.map((entry) => (
          <article key={entry.version} className="relative space-y-3">
            <span
              className="absolute -left-[31px] top-1.5 h-3 w-3 rounded-full border-2"
              style={{
                backgroundColor: 'var(--primary-cta)',
                borderColor: 'var(--bg-page)',
              }}
            />
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold" style={{ color: 'var(--text-muted)' }}>
                {entry.date}
              </span>
              <span
                className="rounded-md px-2 py-0.5 mono font-bold"
                style={{ backgroundColor: 'var(--bg-active-nav)', color: 'var(--primary)' }}
              >
                {entry.version}
              </span>
              <span
                className="rounded-md px-2 py-0.5 text-[10.5px] font-semibold"
                style={{
                  backgroundColor:
                    entry.badge === 'NEW' ? 'var(--bg-callout-success)' : 'var(--bg-callout-info)',
                  color:
                    entry.badge === 'NEW' ? 'var(--text-callout-success)' : 'var(--text-callout-info)',
                }}
              >
                {entry.badge}
              </span>
            </div>

            <h2 className="text-xl font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
              {entry.title}
            </h2>

            <ul
              className="list-disc space-y-1.5 pl-5 text-[14.5px] leading-relaxed"
              style={{ color: 'var(--text-body)' }}
            >
              {entry.items.map((item, i) => (
                <li key={i}>{item}</li>
              ))}
            </ul>
          </article>
        ))}
      </div>
    </div>
  );
}
