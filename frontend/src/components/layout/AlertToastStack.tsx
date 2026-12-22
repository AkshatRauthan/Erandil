import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, Trophy, X } from 'lucide-react';
import { useAlertStore } from '../../stores/useAlertStore';
import { useMarketStore } from '../../stores/useMarketStore';

export function AlertToastStack() {
  const navigate = useNavigate();
  const { alerts, setAlerts, toasts, dismissAlertToast, pushAlertToast } = useAlertStore();
  const ticks = useMarketStore((s) => s.ticks);
  const setSelectedSymbolId = useMarketStore((s) => s.setSelectedSymbolId);
  const triggeredIdsRef = useRef<Set<string>>(new Set());

  // Evaluate active client price alerts across all routes
  useEffect(() => {
    if (alerts.length === 0) return;
    let changed = false;
    const next = alerts.map((al) => {
      if (al.status !== 'ACTIVE' || triggeredIdsRef.current.has(al.id)) return al;
      const tick = ticks[al.symbol_id];
      if (!tick) return al;
      const ltp = Number(tick.ltp);
      const thr = Number(al.threshold);
      if (!Number.isFinite(ltp) || !Number.isFinite(thr)) return al;

      const hit =
        al.condition_category === 'PRICE' &&
        ((al.operator === 'GTE' && ltp >= thr) ||
          (al.operator === 'LTE' && ltp <= thr) ||
          (al.operator === 'CROSS' && Math.abs(ltp - thr) / Math.max(1e-6, thr) <= 0.0005));

      if (hit) {
        triggeredIdsRef.current.add(al.id);
        changed = true;
        pushAlertToast(
          {
            symbolId: al.symbol_id,
            instrumentKey: al.instrument_key,
            title: `Alert Triggered: ${al.instrument_key}`,
            detail: `LTP ${ltp.toFixed(2)} (${al.operator} ${thr.toFixed(2)})${al.memo ? ` · ${al.memo}` : ''}`,
            tone: 'alert',
          },
          (al.sound_tone as 'SONAR' | 'TICK' | 'BELL') || 'SONAR'
        );
        return { ...al, status: 'TRIGGERED' as const, last_triggered_at: new Date().toISOString() };
      }
      return al;
    });
    if (changed) {
      setAlerts(next);
    }
  }, [ticks, alerts, setAlerts, pushAlertToast]);

  if (toasts.length === 0) return null;

  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-[340px] flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto rounded-md border bg-[#12161F]/95 p-3 shadow-2xl backdrop-blur ${
            t.tone === 'challenge'
              ? 'border-[#089981]/60'
              : 'border-[#F59E0B]/60'
          }`}
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2">
              {t.tone === 'challenge' ? (
                <Trophy className="h-4 w-4 text-[#089981]" />
              ) : (
                <Bell className="h-4 w-4 text-[#F59E0B]" />
              )}
              <span className="text-xs font-bold text-[#EAECEF]">{t.title}</span>
            </div>
            <button
              type="button"
              aria-label="Dismiss alert"
              onClick={() => dismissAlertToast(t.id)}
              className="text-[#848E9C] hover:text-[#EAECEF]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <p className="mt-1 mono text-[11px] text-[#848E9C]">{t.detail}</p>
          {t.symbolId && (
            <div className="mt-2 flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setSelectedSymbolId(t.symbolId!);
                  navigate('/');
                  dismissAlertToast(t.id);
                }}
                className="rounded border border-[#3B82F6]/40 bg-[#3B82F6]/15 px-2 py-0.5 text-[10px] font-semibold text-[#3B82F6] hover:bg-[#3B82F6]/25"
              >
                Open in Terminal
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
