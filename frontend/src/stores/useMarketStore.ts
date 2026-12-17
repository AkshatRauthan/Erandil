import { create } from 'zustand';
import { api, getStoredTokens } from '../api/client';
import type {
  InstrumentItem,
  MarketTick,
  Order,
  Position,
  SearchInstrumentRow,
  TradingAccount,
  WsInboundMessage,
} from '../types/api';
import { getInstrumentSegment, type MarketSegment } from '../utils/segment';

interface ToastItem {
  id: string;
  title: string;
  detail?: string;
  tone: 'bull' | 'bear' | 'info' | 'replay';
}

interface ToastState {
  toasts: ToastItem[];
  push: (toast: Omit<ToastItem, 'id'>) => void;
  dismiss: (id: string) => void;
}

export const useToastStore = create<ToastState>((set) => ({
  toasts: [],
  push: (toast) => {
    const id = crypto.randomUUID();
    set((s) => ({ toasts: [...s.toasts.slice(-4), { ...toast, id }] }));
    setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, 4500);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

interface MarketState {
  instruments: InstrumentItem[];
  instrumentById: Record<number, InstrumentItem>;
  instrumentMetaById: Record<number, SearchInstrumentRow>;
  ticks: Record<number, MarketTick>;
  prevCloseById: Record<number, number>;
  selectedSymbolId: number;
  marketSegment: MarketSegment;
  equityRegion: 'IN' | 'US';
  fnoUnderlying: string;
  accounts: TradingAccount[];
  activeAccountId: string | null;
  orders: Order[];
  positions: Position[];
  wsConnected: boolean;
  wsMode: 'live' | 'replay';
  wsLatencyMs: number;
  socket: WebSocket | null;

  initMarketData: () => Promise<void>;
  refreshAccountState: () => Promise<void>;
  setSelectedSymbolId: (id: number) => void;
  setMarketSegment: (segment: MarketSegment) => void;
  setEquityRegion: (region: 'IN' | 'US') => void;
  setFnoUnderlying: (underlying: string) => void;
  setActiveAccountId: (id: string) => void;
  setWsMode: (mode: 'live' | 'replay') => void;
  connectWs: (mode?: 'live' | 'replay') => void;
  disconnectWs: () => void;
}

let reconnectTimer: number | null = null;

function dedupeAccounts(rows: TradingAccount[], activeId: string | null): TradingAccount[] {
  const byKey = new Map<string, TradingAccount>();
  for (const acc of rows) {
    const key = `${acc.mode}:${acc.currency}`;
    const existing = byKey.get(key);
    if (!existing || acc.id === activeId) {
      byKey.set(key, acc);
    }
  }
  return Array.from(byKey.values()).sort((a, b) =>
    `${a.mode}:${a.currency}`.localeCompare(`${b.mode}:${b.currency}`)
  );
}

export const useMarketStore = create<MarketState>((set, get) => ({
  instruments: [],
  instrumentById: {},
  instrumentMetaById: {},
  ticks: {},
  prevCloseById: {},
  selectedSymbolId: 1,
  marketSegment: 'EQUITY',
  equityRegion: (typeof window !== 'undefined' && localStorage.getItem('erandil:equity_region') === 'US') ? 'US' : 'IN',
  fnoUnderlying: (typeof window !== 'undefined' && localStorage.getItem('erandil:fno_underlying')) || 'NIFTY',
  accounts: [],
  activeAccountId: null,
  orders: [],
  positions: [],
  wsConnected: false,
  wsMode: 'live',
  wsLatencyMs: 0,
  socket: null,

  initMarketData: async () => {
    try {
      const [instruments, metaRows, quotes, rawAccounts] = await Promise.all([
        api.listInstruments(),
        api.searchInstruments('', undefined, 500).catch(() => [] as SearchInstrumentRow[]),
        api.listQuotes(),
        api.getAccounts().catch(() => [] as TradingAccount[]),
      ]);

      const accounts = dedupeAccounts(rawAccounts, get().activeAccountId);

      const instrumentById: Record<number, InstrumentItem> = {};
      for (const inst of instruments) {
        instrumentById[inst.symbol_id] = inst;
      }

      const instrumentMetaById: Record<number, SearchInstrumentRow> = {};
      for (const row of metaRows) {
        instrumentMetaById[row.symbol_id] = row;
      }

      const ticks: Record<number, MarketTick> = {};
      const prevCloseById: Record<number, number> = {};
      for (const q of quotes) {
        ticks[q.symbol_id] = q;
        prevCloseById[q.symbol_id] = Number(q.ltp);
      }

      const preferred =
        instruments.find((i) => i.instrument_key === 'NSE:NIFTY50') ??
        instruments.find((i) => i.instrument_key === 'BINANCE:BTCUSDT') ??
        instruments[0];

      const livePaper = accounts.find((a) => a.mode === 'LIVE_PAPER') ?? accounts[0] ?? null;

      set((s) => ({
        instruments,
        instrumentById,
        instrumentMetaById: { ...s.instrumentMetaById, ...instrumentMetaById },
        ticks: { ...s.ticks, ...ticks },
        prevCloseById: { ...prevCloseById, ...s.prevCloseById },
        selectedSymbolId:
          s.instrumentById[s.selectedSymbolId] || instruments.length === 0
            ? s.selectedSymbolId
            : preferred?.symbol_id ?? 1,
        accounts,
        activeAccountId: s.activeAccountId ?? livePaper?.id ?? null,
      }));

      await get().refreshAccountState();
    } catch {
      // backend might still be booting
    }
  },

  refreshAccountState: async () => {
    const aid = get().activeAccountId;
    if (!aid) return;
    try {
      const [rawAccounts, orders, positions] = await Promise.all([
        api.getAccounts(),
        api.getOrders(aid),
        api.getPositions(aid),
      ]);
      const accounts = dedupeAccounts(rawAccounts, aid);
      set({ accounts, orders, positions });
    } catch {
      // ignore if unauthenticated
    }
  },

  setSelectedSymbolId: (id) => {
    const inst = get().instrumentById[id];
    const seg = inst ? getInstrumentSegment(inst.instrument_key) : get().marketSegment;
    set({ selectedSymbolId: id, marketSegment: seg });
  },

  setMarketSegment: (segment) => {
    const currentInst = get().instrumentById[get().selectedSymbolId];
    const currentSeg = currentInst ? getInstrumentSegment(currentInst.instrument_key) : null;
    if (currentSeg === segment) {
      set({ marketSegment: segment });
      return;
    }
    const firstInSegment = get().instruments.find(
      (i) => getInstrumentSegment(i.instrument_key) === segment
    );
    set({
      marketSegment: segment,
      selectedSymbolId: firstInSegment ? firstInSegment.symbol_id : get().selectedSymbolId,
    });
  },

  setEquityRegion: (region) => {
    try {
      localStorage.setItem('erandil:equity_region', region);
    } catch {
      // ignore
    }
    set({ equityRegion: region });
  },

  setFnoUnderlying: (underlying) => {
    try {
      localStorage.setItem('erandil:fno_underlying', underlying);
    } catch {
      // ignore
    }
    set({ fnoUnderlying: underlying });
  },

  setActiveAccountId: (id) => {
    const acc = get().accounts.find((a) => a.id === id);
    const nextMode = acc?.mode === 'REPLAY_SANDBOX' ? 'replay' : 'live';
    set({ activeAccountId: id });
    void get().refreshAccountState();
    if (nextMode !== get().wsMode) {
      get().connectWs(nextMode);
    }
  },

  setWsMode: (mode) => {
    if (mode !== get().wsMode) {
      get().connectWs(mode);
    }
  },

  connectWs: (modeOverride) => {
    const mode = modeOverride ?? get().wsMode;
    const prev = get().socket;
    if (prev) {
      prev.close();
    }
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    const tokens = getStoredTokens();
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const params = new URLSearchParams({ mode });
    if (tokens?.access_token) {
      params.set('token', tokens.access_token);
    }
    const url = `${proto}//${window.location.host}/ws/stream?${params.toString()}`;
    const ws = new WebSocket(url);

    ws.onopen = () => {
      set({ wsConnected: true, wsMode: mode, socket: ws });
    };

    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data) as WsInboundMessage;
        if (msg.type === 'ticks') {
          const nextTicks: Record<number, MarketTick> = {};
          const nextPrev: Record<number, number> = {};
          let latestLatency = get().wsLatencyMs;
          const existingPrev = get().prevCloseById;
          for (const t of msg.data) {
            nextTicks[t.symbol_id] = t;
            if (!existingPrev[t.symbol_id]) {
              nextPrev[t.symbol_id] = Number(t.ltp);
            }
            if (t.ingest_ts_ns > 0) {
              const nowMs = Date.now();
              const ingestMs = Math.floor(t.ingest_ts_ns / 1_000_000);
              const diff = Math.max(0, nowMs - ingestMs);
              if (diff < 60_000) latestLatency = diff;
            }
          }
          set((s) => ({
            ticks: { ...s.ticks, ...nextTicks },
            prevCloseById: { ...nextPrev, ...s.prevCloseById },
            wsLatencyMs: latestLatency,
          }));
        } else if (msg.type === 'order_update') {
          const updated = msg.order;
          const activeAid = get().activeAccountId;
          if (!activeAid || updated.account_id === activeAid) {
            set((s) => {
              const exists = s.orders.some((o) => o.id === updated.id);
              const orders = exists
                ? s.orders.map((o) => (o.id === updated.id ? updated : o))
                : [updated, ...s.orders];
              return { orders };
            });

            if (updated.status === 'FILLED') {
              const key = get().instrumentById[updated.symbol_id]?.instrument_key ?? `#${updated.symbol_id}`;
              useToastStore.getState().push({
                title: `${updated.side} ${key} FILLED`,
                detail: `${updated.filled_qty} @ ${updated.avg_fill_price ?? updated.limit_price ?? 'MKT'}`,
                tone: updated.side === 'BUY' ? 'bull' : 'bear',
              });
              void get().refreshAccountState();
            } else if (updated.status === 'REJECTED') {
              useToastStore.getState().push({
                title: 'Order Rejected',
                detail: updated.reject_reason ?? 'RMS check failed',
                tone: 'bear',
              });
            }
          }
        }
      } catch {
        // ignore malformed frames
      }
    };

    ws.onclose = () => {
      set({ wsConnected: false, socket: null });
      reconnectTimer = window.setTimeout(() => {
        get().connectWs(get().wsMode);
      }, 2500);
    };

    ws.onerror = () => {
      ws.close();
    };
  },

  disconnectWs: () => {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    const s = get().socket;
    if (s) s.close();
    set({ socket: null, wsConnected: false });
  },
}));
