import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ShieldAlert } from 'lucide-react';
import { api } from '../../api/client';
import { useMarketStore, useToastStore } from '../../stores/useMarketStore';
import type { SystemTelemetryResponse } from '../../types/developer';

export function SystemTelemetryBar() {
  const navigate = useNavigate();
  const wsConnected = useMarketStore((s) => s.wsConnected);
  const wsLatencyMs = useMarketStore((s) => s.wsLatencyMs);
  const pushToast = useToastStore((s) => s.push);
  const [tel, setTel] = useState<SystemTelemetryResponse | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      api
        .getSystemTelemetry()
        .then((res) => {
          if (!cancelled) setTel(res);
        })
        .catch(() => {});
    };
    load();
    const id = window.setInterval(load, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  const handleKillAll = async () => {
    try {
      const res = await api.killAllStrategies();
      pushToast({
        title: `Global Kill Switch: ${res.killed} strategies stopped`,
        tone: 'bear',
      });
    } catch {
      // ignore
    }
  };

  return (
    <footer className="flex h-7 shrink-0 items-center justify-between border-t border-[#1E2433] bg-[#0B0E14] px-3 mono text-[10px] text-[#848E9C]">
      <div className="flex items-center gap-3">
        <span className="flex items-center gap-1.5">
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              wsConnected ? 'bg-[#089981]' : 'bg-[#F23645]'
            }`}
          />
          <span className={wsConnected ? 'text-[#089981]' : 'text-[#F23645]'}>
            Feeds {wsConnected ? 'LIVE' : 'RECONNECTING'}
          </span>
        </span>
        <span>Quotes: {tel?.quotes_active ?? 0}</span>
        <span>WS RTT: {wsLatencyMs}ms</span>
      </div>

      <div className="flex items-center gap-3">
        <span>Order Queue: {tel?.queued_orders ?? 0} pending</span>
        <button
          type="button"
          onClick={() => navigate('/backtest')}
          className="text-[#EAECEF] hover:text-[#3B82F6]"
        >
          Active Strategies:{' '}
          <strong className={(tel?.active_strategies ?? 0) > 0 ? 'text-[#089981]' : 'text-[#848E9C]'}>
            {tel?.active_strategies ?? 0} RUNNING
          </strong>
        </button>
      </div>

      <div className="flex items-center gap-3">
        <span>
          DB Pool: {(tel?.db_pool_size ?? 0) - (tel?.db_pool_idle ?? 0)}/{tel?.db_pool_size ?? 0}
        </span>
        {(tel?.active_strategies ?? 0) > 0 && (
          <button
            type="button"
            onClick={() => void handleKillAll()}
            className="flex items-center gap-1 rounded border border-[#F23645]/60 bg-[#F23645]/10 px-1.5 py-0.5 font-bold text-[#F23645] hover:bg-[#F23645]/20"
          >
            <ShieldAlert className="h-2.5 w-2.5" />
            KILL ALL
          </button>
        )}
      </div>
    </footer>
  );
}
