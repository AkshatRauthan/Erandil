import { useEffect, useState } from 'react';
import { FastForward, Pause, Play, SkipForward, Square } from 'lucide-react';
import { api } from '../api/client';
import { CandlestickChart } from '../components/chart/CandlestickChart';
import { OrderTicket } from '../components/terminal/OrderTicket';
import { useMarketStore, useToastStore } from '../stores/useMarketStore';
import type { ReplaySessionInfo } from '../types/api';
import { formatMoney, formatPrice } from '../utils/format';

const SPEEDS = [1, 2, 5, 10, 25, 50] as const;

export function ReplayPage() {
  const {
    instruments,
    instrumentById,
    selectedSymbolId,
    setSelectedSymbolId,
    setWsMode,
    accounts,
    activeAccountId,
    positions,
    ticks,
    refreshAccountState,
  } = useMarketStore();
  const pushToast = useToastStore((s) => s.push);

  const activeAccount = accounts.find((a) => a.id === activeAccountId) ?? accounts[0];
  const openPositions = positions.filter((p) => Number(p.net_qty) !== 0);

  const [sessions, setSessions] = useState<ReplaySessionInfo[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [symbolFilter, setSymbolFilter] = useState('');
  const [speed, setSpeed] = useState<number>(5);
  const [interval, setIntervalVal] = useState('1m');
  const [starting, setStarting] = useState(false);

  const loadSessions = async () => {
    try {
      const list = await api.listReplays();
      setSessions(list);
      if (!activeSessionId && list.length > 0) {
        setActiveSessionId(list[0].id);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    setWsMode('replay');
    void loadSessions();
    const timer = window.setInterval(() => void loadSessions(), 2000);
    return () => {
      window.clearInterval(timer);
      setWsMode('live');
    };
  }, []);

  const activeSession = sessions.find((s) => s.id === activeSessionId) ?? sessions[0] ?? null;

  const handleStart = async () => {
    setStarting(true);
    try {
      const created = await api.startReplay(selectedSymbolId, interval, 300, speed);
      setActiveSessionId(created.id);
      pushToast({
        title: 'Replay Session Started',
        detail: `${instrumentById[created.symbol_id]?.instrument_key ?? created.symbol_id} @ ${created.speed}x`,
        tone: 'replay',
      });
      await loadSessions();
    } catch (err) {
      pushToast({
        title: 'Replay Start Failed',
        detail: err instanceof Error ? err.message : 'No historical candles found for symbol',
        tone: 'bear',
      });
    } finally {
      setStarting(false);
    }
  };

  const handleControl = async (
    action: 'PLAY' | 'PAUSE' | 'STEP' | 'SPEED' | 'SEEK' | 'STOP',
    opts?: { speed?: number; seek_index?: number }
  ) => {
    if (!activeSession) return;
    try {
      const updated = await api.controlReplay(activeSession.id, action, opts);
      setSessions((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
    } catch (err) {
      pushToast({
        title: 'Replay Control Failed',
        detail: err instanceof Error ? err.message : 'Error',
        tone: 'bear',
      });
    }
  };

  const replaySymbolId = activeSession?.symbol_id ?? selectedSymbolId;
  const replayKey = instrumentById[replaySymbolId]?.instrument_key ?? `SYMBOL:${replaySymbolId}`;

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#0B0E14]">
      {/* Replay Transport Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#1E2433] bg-[#12161F] px-4 py-2.5">
        <div className="flex items-center gap-3">
          <span className="rounded bg-[#F59E0B]/15 px-2 py-0.5 text-[11px] font-bold text-[#F59E0B] ring-1 ring-[#F59E0B]/40">
            REPLAY STUDIO
          </span>

          <input
            type="text"
            value={symbolFilter}
            onChange={(e) => setSymbolFilter(e.target.value)}
            placeholder="Filter symbol..."
            className="w-32 rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 text-xs text-[#EAECEF] outline-none focus:border-[#F59E0B]"
          />

          <select
            value={selectedSymbolId}
            onChange={(e) => setSelectedSymbolId(Number(e.target.value))}
            className="rounded border border-[#1E2433] bg-[#0B0E14] px-2.5 py-1 text-xs text-[#EAECEF]"
          >
            {instruments
              .filter((i) =>
                !symbolFilter.trim()
                  ? true
                  : i.instrument_key.toLowerCase().includes(symbolFilter.trim().toLowerCase())
              )
              .slice(0, 150)
              .map((inst) => (
                <option key={inst.symbol_id} value={inst.symbol_id}>
                  {inst.instrument_key}
                </option>
              ))}
          </select>

          <select
            value={interval}
            onChange={(e) => setIntervalVal(e.target.value)}
            className="rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 text-xs text-[#EAECEF]"
          >
            <option value="1m">1m</option>
            <option value="5m">5m</option>
          </select>

          <button
            type="button"
            disabled={starting}
            onClick={() => void handleStart()}
            className="rounded bg-[#F59E0B] px-3 py-1 text-xs font-bold text-[#0B0E14] hover:bg-[#D97706] disabled:opacity-50"
          >
            {starting ? 'Starting...' : 'New Replay'}
          </button>

          {sessions.length > 1 && (
            <select
              value={activeSession?.id ?? ''}
              onChange={(e) => setActiveSessionId(e.target.value)}
              className="rounded border border-[#1E2433] bg-[#0B0E14] px-2 py-1 text-xs text-[#848E9C]"
            >
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  Session {s.id.slice(0, 6)} ({instrumentById[s.symbol_id]?.instrument_key ?? s.symbol_id})
                </option>
              ))}
            </select>
          )}
        </div>

        {activeSession && (
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1 rounded border border-[#1E2433] bg-[#0B0E14] p-1">
              <button
                type="button"
                onClick={() => void handleControl('PLAY')}
                title="Play"
                className="rounded p-1 text-[#089981] hover:bg-[#171C28]"
              >
                <Play className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleControl('PAUSE')}
                title="Pause"
                className="rounded p-1 text-[#F59E0B] hover:bg-[#171C28]"
              >
                <Pause className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleControl('STEP')}
                title="Step 1 Candle"
                className="rounded p-1 text-[#EAECEF] hover:bg-[#171C28]"
              >
                <SkipForward className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void handleControl('STOP')}
                title="Stop"
                className="rounded p-1 text-[#F23645] hover:bg-[#171C28]"
              >
                <Square className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="flex items-center gap-1 text-[11px]">
              <FastForward className="h-3.5 w-3.5 text-[#F59E0B]" />
              {SPEEDS.map((sp) => (
                <button
                  key={sp}
                  type="button"
                  onClick={() => {
                    setSpeed(sp);
                    void handleControl('SPEED', { speed: sp });
                  }}
                  className={`mono rounded px-1.5 py-0.5 ${
                    activeSession.speed === sp
                      ? 'bg-[#F59E0B]/20 text-[#F59E0B] font-bold'
                      : 'text-[#848E9C] hover:text-[#EAECEF]'
                  }`}
                >
                  {sp}x
                </button>
              ))}
            </div>

            <div className="mono text-xs text-[#848E9C]">
              {activeSession.current_index} / {activeSession.total_candles} ({activeSession.status})
            </div>
          </div>
        )}
      </div>

      {/* Scrubber Bar */}
      {activeSession && activeSession.total_candles > 0 && (
        <div className="flex items-center gap-3 border-b border-[#1E2433] bg-[#0B0E14] px-4 py-1.5">
          <input
            type="range"
            min={0}
            max={Math.max(0, activeSession.total_candles - 1)}
            value={activeSession.current_index}
            onChange={(e) =>
              void handleControl('SEEK', { seek_index: Number(e.target.value) })
            }
            className="flex-1"
          />
          <span className="mono text-[11px] text-[#848E9C]">
            {activeSession.current_time
              ? new Date(activeSession.current_time).toLocaleString()
              : '—'}
          </span>
        </div>
      )}

      {/* Main Split: Chart + Replay Positions | Replay Order Ticket */}
      <div className="grid flex-1 min-h-0 grid-cols-[1fr_300px]">
        <div className="flex min-w-0 flex-col overflow-hidden">
          <div className="flex-1 min-h-0">
            <CandlestickChart symbolId={replaySymbolId} instrumentKey={replayKey} />
          </div>
          <div className="h-44 shrink-0 overflow-auto border-t border-[#1E2433] bg-[#12161F]">
            <div className="border-b border-[#1E2433] px-3 py-1.5 text-[11px] font-bold text-[#848E9C]">
              Sandbox Positions ({openPositions.length})
            </div>
            <table className="w-full text-left text-xs">
              <thead className="text-[11px] text-[#848E9C] border-b border-[#1E2433]">
                <tr>
                  <th className="px-3 py-1">Symbol</th>
                  <th className="px-3 py-1 text-right">Qty</th>
                  <th className="px-3 py-1 text-right">Avg</th>
                  <th className="px-3 py-1 text-right">LTP</th>
                  <th className="px-3 py-1 text-right">Unrealized</th>
                  <th className="px-3 py-1 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1E2433]/60">
                {openPositions.map((p) => {
                  const qty = Number(p.net_qty);
                  const avg = Number(p.avg_entry_price);
                  const ltp = ticks[p.symbol_id] ? Number(ticks[p.symbol_id].ltp) : avg;
                  const upnl = (ltp - avg) * qty;
                  return (
                    <tr key={`${p.symbol_id}-${p.product_type}`}>
                      <td className="px-3 py-1.5 font-semibold">
                        {instrumentById[p.symbol_id]?.instrument_key ?? `#${p.symbol_id}`}
                      </td>
                      <td className={`mono px-3 py-1.5 text-right ${qty > 0 ? 'text-[#089981]' : 'text-[#F23645]'}`}>
                        {qty}
                      </td>
                      <td className="mono px-3 py-1.5 text-right">{formatPrice(avg)}</td>
                      <td className="mono px-3 py-1.5 text-right">{formatPrice(ltp)}</td>
                      <td className={`mono px-3 py-1.5 text-right ${upnl >= 0 ? 'text-[#089981]' : 'text-[#F23645]'}`}>
                        {formatMoney(upnl, activeAccount?.currency ?? 'INR')}
                      </td>
                      <td className="px-3 py-1.5 text-right">
                        <button
                          type="button"
                          onClick={async () => {
                            if (!activeAccount) return;
                            await api.exitPositions(activeAccount.id, p.symbol_id);
                            await refreshAccountState();
                          }}
                          className="rounded border border-[#F23645]/40 px-2 py-0.5 text-[10px] text-[#F23645]"
                        >
                          Exit
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {openPositions.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-[#848E9C]">
                      Place trades during replay to see sandbox positions here.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="border-l border-[#1E2433] bg-[#12161F] overflow-y-auto">
          <OrderTicket symbolId={replaySymbolId} instrumentKey={replayKey} />
        </div>
      </div>
    </div>
  );
}
