import { describe, expect, it, vi } from 'vitest';
import { fetchRange } from './history';
import { FeedError, type Candle, type CandleRequest } from './types';

const MIN = 60_000;
const at = (i: number): Candle => ({ time: i * MIN, open: 1, high: 1, low: 1, close: 1, volume: 1 });
const all = Array.from({ length: 12_000 }, (_, i) => at(i));

function source(page = 1000) {
  const asked: CandleRequest[] = [];
  const feed = {
    fetchCandles: vi.fn(async (_s: string, _i: string, o: CandleRequest = {}) => {
      asked.push(o);
      return all.filter((c) => c.time <= o.endTime!).slice(-Math.min(page, o.limit!));
    }),
  };
  return { feed, asked };
}
const range = { regularHours: true, from: 100 * MIN, to: 5099 * MIN };

describe('a range of history', () => {
  it('is paged back from its end, whole and in order, as background work', async () => {
    const { feed, asked } = source();
    const done: number[] = [];
    const bars = await fetchRange(feed, 'NASDAQ:X', '1m', { ...range, onProgress: (d) => done.push(d) });
    expect(bars).toEqual(all.slice(100, 5100));
    expect(asked).toHaveLength(5);
    expect(asked.every((o) => o.background && o.regularHours)).toBe(true);
    expect(done).toEqual([...done].sort((a, b) => a - b));
    expect(done.at(-1)).toBe(1);
  });

  it('loads side by side where the market never closes, with the same result', async () => {
    const { feed, asked } = source(5000);
    const whole = { ...range, from: 0, to: 11_999 * MIN };
    expect(await fetchRange(feed, 'BINANCE:BTCUSDT', '1m', whole)).toEqual(all);
    expect(asked.map((o) => Math.ceil(o.endTime! / MIN))).toEqual([1440, 2880, 4320, 5760, 7200, 8640, 10_080, 11_999]);
    expect(await fetchRange(feed, 'BINANCE:BTCUSDT', '1m', { ...whole, max: 1500 })).toEqual(all.slice(-1500));
    expect(await fetchRange(feed, 'BINANCE:BTCUSDT', '1m', { ...range, from: 5 * MIN, to: 5 * MIN })).toEqual([at(5)]);
  });

  it('stops where the source’s history does, and at the newest bars of a longer range', async () => {
    expect(await fetchRange(source().feed, 'NASDAQ:X', '1m', { ...range, from: -1e9 })).toHaveLength(5100);
    const newest = await fetchRange(source().feed, 'NASDAQ:X', '1m', { ...range, max: 1500 });
    expect(newest).toEqual(all.slice(3600, 5100));
  });

  it('waits out a spent budget and a dropped connection, but not a symbol that isn’t there', async () => {
    vi.useFakeTimers();
    const { feed } = source(5000);
    const busy = vi.fn();
    feed.fetchCandles.mockRejectedValueOnce(new FeedError('busy', 'later')).mockRejectedValueOnce(new TypeError('offline'));
    const bars = fetchRange(feed, 'NASDAQ:X', '1m', { ...range, onBusy: busy });
    await vi.runAllTimersAsync();
    expect(await bars).toHaveLength(5000);
    expect(busy).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
    feed.fetchCandles.mockRejectedValueOnce(new FeedError('not-found', 'no'));
    await expect(fetchRange(feed, 'NASDAQ:X', '1m', range)).rejects.toThrow('no');
  });

  it('asks for nothing more once cancelled', async () => {
    const { feed, asked } = source();
    const run = new AbortController();
    const bars = fetchRange(feed, 'NASDAQ:X', '1m', { ...range, signal: run.signal, onProgress: () => run.abort() });
    await expect(bars).rejects.toThrow();
    expect(asked).toHaveLength(1);
  });
});
