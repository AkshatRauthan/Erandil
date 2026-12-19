import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Info,
  List,
  ShieldAlert,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import { CoinbaseCodeBlock } from '../components/CoinbaseCodeBlock';
import { CopyPageButton } from '../components/CopyPageButton';
import { DOC_CATEGORIES, DOC_PAGES, type DocCallout } from '../lib/docsContent';

interface DocsGuidePageProps {
  initialDocId?: string;
  onSelectDoc?: (docId: string) => void;
  onAskAssistant: (prompt?: string) => void;
}

function CalloutBox({ callout }: { callout: DocCallout }) {
  const styles =
    callout.tone === 'warn'
      ? {
          bg: 'var(--bg-callout-warn)',
          border: 'var(--border-callout-warn)',
          color: 'var(--text-callout-warn)',
          Icon: AlertTriangle,
        }
      : callout.tone === 'danger'
      ? {
          bg: 'var(--bg-callout-danger)',
          border: 'var(--border-callout-danger)',
          color: 'var(--text-callout-danger)',
          Icon: ShieldAlert,
        }
      : callout.tone === 'success'
      ? {
          bg: 'var(--bg-callout-success)',
          border: 'var(--border-callout-success)',
          color: 'var(--text-callout-success)',
          Icon: CheckCircle2,
        }
      : {
          bg: 'var(--bg-callout-info)',
          border: 'var(--border-callout-info)',
          color: 'var(--text-callout-info)',
          Icon: Info,
        };

  const Icon = styles.Icon;

  return (
    <div
      className="flex gap-3 rounded-2xl border px-5 py-4 text-[13.5px] leading-relaxed"
      style={{
        backgroundColor: styles.bg,
        borderColor: styles.border,
        color: styles.color,
      }}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" />
      <div className="space-y-0.5">
        {callout.title && <div className="font-semibold">{callout.title}</div>}
        <div>{callout.body}</div>
      </div>
    </div>
  );
}

export function DocsGuidePage({ initialDocId, onSelectDoc, onAskAssistant }: DocsGuidePageProps) {
  const [docId, setDocId] = useState(initialDocId || 'quickstart');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [activeSection, setActiveSection] = useState('');
  const [feedback, setFeedback] = useState<'yes' | 'no' | null>(null);
  const [quickQuestion, setQuickQuestion] = useState('');

  useEffect(() => {
    if (initialDocId && DOC_PAGES.some((d) => d.id === initialDocId)) {
      setDocId(initialDocId);
      setFeedback(null);
    }
  }, [initialDocId]);

  const idx = DOC_PAGES.findIndex((d) => d.id === docId);
  const page = DOC_PAGES[idx >= 0 ? idx : 0];
  const prevPage = idx > 0 ? DOC_PAGES[idx - 1] : null;
  const nextPage = idx >= 0 && idx < DOC_PAGES.length - 1 ? DOC_PAGES[idx + 1] : null;

  useEffect(() => {
    setActiveSection(page.sections[0]?.id ?? '');
  }, [page]);

  const selectDoc = (id: string) => {
    setDocId(id);
    setFeedback(null);
    onSelectDoc?.(id);
    window.scrollTo({ top: 0 });
  };

  const pageMarkdown = `# ${page.title}\n\n${page.lead}\n\n${page.sections
    .map((s) => `## ${s.heading}\n\n${(s.paragraphs ?? []).join('\n\n')}`)
    .join('\n\n')}`;

  return (
    <div className="mx-auto flex max-w-[1440px] min-h-[calc(100vh-96px)]">
      {/* Left Sidebar (288px, Exact Coinbase CDP width & active pill) */}
      <aside
        className="sticky top-[96px] hidden h-[calc(100vh-96px)] w-[272px] shrink-0 overflow-y-auto border-r px-4 py-6 lg:block"
        style={{
          borderColor: 'var(--border-hairline)',
          backgroundColor: 'var(--bg-page)',
        }}
      >
        <nav aria-label="Documentation sections" className="space-y-6">
          {DOC_CATEGORIES.map((cat) => {
            const items = DOC_PAGES.filter((d) => d.category === cat);
            const isCollapsed = collapsed[cat] ?? false;
            return (
              <div key={cat}>
                <button
                  type="button"
                  onClick={() => setCollapsed((p) => ({ ...p, [cat]: !p[cat] }))}
                  className="mb-1.5 flex w-full items-center justify-between px-2.5 text-[11px] font-semibold uppercase tracking-wider"
                  style={{ color: 'var(--text-primary)' }}
                >
                  <span>{cat}</span>
                  {isCollapsed ? (
                    <ChevronRight className="h-3.5 w-3.5" style={{ color: 'var(--text-faint)' }} />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" style={{ color: 'var(--text-faint)' }} />
                  )}
                </button>

                {!isCollapsed && (
                  <div className="space-y-0.5">
                    {items.map((item) => {
                      const active = item.id === page.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => selectDoc(item.id)}
                          className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-left text-[13px] transition-colors ${
                            active ? 'font-semibold' : 'font-normal hover:opacity-100'
                          }`}
                          style={{
                            backgroundColor: active ? 'var(--bg-active-nav)' : 'transparent',
                            color: active ? 'var(--primary)' : 'var(--text-secondary)',
                          }}
                        >
                          <span className="truncate">{item.title}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
      </aside>

      {/* Center Article Column */}
      <article className="min-w-0 flex-1 px-6 py-8 pb-28 sm:px-10 xl:px-14">
        <div className="mx-auto max-w-[700px] space-y-8">
          {/* Mobile doc selector */}
          <select
            aria-label="Select documentation page"
            value={page.id}
            onChange={(e) => selectDoc(e.target.value)}
            className="h-9 w-full rounded-xl border px-3 text-xs font-medium lg:hidden"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          >
            {DOC_PAGES.map((d) => (
              <option key={d.id} value={d.id}>
                {d.category} — {d.title}
              </option>
            ))}
          </select>

          {/* Header */}
          <header className="space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1.5">
                <div className="text-xs font-semibold" style={{ color: 'var(--primary)' }}>
                  {page.category}
                </div>
                <h1
                  className="text-3xl font-bold tracking-tight sm:text-[36px] sm:leading-tight"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {page.title}
                </h1>
              </div>
              <CopyPageButton
                markdown={pageMarkdown}
                onAskAssistant={() => onAskAssistant(`Explain ${page.title}`)}
                openApiUrl="/api/v1/openapi.json"
              />
            </div>
            <p className="text-[15.5px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              {page.lead}
            </p>
          </header>

          {/* Sections */}
          <div className="space-y-10">
            {page.sections.map((section) => (
              <section key={section.id} id={section.id} className="scroll-mt-28 space-y-4">
                <h2
                  className="text-xl font-bold tracking-tight"
                  style={{ color: 'var(--text-primary)' }}
                >
                  {section.heading}
                </h2>

                {section.paragraphs?.map((p, i) => (
                  <p
                    key={i}
                    className="text-[15px] leading-7"
                    style={{ color: 'var(--text-body)' }}
                  >
                    {p}
                  </p>
                ))}

                {section.bullets && (
                  <ul className="list-disc space-y-2 pl-5 text-[14.5px] leading-relaxed" style={{ color: 'var(--text-body)' }}>
                    {section.bullets.map((b, i) => (
                      <li key={i}>{b}</li>
                    ))}
                  </ul>
                )}

                {section.callout && <CalloutBox callout={section.callout} />}

                {section.table && (
                  <div
                    className="overflow-hidden rounded-2xl border"
                    style={{ borderColor: 'var(--border-default)' }}
                  >
                    <div className="table-wrapper" role="region" aria-label={section.heading} tabIndex={0}>
                      <table className="w-full text-left text-[13px]">
                        <thead>
                          <tr style={{ borderColor: 'var(--border-hairline)' }}>
                            {section.table.headers.map((h) => (
                              <th
                                key={h}
                                className="border-b px-4 py-2.5 text-[11px] font-semibold uppercase tracking-wider"
                                style={{
                                  borderColor: 'var(--border-default)',
                                  color: 'var(--text-muted)',
                                }}
                              >
                                {h}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y" style={{ borderColor: 'var(--border-hairline)' }}>
                          {section.table.rows.map((row, ri) => (
                            <tr key={ri} style={{ backgroundColor: 'var(--bg-surface)' }}>
                              {row.map((cell, ci) => (
                                <td
                                  key={ci}
                                  className={`px-4 py-3 ${ci === 0 ? 'mono text-[12px] font-semibold' : ''}`}
                                  style={{
                                    color: ci === 0 ? 'var(--primary)' : 'var(--text-body)',
                                  }}
                                >
                                  {cell}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {section.codeTabs && (
                  <CoinbaseCodeBlock
                    tabs={section.codeTabs}
                    onAskAssistant={(snippet) =>
                      onAskAssistant(`Explain this code snippet from ${page.title}:\n${snippet.slice(0, 200)}`)
                    }
                  />
                )}

                {section.steps && (
                  <div className="cdp-steps pt-2">
                    {section.steps.map((step, i) => (
                      <div key={i} className="cdp-step">
                        <div className="cdp-step-num">{i + 1}</div>
                        <div className="min-w-0 flex-1 space-y-3 pb-1">
                          <h3
                            className="text-[15.5px] font-semibold"
                            style={{ color: 'var(--text-primary)' }}
                          >
                            {step.title}
                          </h3>
                          <p
                            className="text-[14.5px] leading-relaxed"
                            style={{ color: 'var(--text-secondary)' }}
                          >
                            {step.body}
                          </p>
                          {step.codeTabs && (
                            <CoinbaseCodeBlock
                              tabs={step.codeTabs}
                              compact
                              onAskAssistant={() => onAskAssistant(`Help me with step: ${step.title}`)}
                            />
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            ))}
          </div>

          {/* Feedback Bar ("Was this page helpful?") */}
          <div
            className="flex flex-wrap items-center justify-between gap-3 border-t pt-6"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <div className="text-sm font-medium" style={{ color: 'var(--text-heading)' }}>
              {feedback ? 'Thanks for your feedback!' : 'Was this page helpful?'}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setFeedback('yes')}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border px-3.5 text-xs font-medium transition-colors"
                style={{
                  borderColor: feedback === 'yes' ? 'var(--primary)' : 'var(--border-default)',
                  backgroundColor: feedback === 'yes' ? 'var(--bg-active-nav)' : 'var(--bg-surface)',
                  color: feedback === 'yes' ? 'var(--primary)' : 'var(--text-heading)',
                }}
              >
                <ThumbsUp className="h-3.5 w-3.5" />
                Yes
              </button>
              <button
                type="button"
                onClick={() => setFeedback('no')}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl border px-3.5 text-xs font-medium transition-colors"
                style={{
                  borderColor: feedback === 'no' ? 'var(--primary)' : 'var(--border-default)',
                  backgroundColor: feedback === 'no' ? 'var(--bg-active-nav)' : 'var(--bg-surface)',
                  color: feedback === 'no' ? 'var(--primary)' : 'var(--text-heading)',
                }}
              >
                <ThumbsDown className="h-3.5 w-3.5" />
                No
              </button>
            </div>
          </div>

          {/* Prev / Next Pagination Cards */}
          <div className="grid gap-4 sm:grid-cols-2">
            {prevPage ? (
              <button
                type="button"
                onClick={() => selectDoc(prevPage.id)}
                className="flex flex-col items-start gap-1 rounded-xl border px-4 py-3 text-left transition-colors hover:opacity-80"
                style={{
                  borderColor: 'var(--border-default)',
                  backgroundColor: 'var(--bg-surface)',
                }}
              >
                <span className="inline-flex items-center gap-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  <ArrowLeft className="h-3 w-3" />
                  Previous
                </span>
                <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {prevPage.title}
                </span>
              </button>
            ) : (
              <div />
            )}
            {nextPage && (
              <button
                type="button"
                onClick={() => selectDoc(nextPage.id)}
                className="flex flex-col items-end gap-1 rounded-xl border px-4 py-3 text-right transition-colors hover:opacity-80"
                style={{
                  borderColor: 'var(--border-default)',
                  backgroundColor: 'var(--bg-surface)',
                }}
              >
                <span className="inline-flex items-center gap-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Next
                  <ArrowRight className="h-3 w-3" />
                </span>
                <span className="text-sm font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {nextPage.title}
                </span>
              </button>
            )}
          </div>

          {/* Sticky Floating "Ask a question" Pill */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (quickQuestion.trim()) {
                onAskAssistant(quickQuestion.trim());
                setQuickQuestion('');
              } else {
                onAskAssistant();
              }
            }}
            className="sticky bottom-5 z-10 mx-auto max-w-[440px]"
          >
            <div
              className="flex items-center gap-2 rounded-full border py-1.5 pl-4 pr-1.5 shadow-lg backdrop-blur"
              style={{
                backgroundColor: 'var(--bg-surface)',
                borderColor: 'var(--border-default)',
              }}
            >
              <input
                value={quickQuestion}
                onChange={(e) => setQuickQuestion(e.target.value)}
                placeholder="Ask a question..."
                className="flex-1 bg-transparent text-sm focus:outline-none"
                style={{ color: 'var(--text-primary)' }}
              />
              <button
                type="submit"
                aria-label="Ask Assistant"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-white"
                style={{ backgroundColor: 'var(--primary-cta)' }}
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
            </div>
          </form>
        </div>
      </article>

      {/* Right "On this page" TOC Rail */}
      <aside className="sticky top-[96px] hidden h-[calc(100vh-96px)] w-[230px] shrink-0 overflow-y-auto px-4 py-8 xl:block">
        <div
          className="mb-3 flex items-center gap-1.5 text-xs font-semibold"
          style={{ color: 'var(--text-heading)' }}
        >
          <List className="h-3.5 w-3.5" style={{ color: 'var(--text-muted)' }} />
          On this page
        </div>
        <div className="space-y-1 border-l" style={{ borderColor: 'var(--border-hairline)' }}>
          {page.sections.map((s) => {
            const active = activeSection === s.id;
            return (
              <a
                key={s.id}
                href={`#${s.id}`}
                onClick={() => setActiveSection(s.id)}
                className="-ml-px block border-l-2 py-1 pl-3 text-[12.5px] transition-colors"
                style={{
                  borderColor: active ? 'var(--primary)' : 'transparent',
                  color: active ? 'var(--primary)' : 'var(--text-muted)',
                  fontWeight: active ? 600 : 400,
                }}
              >
                {s.heading}
              </a>
            );
          })}
        </div>
      </aside>
    </div>
  );
}
