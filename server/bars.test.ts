import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AlpacaClient } from './alpaca.ts';
import type { StockConfig } from './config.ts';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-10-16T22:30:00Z');
const config: StockConfig = {
  keyId: 'k',
  secret: 's',
  feed: 'iex',
  dataUrl: 'https://data.test',
  tradingUrl: 'https://trading.test',
  streamUrl: 'wss://stream.test',
  streamLimit: 30,
};

// Hourly bars 08:00–23:00 UTC on weekdays for 200 days, like an extended-hours stock.
const series = (() => {
  const out: number[] = [];
  for (let t = NOW - 200 * 24 * HOUR; t <= NOW; t += HOUR) {
    const d = new Date(t);
    if (d.getUTCDay() % 6 !== 0 && d.getUTCHours() >= 8) out.push(Math.floor(t / HOUR) * HOUR);
  }
  return out;
})();

let calls: URL[];

// Answers like Alpaca: bars inside [start, end], pages of at most 200 bars chained with a page token.
function fakeAlpaca(url: string) {
  const u = new URL(url);
  calls.push(u);
  const q = u.searchParams;
  const start = Date.parse(q.get('start')!);
  const end = q.has('end') ? Date.parse(q.get('end')!) : NOW;
  const feed = q.get('feed');
  let times = series.filter((t) => t >= start && t <= end && (feed === 'iex' || t <= NOW - 16 * 60_000));
  if (q.get('sort') === 'desc') times = times.reverse();
  const offset = Number(q.get('page_token') ?? 0);
  const size = Math.min(200, Number(q.get('limit')));
  const page = times.slice(offset, offset + size);
  const bars = page.map((t) => ({ t: new Date(t).toISOString(), o: 1, h: 2, l: 0.5, c: feed === 'iex' ? 9 : 1, v: 10 }));
  const next = offset + size < times.length ? String(offset + size) : null;
  return new Response(JSON.stringify({ bars: { AAPL: bars }, next_page_token: next }));
}

beforeEach(() => {
  calls = [];
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => fakeAlpaca(url)));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('stock bars', () => {
  it('loads coarse intraday history as parallel date windows plus the live tail', async () => {
    const bars = await new AlpacaClient(config).bars('AAPL', '1h', undefined, 1000);
    const sip = calls.filter((u) => u.searchParams.get('feed') === 'sip');
    // 1000 hourly bars at ~11.4 trading hours a day need 88 days: six 14-day windows, one page each.
    expect(sip).toHaveLength(6);
    expect(sip.every((u) => !u.searchParams.has('page_token'))).toBe(true);
    expect(calls.filter((u) => u.searchParams.get('feed') === 'iex')).toHaveLength(1);
    const times = bars.map((b) => b.t);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(new Set(times).size).toBe(times.length);
    expect(times.at(-1)).toBe(series.at(-1));
    expect(bars.at(-1)!.c).toBe(9);
    expect(times[0]).toBeLessThanOrEqual(NOW - 80 * 24 * HOUR);
  });

  it('pages daily bars newest-first instead of in date windows', async () => {
    await new AlpacaClient(config).bars('AAPL', '1d', undefined, 1000);
    const sip = calls.filter((u) => u.searchParams.get('feed') === 'sip');
    expect(sip.every((u) => u.searchParams.get('sort') === 'desc' && u.searchParams.get('start') === '2015-01-01T00:00:00Z')).toBe(true);
  });

  it('serves a repeat request from cache', async () => {
    const client = new AlpacaClient(config);
    await client.bars('AAPL', '1h', undefined, 1000);
    const made = calls.length;
    await client.bars('AAPL', '1h', undefined, 1000);
    expect(calls).toHaveLength(made);
  });
});
