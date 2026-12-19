import { useEffect, useRef, useState } from 'react';
import { Pause, Play, Radio, Send, Trash2, Wifi, WifiOff } from 'lucide-react';
import { CodeBlock } from '../components/CodeBlock';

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
    if (dir === 'in') {
      setMsgCount((c) => c + 1);
      if (pausedRef.current) return;
    }
    const id = ++seqRef.current;
    const ts = new Date().toISOString().slice(11, 23);
    setFrames((prev) => [{ id, dir, ts, raw }, ...prev.slice(0, 149)]);
  };

  const connect = () => {
    if (wsRef.current) wsRef.current.close();
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const qs = apiKey ? `?api_key=${encodeURIComponent(apiKey)}` : '';
    const url = `${proto}//${window.location.host}/ws/v1/stream${qs}`;
    const ws = new WebSocket(url);
    wsRef.current = ws;

    ws.onopen = () => {
      setConnected(true);
      pushFrame('out', JSON.stringify({ event: 'CONNECTED', url }));
    };
    ws.onmessage = (ev) => {
      const txt = String(ev.data);
      if (txt.includes('"pong"') && pingSentRef.current !== null) {
        setRttMs(Math.round(performance.now() - pingSentRef.current));
        pingSentRef.current = null;
      }
      pushFrame('in', txt);
    };
    ws.onclose = () => {
      setConnected(false);
      setActiveSubs([]);
    };
  };

  const disconnect = () => {
    wsRef.current?.close();
    wsRef.current = null;
  };

  const sendSubscribe = (ch: string) => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    const cmd = JSON.stringify({ op: 'subscribe', channels: [ch] });
    wsRef.current.send(cmd);
    pushFrame('out', cmd);
    setActiveSubs((prev) => (prev.includes(ch) ? prev : [...prev, ch]));
  };

  const sendPing = () => {
    if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    pingSentRef.current = performance.now();
    const cmd = JSON.stringify({ op: 'ping' });
    wsRef.current.send(cmd);
    pushFrame('out', cmd);
  };

  const visibleFrames = filterText.trim()
    ? frames.filter((f) => f.raw.toLowerCase().includes(filterText.trim().toLowerCase()))
    : frames;

  return (
    <div className="mx-auto max-w-[1440px] space-y-5 p-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-extrabold tracking-tight text-[#EAECEF]">
            Live WebSocket Stream Inspector
          </h1>
          <p className="mt-1 text-xs text-[#8B96A8]">
            Multiplex real-time <span className="mono text-[#22D3EE]">/ws/v1/stream</span> frames: ticks, order updates, and strategy signals.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 mono text-[11px]">
          <span
            className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 font-bold ${
              connected
                ? 'border-[#00C896]/40 bg-[#00C896]/10 text-[#00C896]'
                : 'border-[#1E2736] bg-[#0E131B] text-[#8B96A8]'
            }`}
          >
            {connected ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
            {connected ? 'CONNECTED' : 'DISCONNECTED'}
          </span>
          <span className="rounded-md border border-[#1E2736] bg-[#0E131B] px-2.5 py-1 text-[#EAECEF]">
            Frames: {msgCount}
          </span>
          {rttMs !== null && (
            <span className="rounded-md border border-[#1E2736] bg-[#0E131B] px-2.5 py-1 text-[#22D3EE]">
              RTT: {rttMs} ms
            </span>
          )}
        </div>
      </div>

      {/* Controls Bar */}
      <div className="dev-card flex flex-wrap items-center justify-between gap-3 rounded-xl p-4 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          {!connected ? (
            <button
              type="button"
              onClick={connect}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#00C896] px-4 py-1.5 font-bold text-[#080B10] hover:opacity-90"
            >
              <Radio className="h-3.5 w-3.5" />
              Connect Stream
            </button>
          ) : (
            <button
              type="button"
              onClick={disconnect}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#F23645]/40 bg-[#F23645]/10 px-4 py-1.5 font-semibold text-[#F87171]"
            >
              Disconnect
            </button>
          )}
          <button
            type="button"
            disabled={!connected}
            onClick={sendPing}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#1E2736] bg-[#141B26] px-3 py-1.5 font-medium text-[#EAECEF] disabled:opacity-40"
          >
            <Send className="h-3.5 w-3.5" />
            Ping RTT
          </button>
          <button
            type="button"
            onClick={() => setPaused((p) => !p)}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#1E2736] bg-[#141B26] px-3 py-1.5 font-medium text-[#EAECEF]"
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
            className="inline-flex items-center gap-1.5 rounded-md border border-[#1E2736] bg-[#141B26] px-3 py-1.5 text-[#8B96A8] hover:text-[#EAECEF]"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Clear
          </button>
        </div>

        <input
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
          placeholder="Filter frames (e.g. BTCUSDT, tick)..."
          className="h-8 w-64 rounded-md border border-[#1E2736] bg-[#0A0F17] px-3 mono text-xs text-[#EAECEF] placeholder-[#5D687B] focus:border-[#3B82F6] focus:outline-none"
        />
      </div>

      {/* Quick Channel Subscribe Chips */}
      <div className="dev-card space-y-3 rounded-xl p-4 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-[#8B96A8]">Subscribe channel:</span>
          {CHANNEL_PRESETS.map((ch) => {
            const subbed = activeSubs.includes(ch);
            return (
              <button
                key={ch}
                type="button"
                disabled={!connected}
                onClick={() => sendSubscribe(ch)}
                className={`rounded-md border px-2.5 py-1 mono text-[11px] transition-colors disabled:opacity-40 ${
                  subbed
                    ? 'border-[#22D3EE]/50 bg-[#22D3EE]/15 text-[#22D3EE]'
                    : 'border-[#1E2736] bg-[#0A0F17] text-[#EAECEF] hover:border-[#3B82F6]'
                }`}
              >
                {ch}
              </button>
            );
          })}
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (customChannel.trim()) sendSubscribe(customChannel.trim());
          }}
          className="flex items-center gap-2"
        >
          <input
            value={customChannel}
            onChange={(e) => setCustomChannel(e.target.value)}
            placeholder="Custom channel (e.g. orders.{account_id})"
            className="h-8 flex-1 rounded-md border border-[#1E2736] bg-[#0A0F17] px-3 mono text-xs text-[#EAECEF]"
          />
          <button
            type="submit"
            disabled={!connected}
            className="h-8 rounded-md bg-[#3B82F6] px-3.5 font-semibold text-white disabled:opacity-40"
          >
            Subscribe
          </button>
        </form>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        {/* Live Frame Feed */}
        <div className="dev-card flex max-h-[440px] flex-col overflow-hidden rounded-xl xl:col-span-8">
          <div className="border-b border-[#1E2736] px-4 py-2.5 text-[11px] font-bold uppercase tracking-wider text-[#EAECEF]">
            Live Frame Log ({visibleFrames.length})
          </div>
          <div className="flex-1 divide-y divide-[#1E2736] overflow-y-auto mono text-[11px]">
            {visibleFrames.map((f) => (
              <div key={f.id} className="flex gap-3 px-4 py-2 hover:bg-[#141B26]/50">
                <span className="shrink-0 text-[#5D687B]">{f.ts}</span>
                <span
                  className={`w-8 shrink-0 font-bold ${
                    f.dir === 'out' ? 'text-[#F5B700]' : 'text-[#00C896]'
                  }`}
                >
                  {f.dir === 'out' ? 'OUT' : 'IN'}
                </span>
                <span className="min-w-0 flex-1 break-all text-[#D6DCE5]">{f.raw}</span>
              </div>
            ))}
            {visibleFrames.length === 0 && (
              <div className="p-10 text-center font-sans text-xs text-[#8B96A8]">
                Click <strong>Connect Stream</strong> and subscribe to a channel chip like{' '}
                <code className="mono text-[#22D3EE]">ticks.*</code> to watch live market frames.
              </div>
            )}
          </div>
        </div>

        {/* Python / TS Snippets */}
        <div className="space-y-3 xl:col-span-4">
          <CodeBlock
            title="Python (erandil-py)"
            language="python"
            code={`import asyncio
from erandil import ErandilStream

async def on_msg(msg):
    print(msg)

stream = ErandilStream(api_key="er_live_...")
stream.subscribe([{"op": "subscribe", "channels": ["ticks.BINANCE:BTCUSDT"]}])
asyncio.run(stream.listen(on_msg))`}
          />
          <CodeBlock
            title="TypeScript (@erandil/sdk)"
            language="typescript"
            code={`const ws = new WebSocket("ws://localhost:8080/ws/v1/stream?api_key=er_live_...");
ws.onopen = () => {
  ws.send(JSON.stringify({
    op: "subscribe",
    channels: ["ticks.BINANCE:BTCUSDT", "orders.*"]
  }));
};
ws.onmessage = (e) => console.log(JSON.parse(e.data));`}
          />
        </div>
      </div>
    </div>
  );
}
