import type { OrderPreview, OrderResponse, PlaceOrderRequest, RmsStatus, Segment } from './types';

export interface ErandilClientConfig {
  apiKey: string;
  baseUrl?: string;
  maxRetries?: number;
  fetchImpl?: typeof fetch;
}

export class ErandilClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: ErandilClientConfig) {
    this.apiKey = config.apiKey;
    this.baseUrl = (config.baseUrl ?? 'http://localhost:8080').replace(/\/+$/, '');
    this.maxRetries = config.maxRetries ?? 3;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    idempotencyKey?: string
  ): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Api-Key': this.apiKey,
    };
    if (['POST', 'PATCH', 'PUT'].includes(method.toUpperCase())) {
      headers['X-Idempotency-Key'] = idempotencyKey ?? crypto.randomUUID();
    }

    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      if (res.status === 429 && attempt < this.maxRetries) {
        const retrySecs = Number(res.headers.get('Retry-After') ?? '1');
        await new Promise((r) => setTimeout(r, Math.max(50, retrySecs * 1000)));
        continue;
      }
      if (!res.ok) {
        throw new Error(`Erandil API ${res.status}: ${await res.text()}`);
      }
      return (await res.json()) as T;
    }
    throw new Error('Max retries exceeded');
  }

  placeOrder(req: PlaceOrderRequest, idempotencyKey?: string): Promise<OrderResponse> {
    return this.request<OrderResponse>('POST', '/api/v1/orders', req, idempotencyKey);
  }

  previewOrder(
    req: Pick<PlaceOrderRequest, 'symbol_id' | 'side' | 'qty' | 'product_type' | 'limit_price'>
  ): Promise<OrderPreview> {
    return this.request<OrderPreview>('POST', '/api/v1/orders/preview', req);
  }

  getRmsStatus(segment: Segment): Promise<RmsStatus> {
    return this.request<RmsStatus>(
      'GET',
      `/api/v1/rms/status?segment=${encodeURIComponent(segment)}`
    );
  }

  activateCooldown(segment: Segment, durationMins = 15): Promise<RmsStatus> {
    return this.request<RmsStatus>('POST', '/api/v1/rms/cooldown', {
      segment,
      duration_mins: durationMins,
    });
  }
}
