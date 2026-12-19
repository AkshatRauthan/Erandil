import { useEffect, useRef, useState } from 'react';
import { Pause, Play, Radio, Send, Trash2, Wifi, WifiOff } from 'lucide-react';
import { CoinbaseCodeBlock } from '../components/CoinbaseCodeBlock';

interface WsFrame {
  id: number;
  dir: 'in' | 'out';
  ts: string;
  raw: string;
}

const CHANNEL_PRESETS = [
  'ticks.BINANCE:BTCUSDT',
  'ticks.BINANCE:ETHUSDT',
  'ticks.NSE:NIFTY50',
  'ticks.*',
  'orders.*',
  'strategies.*',
  '*',
];

export function WebSocketInspectorPage({ apiKey }: { apiKey: string }) {
  const wsRef = useRef<WebSocket | null>(null);
  const seqRef = useRef(0);
  const [connected, setConnected] = useState(false);
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  const [frames, setFrames] = useState<WsFrame[]>([]);
  const [customChannel, setCustomChannel] = useState('ticks.BINANCE:BTCUSDT');
  const [activeSubs, setActiveSubs] = useState<string[]>([]);
  const [filterText, setFilterText] = useState('');
  const [msgCount, setMsgCount] = useState(0);
  const [rttMs, setRttMs] = useState<number | null>(null);
  const pingSentRef = useRef<number | null>(null);

  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  useEffect(() => {
    return () => {
      wsRef.current?.close();
    };
  }, []);

  const pushFrame = (dir: 'in' | 'out', raw: string) => {
    if (pausedRef.current && dir === 'in') return;
    setMsgCount((c) => c + 1);
    setFrames((prev) => [
      { id: ++seqRef.current, dir, ts: new Date().toLocaleTimeString(), raw },
      ...prev.slice(0, 149),
    ]);
  };

  const connect = () => {
    wsRef.current?.close();
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const qs = apiKey.trim() ? `?api_key=${encodeURIComponent(apiKey.trim())}` : '';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/v1/stream${qs}`);
    wsRef.current = ws;

    ws.onopen = () => {
      setConnected(true);
      pushFrame('in', JSON.stringify({ event: 'socket.open', url: '/ws/v1/stream' }));
    };
    ws.onmessage = (ev) => {
      const data = String(ev.data);
      if (pingSentRef.current !== null && data.includes('"pong"')) {
        setRttMs(Math.round(performance.now() - pingSentRef.current));
        pingSentRef.current = null;
      }
      pushFrame('in', data);
    };
    ws.onclose = () => {
      setConnected(false);
      pushFrame('in', JSON.stringify({ event: 'socket.close' }));
    };
    ws.onerror = () => {
      pushFrame('in', JSON.stringify({ event: 'socket.error' }));
    };
  };

  const disconnect = () => {
    wsRef.current?.close();
    wsRef.current = null;
  };

  const sendJson = (payload: Record<string, unknown>) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    const raw = JSON.stringify(payload);
    wsRef.current.send(raw);
    pushFrame('out', raw);
  };

  const subscribe = (ch: string) => {
    const clean = ch.trim();
    if (!clean) return;
    sendJson({ op: 'subscribe', channels: [clean] });
    setActiveSubs((prev) => (prev.includes(clean) ? prev : [...prev, clean]));
  };

  const sendPing = () => {
    pingSentRef.current = performance.now();
    sendJson({ op: 'ping' });
  };

  const filtered = filterText.trim()
    ? frames.filter((f) => f.raw.toLowerCase().includes(filterText.trim().toLowerCase()))
    : frames;

  return (
    <div className="mx-auto max-w-[1180px] space-y-6 px-6 py-8">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b pb-5" style={{ borderColor: 'var(--border-hairline)' }}>
        <div className="space-y-1">
          <div className="text-xs font-semibold" style={{ color: 'var(--primary)' }}>
            DEV PORTAL · REALTIME
          </div>
          <h1 className="text-2xl font-bold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            Live WebSocket Stream Inspector
          </h1>
          <p className="text-sm" style={{ color: 'var(--text-secondary)' }}>
            Multiplex real-time <span className="inline-code">/ws/v1/stream</span> frames: ticks,
            order updates, and strategy signals.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 mono text-xs">
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-semibold"
            style={{
              backgroundColor: connected ? 'var(--bg-callout-success)' : 'var(--bg-card)',
              color: connected ? 'var(--text-callout-success)' : 'var(--text-muted)',
            }}
          >
            {connected ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
            {connected ? 'CONNECTED' : 'DISCONNECTED'}
          </span>
          <span
            className="rounded-full px-3 py-1"
            style={{ backgroundColor: 'var(--bg-card)', color: 'var(--text-heading)' }}
          >
            Frames: {msgCount}
          </span>
          {rttMs !== null && (
            <span
              className="rounded-full px-3 py-1 font-semibold"
              style={{ backgroundColor: 'var(--bg-active-nav)', color: 'var(--primary)' }}
            >
              RTT: {rttMs} ms
            </span>
          )}
        </div>
      </div>

      {/* Controls Card */}
      <div
        className="space-y-4 rounded-2xl border p-5"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-default)',
        }}
      >
        <div className="flex flex-wrap items-center gap-2">
          {!connected ? (
            <button
              type="button"
              onClick={connect}
              className="inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-xs font-semibold text-white"
              style={{ backgroundColor: 'var(--primary-cta)' }}
            >
              <Radio className="h-3.5 w-3.5" />
              Connect
            </button>
          ) : (
            <button
              type="button"
              onClick={disconnect}
              className="inline-flex h-9 items-center gap-1.5 rounded-full border px-4 text-xs font-semibold"
              style={{
                borderColor: 'var(--border-callout-danger)',
                backgroundColor: 'var(--bg-callout-danger)',
                color: 'var(--text-callout-danger)',
              }}
            >
              Disconnect
            </button>
          )}
          <button
            type="button"
            disabled={!connected}
            onClick={sendPing}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium disabled:opacity-40"
            style={{
              borderColor: 'var(--border-default)',
              color: 'var(--text-heading)',
            }}
          >
            <Send className="h-3.5 w-3.5" />
            Ping RTT
          </button>
          <button
            type="button"
            onClick={() => setPaused((v) => !v)}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium"
            style={{
              borderColor: 'var(--border-default)',
              color: 'var(--text-heading)',
            }}
          >
            {paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
            {paused ? 'Resume' : 'Pause'}
          </button>
          <button
            type="button"
            onClick={() => {
              setFrames([]);
              setMsgCount(0);
            }}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium"
            style={{
              borderColor: 'var(--border-default)',
              color: 'var(--text-secondary)',
            }}
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear
          </button>
          <input
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
            placeholder="Filter frames..."
            className="ml-auto h-9 w-48 rounded-full border px-3.5 text-xs focus:outline-none"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-hairline)',
              color: 'var(--text-primary)',
            }}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            value={customChannel}
            onChange={(e) => setCustomChannel(e.target.value)}
            className="h-8 w-56 rounded-xl border px-3 mono text-xs focus:outline-none"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-default)',
              color: 'var(--text-primary)',
            }}
          />
          <button
            type="button"
            disabled={!connected}
            onClick={() => subscribe(customChannel)}
            className="h-8 rounded-xl px-3 text-xs font-semibold text-white disabled:opacity-40"
            style={{ backgroundColor: 'var(--api-post)' }}
          >
            Subscribe
          </button>
          {CHANNEL_PRESETS.map((ch) => (
            <button
              key={ch}
              type="button"
              disabled={!connected}
              onClick={() => subscribe(ch)}
              className="rounded-full px-2.5 py-1 mono text-[10.5px] font-medium disabled:opacity-40"
              style={{
                backgroundColor: activeSubs.includes(ch) ? 'var(--bg-active-nav)' : 'var(--bg-card)',
                color: activeSubs.includes(ch) ? 'var(--primary)' : 'var(--text-heading)',
              }}
            >
              {ch}
            </button>
          ))}
        </div>
      </div>

      {/* Stream Log */}
      <div
        className="max-h-[420px] overflow-auto rounded-2xl border p-4 mono text-xs"
        style={{
          backgroundColor: 'var(--code-bg)',
          borderColor: 'var(--border-default)',
          color: 'var(--code-text)',
        }}
      >
        {filtered.length === 0 ? (
          <div className="py-12 text-center" style={{ color: 'var(--text-muted)' }}>
            Click Connect and subscribe to a channel to inspect live frames.
          </div>
        ) : (
          <div className="space-y-1.5">
            {filtered.map((f) => (
              <div
                key={f.id}
                className="flex gap-3 border-b pb-1.5"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <span className="shrink-0" style={{ color: 'var(--text-faint)' }}>
                  {f.ts}
                </span>
                <span
                  className="w-8 shrink-0 font-bold"
                  style={{ color: f.dir === 'out' ? 'var(--primary)' : '#16a34a' }}
                >
                  {f.dir === 'out' ? 'OUT' : 'IN'}
                </span>
                <span className="min-w-0 break-all">{f.raw}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <CoinbaseCodeBlock
        title="Connect from Python or TypeScript"
        tabs={[
          {
            id: 'py',
            label: 'stream.py',
            language: 'python',
            code: `from erandil import ErandilStream

stream = ErandilStream(api_key="er_live_your_key")
async for event in stream.subscribe(["ticks.BINANCE:BTCUSDT", "orders.*"]):
    print(event)`,
          },
          {
            id: 'ts',
            label: 'stream.ts',
            language: 'typescript',
            code: `import { ErandilStream } from '@erandil/sdk';

const stream = new ErandilStream({ apiKey: 'er_live_your_key' });
stream.on('open', () => stream.subscribe([{ channel: 'trades', segment: 'CRYPTO', symbol: 'BINANCE:BTCUSDT' }]));
stream.on('message', console.log);
stream.connect();`,
          },
        ]}
      />
    </div>
  );
}
