import { afterEach, describe, expect, it, vi } from 'vitest';
import { StocksFeed } from './stocks';

afterEach(() => vi.unstubAllGlobals());

const bar = (c: number) => ({ t: 1, o: 1, h: 1, l: 1, c, v: 1 });

describe('background daily bars', () => {
  it('asks for stocks requested together in one call', async () => {
    const fetch = vi.fn(async (_url: string) => new Response(JSON.stringify({ AAPL: [bar(1)], MSFT: [bar(2)] })));
    vi.stubGlobal('fetch', fetch);
    const feed = new StocksFeed('/api/us', { subscribe: () => () => {} } as never);
    const [a, m, n] = await Promise.all(
      ['NASDAQ:AAPL', 'NASDAQ:MSFT', 'NYSE:NONE'].map((s) => feed.fetchCandles(s, '1d', { limit: 200, background: true })),
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0][0])).toContain('/api/us/bars/many?symbols=AAPL%2CMSFT%2CNONE');
    expect([a[0].close, m[0].close, n]).toEqual([1, 2, []]);
  });

  it('reports a busy server to every stock in the batch', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    const feed = new StocksFeed('/api/us', { subscribe: () => () => {} } as never);
    const results = await Promise.allSettled(['NASDAQ:AAPL', 'NASDAQ:MSFT'].map((s) => feed.fetchCandles(s, '1d', { background: true })));
    expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected']);
  });
});

describe('batched daily bars', () => {
  it('asks in one call without the background budget', async () => {
    const fetch = vi.fn(async (_url: string) => new Response(JSON.stringify({ AAPL: [bar(1)], MSFT: [bar(2)] })));
    vi.stubGlobal('fetch', fetch);
    const feed = new StocksFeed('/api/us', { subscribe: () => () => {} } as never);
    const [a, m] = await Promise.all(
      ['NASDAQ:AAPL', 'NASDAQ:MSFT'].map((s) => feed.fetchCandles(s, '1d', { limit: 200, batch: true })),
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0][0])).not.toContain('background');
    expect([a[0].close, m[0].close]).toEqual([1, 2]);
  });
});

describe('batched recent intraday bars', () => {
  it('asks for a short stretch of 5-minute and hourly bars for many stocks in one call', async () => {
    const fetch = vi.fn(async (_url: string) => new Response(JSON.stringify({ AAPL: [bar(1)], MSFT: [bar(2)] })));
    vi.stubGlobal('fetch', fetch);
    const feed = new StocksFeed('/api/us', { subscribe: () => () => {} } as never);
    for (const interval of ['5m', '1h'] as const) {
      fetch.mockClear();
      const [a, m] = await Promise.all(['NASDAQ:AAPL', 'NASDAQ:MSFT'].map((s) => feed.fetchCandles(s, interval, { limit: 300, batch: true })));
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(String(fetch.mock.calls[0][0])).toContain(`/api/us/bars/many?symbols=AAPL%2CMSFT&interval=${interval}`);
      expect([a[0].close, m[0].close]).toEqual([1, 2]);
    }
  });
});

describe('trading calendar', () => {
  const day = { d: '2024-07-03', pre: '04:00', o: '09:30', c: '13:00', post: '17:00' };

  it('asks for a past year once, then reads it from storage', async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
    });
    const fetch = vi.fn(async () => new Response(JSON.stringify([day])));
    vi.stubGlobal('fetch', fetch);
    const span = [Date.UTC(2024, 6, 1), Date.UTC(2024, 6, 31)] as const;
    const first = await new StocksFeed('/api/us', { subscribe: () => () => {} } as never).sessions('NASDAQ:AAPL', ...span);
    const again = await new StocksFeed('/api/us', { subscribe: () => () => {} } as never).sessions('NASDAQ:AAPL', ...span);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(again).toEqual(first);
    expect(first).toHaveLength(1);
  });
});
