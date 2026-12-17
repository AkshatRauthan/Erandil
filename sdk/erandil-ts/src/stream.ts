export interface StreamSubscription {
  channel: 'orderbook' | 'trades' | 'orders' | 'positions' | 'rms';
  segment: string;
  symbol?: string;
}

export class ErandilStream {
  private ws: WebSocket | null = null;
  private subs: StreamSubscription[] = [];
  private closed = false;
  private delayMs: number;
  private readonly handlers = new Map<string, Set<(payload: unknown) => void>>();

  constructor(
    private readonly config: {
      apiKey: string;
      wsUrl?: string;
      reconnectDelayMs?: number;
    }
  ) {
    this.delayMs = config.reconnectDelayMs ?? 1000;
  }

  on(event: string, cb: (payload: unknown) => void): void {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)!.add(cb);
  }

  private emit(event: string, payload: unknown): void {
    this.handlers.get(event)?.forEach((cb) => cb(payload));
  }

  connect(): void {
    this.closed = false;
    const url = `${this.config.wsUrl ?? 'ws://localhost:8080/ws/v1/stream'}?api_key=${encodeURIComponent(this.config.apiKey)}`;
    this.ws = new WebSocket(url);

    this.ws.onopen = () => {
      this.delayMs = this.config.reconnectDelayMs ?? 1000;
      this.emit('open', null);
      if (this.subs.length > 0) {
        this.ws?.send(JSON.stringify({ op: 'subscribe', channels: this.subs }));
      }
    };

    this.ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as { type?: string };
        this.emit(msg.type ?? 'message', msg);
      } catch {
        this.emit('message', ev.data);
      }
    };

    this.ws.onclose = () => {
      this.emit('close', null);
      if (!this.closed) {
        const wait = this.delayMs;
        this.delayMs = Math.min(this.delayMs * 2, 30_000);
        setTimeout(() => this.connect(), wait);
      }
    };
  }

  subscribe(channels: StreamSubscription[]): void {
    this.subs.push(...channels);
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ op: 'subscribe', channels }));
    }
  }

  close(): void {
    this.closed = true;
    this.ws?.close();
  }
}
