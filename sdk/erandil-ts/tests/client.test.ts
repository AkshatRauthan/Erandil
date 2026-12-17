import { describe, expect, it } from 'vitest';
import { ErandilClient } from '../src/client';

describe('ErandilClient', () => {
  it('attaches X-Api-Key and X-Idempotency-Key and retries on 429', async () => {
    let calls = 0;
    const seenKeys: string[] = [];

    const mockFetch: typeof fetch = async (_url, init) => {
      calls += 1;
      const headers = init?.headers as Record<string, string>;
      expect(headers['X-Api-Key']).toBe('ek_test');
      seenKeys.push(headers['X-Idempotency-Key']);
      if (calls === 1) {
        return new Response('rate limited', {
          status: 429,
          headers: { 'Retry-After': '0.05' },
        });
      }
      return new Response(
        JSON.stringify({
          id: 'ord-1',
          symbol_id: 1,
          side: 'BUY',
          order_type: 'MARKET',
          qty: '10',
          status: 'OPEN',
        }),
        { status: 201 }
      );
    };

    const client = new ErandilClient({ apiKey: 'ek_test', fetchImpl: mockFetch });
    const res = await client.placeOrder({
      account_id: 'acc-1',
      symbol_id: 1,
      side: 'BUY',
      order_type: 'MARKET',
      product_type: 'MIS',
      qty: '10',
    });

    expect(res.id).toBe('ord-1');
    expect(calls).toBe(2);
    expect(seenKeys[0]).toBeTruthy();
    expect(seenKeys[0]).toBe(seenKeys[1]);
  });
});
