import { describe, expect, it } from 'vitest';
import { CandleCache } from './candleCache';
import type { Candle } from './types';

const bars = (from: number, to: number): Candle[] =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ time: from + i, open: 1, high: 1, low: 1, close: 1, volume: 0 }));
const times = (candles: Candle[] | undefined) => candles?.map((c) => c.time);

describe('CandleCache', () => {
  it('returns entries until they are older than asked', () => {
    let now = 0;
    const cache = new CandleCache(1000, () => now);
    cache.put('a', bars(1, 3));
    now = 50;
    expect(times(cache.get('a', 50)?.candles)).toEqual([1, 2, 3]);
    expect(cache.get('a', 49)).toBeNull();
  });

  it('evicts the least recently used charts once it holds too many bars', () => {
    const cache = new CandleCache(10);
    cache.put('a', bars(1, 4));
    cache.put('b', bars(1, 4));
    cache.get('a', Infinity);
    cache.put('c', bars(1, 4));
    expect(cache.get('b', Infinity)).toBeNull();
    expect(cache.get('a', Infinity)).not.toBeNull();
    expect(cache.get('c', Infinity)).not.toBeNull();
  });

  it('keeps a chart bigger than the whole budget rather than dropping what was just stored', () => {
    const cache = new CandleCache(5);
    cache.put('a', bars(1, 8));
    expect(cache.get('a', Infinity)?.candles).toHaveLength(8);
  });

  it('shares one request between callers and keeps older history the new page overlaps', async () => {
    const cache = new CandleCache();
    cache.put('a', bars(1, 10));
    let calls = 0;
    const load = async () => {
      calls++;
      return bars(8, 12);
    };
    const [x, y] = await Promise.all([cache.fetch('a', load), cache.fetch('a', load)]);
    expect(calls).toBe(1);
    expect(x).toBe(y);
    expect(times(cache.get('a', Infinity)?.candles)).toEqual(times(bars(1, 12)));
  });

  it('replaces history the new page does not reach, so no gap is kept', async () => {
    const cache = new CandleCache();
    cache.put('a', bars(1, 5));
    await cache.fetch('a', async () => bars(20, 22));
    expect(times(cache.get('a', Infinity)?.candles)).toEqual([20, 21, 22]);
  });

  it('forgets a failed request so the next one retries', async () => {
    const cache = new CandleCache();
    await expect(cache.fetch('a', () => Promise.reject(new Error('down')))).rejects.toThrow('down');
    expect(cache.has('a', Infinity)).toBe(false);
    expect(times(await cache.fetch('a', async () => bars(1, 2)))).toEqual([1, 2]);
  });
});
