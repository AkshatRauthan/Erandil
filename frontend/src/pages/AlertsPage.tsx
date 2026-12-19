import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Bell,
  ExternalLink,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Trash2,
  Trophy,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import { PropChallengePanel } from '../components/alerts/PropChallengePanel';
import { useAlertAudio, type AlertTone } from '../hooks/useAlertAudio';
import { useAlertStore } from '../stores/useAlertStore';
import { useChartStudyStore } from '../stores/useChartStudyStore';
import { useMarketStore, useToastStore } from '../stores/useMarketStore';
import type {
  AlertTriggerRow,
  ChallengesSummaryResponse,
  PriceAlertRow,
} from '../types/workspaces';
import { formatPrice } from '../utils/format';
import { getInstrumentSegment, MARKET_SEGMENT_LABELS } from '../utils/segment';

export function AlertsPage() {
  const navigate = useNavigate();
  const {
    instruments,
    ticks,
    accounts,
    activeAccountId,
    marketSegment,
    setSelectedSymbolId,
  } = useMarketStore();
  const {
    alerts,
    setAlerts,
    muted,
    setMuted,
    clearUnread,
  } = useAlertStore();
  const addDrawing = useChartStudyStore((s) => s.addDrawing);
  const pushToast = useToastStore((s) => s.push);
  const { playChime } = useAlertAudio();
  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];

  const segInstruments = useMemo(
    () => instruments.filter((i) => getInstrumentSegment(i.instrument_key) === marketSegment),
    [instruments, marketSegment]
  );

  const [tab, setTab] = useState<'active' | 'triggered' | 'paused'>('active');
  const [history, setHistory] = useState<AlertTriggerRow[]>([]);
  const [challenges, setChallenges] = useState<ChallengesSummaryResponse | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // New Alert Form
  const [formSymId, setFormSymId] = useState<number>(0);
  const [condCat, setCondCat] = useState<'PRICE' | 'MOVE' | 'INDICATOR'>('PRICE');
  const [operator, setOperator] = useState('GTE');
  const [threshold, setThreshold] = useState('');
  const [tf, setTf] = useState('5m');
  const [freq, setFreq] = useState('ONCE');
  const [soundTone, setSoundTone] = useState<AlertTone>('SONAR');
  const [autoDraw, setAutoDraw] = useState(true);
  const [memo, setMemo] = useState('');

  useEffect(() => {
    clearUnread();
  }, [clearUnread]);

  useEffect(() => {
    const def = segInstruments[0];
    if (def) {
      setFormSymId(def.symbol_id);
      const t = ticks[def.symbol_id];
      if (t) setThreshold(String(Number(t.ltp)));
    }
  }, [marketSegment, segInstruments.length]);

  const loadAll = async () => {
    if (!activeAccount?.id) return;
    try {
      const [al, hist, ch] = await Promise.all([
        api.listAlerts(activeAccount.id, marketSegment),
        api.listAlertHistory(activeAccount.id, marketSegment),
        api.getChallenges(activeAccount.id, marketSegment),
      ]);
      setAlerts(al);
      setHistory(hist);
      setChallenges(ch);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadAll();
  }, [activeAccount?.id, marketSegment]);

  const segAlerts = useMemo(
    () => alerts.filter((a) => a.segment === marketSegment),
    [alerts, marketSegment]
  );
  const activeAlerts = segAlerts.filter((a) => a.status === 'ACTIVE');
  const pausedAlerts = segAlerts.filter((a) => a.status === 'PAUSED' || a.status === 'EXPIRED');

  const formInst = segInstruments.find((i) => i.symbol_id === formSymId) ?? segInstruments[0];
  const formLtp = formInst && ticks[formInst.symbol_id] ? Number(ticks[formInst.symbol_id].ltp) : 0;
  const thrNum = Number(threshold);
  const distPct =
    formLtp > 0 && Number.isFinite(thrNum) && thrNum > 0
      ? ((thrNum - formLtp) / formLtp) * 100
      : null;

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAccount?.id || !formInst || !threshold.trim()) return;
    try {
      const created = await api.createAlert({
        account_id: activeAccount.id,
        symbol_id: formInst.symbol_id,
        instrument_key: formInst.instrument_key,
        segment: marketSegment,
        condition_category: condCat,
        operator,
        threshold: threshold.trim(),
        timeframe: tf,
        frequency: freq,
        sound_tone: soundTone,
        auto_draw_line: autoDraw,
        memo,
      });
      setAlerts([created, ...alerts]);
      if (autoDraw && condCat === 'PRICE' && Number.isFinite(Number(threshold))) {
        addDrawing(formInst.instrument_key, {
          id: `alert_${created.id}`,
          tool: 'hline',
          points: [
            {
              time: Math.floor(Date.now() / 1000) as import('lightweight-charts').UTCTimestamp,
              price: Number(threshold),
            },
          ],
          color: '#F59E0B',
          label: `BELL ${Number(threshold).toFixed(2)}`,
          createdAt: Date.now(),
        });
      }
      setDrawerOpen(false);
      pushToast({ title: `Alert Created: ${formInst.instrument_key}`, tone: 'bull' });
    } catch (err) {
      pushToast({
        title: 'Create Alert Failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    }
  };

  return (
    <div className="relative flex h-full flex-col overflow-hidden bg-[#0B0E14] text-[#EAECEF]">
      {/* Top Header Strip (48px) */}
      <div className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[#1E2433] bg-[#12161F] px-4">
        <div className="flex items-center gap-3">
          <Bell className="h-4 w-4 text-[#F59E0B]" />
          <span className="text-xs font-bold uppercase tracking-wider">
            {MARKET_SEGMENT_LABELS[marketSegment]} Alerts &amp; Discipline Challenges
          </span>
          <span className="rounded border border-[#089981]/40 bg-[#089981]/10 px-2 py-0.5 mono text-[10px] font-semibold text-[#089981]">
            Engine Active · {activeAlerts.length} Rules
          </span>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => {
              if (muted) {
                setMuted(false);
                playChime('SONAR');
              } else {
                setMuted(true);
              }
            }}
            className="flex items-center gap-1.5 rounded border border-[#1E2433] bg-[#171C28] px-2.5 py-1 text-[11px] font-semibold hover:border-[#3B82F6]/40"
          >
            {muted ? <VolumeX className="h-3.5 w-3.5 text-[#F23645]" /> : <Volume2 className="h-3.5 w-3.5 text-[#089981]" />}
            {muted ? 'Muted' : 'Sound On'}
          </button>

          <button
            type="button"
            onClick={() => setDrawerOpen(true)}
            className="flex items-center gap-1 rounded bg-[#3B82F6] px-3 py-1 font-semibold text-white hover:bg-[#2563EB]"
          >
            <Plus className="h-3.5 w-3.5" />
            New Alert
          </button>
        </div>
      </div>

      {/* 2-Column Workspace */}
      <div className="grid flex-1 min-h-0 grid-cols-1 gap-4 overflow-hidden p-4 lg:grid-cols-12">
        {/* Left Column: Alerts Engine (58%) */}
        <div className="flex min-h-0 flex-col rounded-md border border-[#1E2433] bg-[#12161F] lg:col-span-7">
          <div className="flex items-center justify-between border-b border-[#1E2433] px-3 py-2">
            <div className="flex items-center gap-1 text-xs">
              {(
                [
                  ['active', `Active (${activeAlerts.length})`],
                  ['triggered', `Triggered (${history.length})`],
                  ['paused', `Paused (${pausedAlerts.length})`],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTab(id)}
                  className={`rounded px-2.5 py-1 font-semibold ${
                    tab === id
                      ? 'bg-[#3B82F6]/15 text-[#3B82F6]'
                      : 'text-[#848E9C] hover:text-[#EAECEF]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto">
            {tab === 'triggered' ? (
              history.length === 0 ? (
                <div className="py-12 text-center text-xs text-[#848E9C]">
                  No triggered alerts recorded in {MARKET_SEGMENT_LABELS[marketSegment]}.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#1E2433] text-[10px] uppercase text-[#848E9C]">
                    <tr>
                      <th className="px-3 py-2">Time</th>
                      <th className="px-2 py-2">Symbol</th>
                      <th className="px-2 py-2 text-right">Trigger Px</th>
                      <th className="px-3 py-2">Detail</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1E2433]/60">
                    {history.map((h) => (
                      <tr key={h.id}>
                        <td className="px-3 py-2 mono text-[11px] text-[#848E9C]">
                          {new Date(h.triggered_at).toLocaleString()}
                        </td>
                        <td className="px-2 py-2 font-semibold">{h.instrument_key}</td>
                        <td className="px-2 py-2 text-right mono">{formatPrice(h.trigger_price)}</td>
                        <td className="px-3 py-2 text-[#848E9C]">{h.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )
            ) : (
              (() => {
                const list: PriceAlertRow[] = tab === 'active' ? activeAlerts : pausedAlerts;
                if (list.length === 0) {
                  return (
                    <div className="py-12 text-center text-xs text-[#848E9C]">
                      No {tab} alerts for {MARKET_SEGMENT_LABELS[marketSegment]}. Click{' '}
                      <strong className="text-[#EAECEF]">+ New Alert</strong> to create one.
                    </div>
                  );
                }
                return (
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[#1E2433] text-[10px] uppercase text-[#848E9C]">
                      <tr>
                        <th className="px-3 py-2">Symbol</th>
                        <th className="px-2 py-2">Condition</th>
                        <th className="px-2 py-2 text-right">LTP</th>
                        <th className="px-2 py-2 text-right">Distance</th>
                        <th className="px-3 py-2 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1E2433]/60">
                      {list.map((al) => {
                        const ltp = ticks[al.symbol_id] ? Number(ticks[al.symbol_id].ltp) : 0;
                        const thr = Number(al.threshold);
                        const dist = ltp > 0 && thr > 0 ? ((thr - ltp) / ltp) * 100 : null;
                        const close = dist !== null && Math.abs(dist) <= 0.25;
                        return (
                          <tr key={al.id} className="hover:bg-[#171C28]/50">
                            <td className="px-3 py-2">
                              <div className="font-semibold text-[#EAECEF]">
                                {al.instrument_key.split(':')[1]}
                              </div>
                              <div className="text-[10px] text-[#848E9C]">{al.frequency}</div>
                            </td>
                            <td className="px-2 py-2 mono text-[11px]">
                              {al.condition_category} {al.operator} {formatPrice(thr)}
                            </td>
                            <td className="px-2 py-2 text-right mono">
                              {ltp > 0 ? formatPrice(ltp) : '—'}
                            </td>
                            <td
                              className={`px-2 py-2 text-right mono font-semibold ${
                                close ? 'text-[#F59E0B]' : 'text-[#848E9C]'
                              }`}
                            >
                              {dist !== null ? `${dist >= 0 ? '+' : ''}${dist.toFixed(2)}%` : '—'}
                            </td>
                            <td className="px-3 py-2 text-right">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  title="Open in Terminal"
                                  onClick={() => {
                                    setSelectedSymbolId(al.symbol_id);
                                    navigate('/');
                                  }}
                                  className="rounded p-1 text-[#3B82F6] hover:bg-[#171C28]"
                                >
                                  <ExternalLink className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  title={al.status === 'ACTIVE' ? 'Pause' : 'Resume'}
                                  onClick={async () => {
                                    if (!activeAccount?.id) return;
                                    const nextStatus = al.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE';
                                    const updated = await api.patchAlert(al.id, {
                                      account_id: activeAccount.id,
                                      status: nextStatus,
                                    });
                                    setAlerts(alerts.map((x) => (x.id === al.id ? updated : x)));
                                  }}
                                  className="rounded p-1 text-[#848E9C] hover:text-[#EAECEF]"
                                >
                                  {al.status === 'ACTIVE' ? (
                                    <Pause className="h-3.5 w-3.5" />
                                  ) : (
                                    <Play className="h-3.5 w-3.5" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  title="Delete"
                                  onClick={async () => {
                                    if (!activeAccount?.id) return;
                                    await api.deleteAlert(al.id, activeAccount.id);
                                    setAlerts(alerts.filter((x) => x.id !== al.id));
                                  }}
                                  className="rounded p-1 text-[#848E9C] hover:text-[#F23645]"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                );
              })()
            )}
          </div>
        </div>

        {/* Right Column: Paper Trading Challenges & Discipline Profile (42%) */}
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto lg:col-span-5">
          <PropChallengePanel />
          {challenges && (
            <>
              <div className="grid grid-cols-3 gap-2 rounded-md border border-[#1E2433] bg-[#12161F] p-3">
                <div>
                  <div className="text-[10px] font-bold uppercase text-[#848E9C]">
                    Active Days
                  </div>
                  <div className="mt-1 mono text-lg font-bold text-[#EAECEF]">
                    {challenges.discipline_streak_days}d
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-bold uppercase text-[#848E9C]">
                    Completed
                  </div>
                  <div className="mt-1 mono text-lg font-bold text-[#089981]">
                    {challenges.completed_count} / {challenges.total_catalog}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-bold uppercase text-[#848E9C]">
                    Discipline Score
                  </div>
                  <div className="mt-1 mono text-lg font-bold text-[#F59E0B]">
                    {challenges.discipline_score} / 100
                  </div>
                </div>
              </div>

              <div className="space-y-2.5">
                {challenges.challenges.map((ch) => {
                  const pct = Math.min(100, (ch.progress / Math.max(1, ch.target)) * 100);
                  return (
                    <div
                      key={ch.code}
                      className="rounded-md border border-[#1E2433] bg-[#12161F] p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2">
                            <Trophy
                              className={`h-4 w-4 ${
                                ch.status === 'COMPLETED' ? 'text-[#089981]' : 'text-[#F59E0B]'
                              }`}
                            />
                            <span className="text-xs font-bold text-[#EAECEF]">{ch.title}</span>
                          </div>
                          <p className="mt-1 text-[11px] text-[#848E9C]">{ch.description}</p>
                        </div>

                        {!ch.enrolled ? (
                          <button
                            type="button"
                            onClick={async () => {
                              if (!activeAccount?.id) return;
                              await api.enrollChallenge(ch.code, activeAccount.id, marketSegment);
                              void loadAll();
                            }}
                            className="shrink-0 rounded bg-[#3B82F6] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#2563EB]"
                          >
                            Enroll
                          </button>
                        ) : (
                          <button
                            type="button"
                            title="Reset Challenge"
                            onClick={async () => {
                              if (!activeAccount?.id) return;
                              await api.resetChallenge(ch.code, activeAccount.id);
                              void loadAll();
                            }}
                            className="shrink-0 rounded border border-[#1E2433] p-1 text-[#848E9C] hover:text-[#EAECEF]"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>

                      <div className="mt-2.5 flex items-center justify-between mono text-[11px]">
                        <span className="text-[#EAECEF]">
                          {ch.progress} / {ch.target}
                        </span>
                        {ch.violations > 0 && (
                          <span className="text-[#F23645]">{ch.violations} violations</span>
                        )}
                        <span
                          className={`text-[10px] font-bold ${
                            ch.status === 'COMPLETED'
                              ? 'text-[#089981]'
                              : ch.enrolled
                                ? 'text-[#3B82F6]'
                                : 'text-[#848E9C]'
                          }`}
                        >
                          {ch.status}
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#0B0E14]">
                        <div
                          className={`h-full transition-all ${
                            ch.status === 'COMPLETED' ? 'bg-[#089981]' : 'bg-[#3B82F6]'
                          }`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>

      {/* Slide-Over Alert Creation Drawer (420px) */}
      {drawerOpen && (
        <div
          className="fixed inset-0 z-40 flex justify-end bg-black/50 backdrop-blur-xs"
          onClick={() => setDrawerOpen(false)}
        >
          <form
            onSubmit={handleCreate}
            onClick={(e) => e.stopPropagation()}
            className="flex h-full w-[420px] flex-col justify-between border-l border-[#1E2433] bg-[#12161F] p-4 shadow-2xl"
          >
            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between border-b border-[#1E2433] pb-2.5">
                <h2 className="text-sm font-bold text-[#EAECEF]">
                  Create {MARKET_SEGMENT_LABELS[marketSegment]} Alert
                </h2>
                <button
                  type="button"
                  aria-label="Close alert drawer"
                  onClick={() => setDrawerOpen(false)}
                  className="text-[#848E9C] hover:text-[#EAECEF]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div>
                <label className="mb-1 block text-[11px] text-[#848E9C]">Instrument</label>
                <select
                  value={formSymId}
                  onChange={(e) => {
                    const sid = Number(e.target.value);
                    setFormSymId(sid);
                    const t = ticks[sid];
                    if (t) setThreshold(String(Number(t.ltp)));
                  }}
                  className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5 outline-none"
                >
                  {segInstruments.slice(0, 120).map((i) => (
                    <option key={i.symbol_id} value={i.symbol_id}>
                      {i.instrument_key}
                    </option>
                  ))}
                </select>
                {formLtp > 0 && (
                  <div className="mt-1 mono text-[11px] text-[#848E9C]">
                    Live LTP: <strong className="text-[#EAECEF]">{formatPrice(formLtp)}</strong>
                    {distPct !== null && (
                      <span className="ml-2 text-[#3B82F6]">
                        ({distPct >= 0 ? '+' : ''}
                        {distPct.toFixed(2)}% away)
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] text-[#848E9C]">Condition Type</label>
                  <select
                    value={condCat}
                    onChange={(e) => setCondCat(e.target.value as typeof condCat)}
                    className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1.5"
                  >
                    <option value="PRICE">Price Level</option>
                    <option value="MOVE">Session % Move</option>
                    <option value="INDICATOR">Indicator</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[#848E9C]">Operator</label>
                  <select
                    value={operator}
                    onChange={(e) => setOperator(e.target.value)}
                    className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1.5"
                  >
                    <option value="GTE">Crossing Up (&gt;=)</option>
                    <option value="LTE">Crossing Down (&lt;=)</option>
                    <option value="CROSS">Crossing</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] text-[#848E9C]">Threshold</label>
                  <input
                    type="number"
                    step="any"
                    required
                    value={threshold}
                    onChange={(e) => setThreshold(e.target.value)}
                    className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1.5 mono outline-none focus:border-[#3B82F6]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[#848E9C]">Frequency</label>
                  <select
                    value={freq}
                    onChange={(e) => setFreq(e.target.value)}
                    className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1.5"
                  >
                    <option value="ONCE">Once</option>
                    <option value="EVERY_TIME">Every Time</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-[11px] text-[#848E9C]">Audio Chime</label>
                  <select
                    value={soundTone}
                    onChange={(e) => {
                      const t = e.target.value as AlertTone;
                      setSoundTone(t);
                      playChime(t);
                    }}
                    className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1.5"
                  >
                    <option value="SONAR">Sonar</option>
                    <option value="TICK">Tick</option>
                    <option value="BELL">Bell</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-[#848E9C]">Timeframe</label>
                  <select
                    value={tf}
                    onChange={(e) => setTf(e.target.value)}
                    className="w-full rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1.5"
                  >
                    <option value="1m">1m</option>
                    <option value="5m">5m</option>
                    <option value="15m">15m</option>
                    <option value="1h">1h</option>
                  </select>
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-[#EAECEF]">
                <input
                  type="checkbox"
                  checked={autoDraw}
                  onChange={(e) => setAutoDraw(e.target.checked)}
                />
                Auto-draw dashed H-Line on Terminal chart
              </label>

              <div>
                <label className="mb-1 block text-[11px] text-[#848E9C]">Thesis Memo</label>
                <textarea
                  rows={3}
                  value={memo}
                  onChange={(e) => setMemo(e.target.value)}
                  placeholder="Watch for volume expansion above PDH..."
                  className="w-full rounded border border-[#1E2433] bg-[#0B0E14] p-2 text-xs outline-none focus:border-[#3B82F6]"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 border-t border-[#1E2433] pt-3">
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="rounded border border-[#1E2433] px-3 py-1.5 text-xs text-[#848E9C]"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded bg-[#3B82F6] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#2563EB]"
              >
                Create Alert
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
