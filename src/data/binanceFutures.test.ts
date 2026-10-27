import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchFutures } from './binanceFutures';

const HOUR = 3_600_000;
const NOW = 1_800_000_000_000;

function serve(handler: (path: string, q: URLSearchParams) => unknown) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    const u = new URL(url);
    calls.push(`${u.pathname}?${u.searchParams}`);
    const body = handler(u.pathname, u.searchParams);
    return body === 400 ? Response.json({ code: -1121, msg: 'Invalid symbol.' }, { status: 400 }) : Response.json(body);
  });
  return calls;
}

describe('Binance futures data', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['1m', '5m'],
    ['15m', '15m'],
    ['3h', '2h'],
    ['1w', '1d'],
  ])('ask for %s statistics in the coarsest period that fits in a bar: %s', async (interval, period) => {
    const calls = serve(() => []);
    await fetchFutures('BTCUSDT', 'openInterest', interval, NOW - HOUR, NOW, NOW);
    expect(new URLSearchParams(calls[0].split('?')[1]).get('period')).toBe(period);
  });

  it('page funding forwards and add the rate the next settlement will charge', async () => {
    const settled = Array.from({ length: 1500 }, (_, i) => ({ fundingTime: i * 8 * HOUR, fundingRate: '0.0001' }));
    const calls = serve((path, q) => {
      if (path === '/fapi/v1/premiumIndex') {
        return { lastFundingRate: '-0.0002', time: NOW };
      }
      const [start, end] = [Number(q.get('startTime')), Number(q.get('endTime'))];
      return settled.filter((r) => r.fundingTime >= start && r.fundingTime <= end).slice(0, Number(q.get('limit')));
    });
    const points = await fetchFutures('BTCUSDT', 'funding', '1h', 0, NOW, NOW);
    expect(points).toHaveLength(1501);
    expect(points[0]).toEqual({ time: 0, value: 0.01 });
    expect(points[1500]).toEqual({ time: NOW, value: -0.02 });
    expect(calls.filter((c) => c.startsWith('/fapi/v1/fundingRate'))).toHaveLength(2);
    expect(await fetchFutures('BTCUSDT', 'funding', '1h', 0, 8 * HOUR, NOW)).toHaveLength(2);
  });

  it('page statistics backwards from the end, no further back than Binance keeps them', async () => {
    const rows = Array.from({ length: 721 }, (_, i) => ({ timestamp: NOW - (720 - i) * HOUR, sumOpenInterest: String(i) }));
    const calls = serve((_path, q) => {
      const start = Number(q.get('startTime'));
      const end = Number(q.get('endTime'));
      return rows.filter((r) => r.timestamp >= start && r.timestamp <= end).slice(-Number(q.get('limit')));
    });
    const points = await fetchFutures('BTCUSDT', 'openInterest', '1h', 0, NOW, NOW);
    expect(points.map((p) => p.time)).toEqual(rows.slice(1).map((r) => r.timestamp));
    expect(points.at(-1)).toEqual({ time: NOW, value: 720 });
    expect(calls).toHaveLength(2);
    expect(new URLSearchParams(calls[0].split('?')[1]).get('period')).toBe('1h');
    expect(Number(new URLSearchParams(calls[0].split('?')[1]).get('startTime'))).toBe(NOW - 719 * HOUR);
  });

  it('come back empty for a pair without a perpetual', async () => {
    serve((path) => (path === '/fapi/v1/premiumIndex' ? 400 : []));
    expect(await fetchFutures('FDUSDUSDT', 'funding', '1h', 0, NOW, NOW)).toEqual([]);
    expect(await fetchFutures('FDUSDUSDT', 'longShort', '1h', 0, NOW, NOW)).toEqual([]);
  });
});
