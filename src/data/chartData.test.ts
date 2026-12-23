import { describe, expect, it } from 'vitest';
import type { CachedCandles } from './candleCache';
import { ChartData, chartKey, type ChartRequest } from './chartData';
import { FeedError, type Candle } from './types';

const HOUR = 3_600_000;
const NOW = 1_800_000_000_000;
const req: ChartRequest = { symbol: 'BINANCE:BTCUSDT', interval: '1h', regularHours: false };
const bars = (from: number, n: number, close = 1): Candle[] =>
  Array.from({ length: n }, (_, i) => ({ time: from + i * HOUR, open: close, high: close, low: close, close, volume: 1 }));

function setup(stored: Map<string, CachedCandles> = new Map()) {
  const clock = { now: NOW };
  const calls: { background?: boolean }[] = [];
  const limits: (number | undefined)[] = [];
  const signals: (AbortSignal | undefined)[] = [];
  let answer: () => Promise<Candle[]> = async () => bars(NOW - 10 * HOUR, 10, 2);
  const source = { note: null as string | null };
  const feed = {
    fetchCandles: (_s: string, _i: string, opts?: { background?: boolean; limit?: number; signal?: AbortSignal }) => {
      calls.push({ background: opts?.background });
      limits.push(opts?.limit);
      signals.push(opts?.signal);
      return answer();
    },
    sourceNote: () => source.note,
  };
  const saves = new Map<string, CachedCandles>();
  const storage = { read: async (key: string) => stored.get(key) ?? null, save: async (key: string, chart: CachedCandles) => void saves.set(key, chart) };
  const data = new ChartData(feed, storage, () => clock.now);
  return { data, clock, calls, limits, signals, saves, source, answer: (fn: () => Promise<Candle[]>) => (answer = fn) };
}

describe('ChartData', () => {
  it('keeps dividend-adjusted bars apart from unadjusted ones', async () => {
    const { data, answer } = setup();
    await data.open(req).latest;
    answer(async () => bars(NOW - 10 * HOUR, 10, 1.9));
    expect((await data.open({ ...req, dividends: true }).latest)[0].close).toBe(1.9);
    expect((await data.open(req).latest)[0].close).toBe(2);
  });

  it('loads every bar again once a dividend has lowered the ones it holds', async () => {
    const { data, clock, answer } = setup();
    const adjusted = { ...req, dividends: true };
    await data.open(adjusted).latest;
    clock.now += HOUR;
    answer(async () => bars(NOW - 10 * HOUR, 11, 1.9));
    const again = await data.open(adjusted).latest;
    expect(new Set(again.map((c) => c.close))).toEqual(new Set([1.9]));
  });

  it('opens a chart saved on the last visit at once, then the newest page', async () => {
    const saved = bars(NOW - 20 * HOUR, 10);
    const { data, answer } = setup(new Map([[chartKey(req), { candles: saved, at: NOW - HOUR }]]));
    answer(() => new Promise(() => {}));
    const { early } = data.open(req);
    expect(await early).toBe(saved);
  });

  it('opens a chart saved before a long weekend at once, on short intervals too', async () => {
    const minutes = { ...req, interval: '1m' as const };
    const saved = bars(NOW - 100 * HOUR, 10);
    const { data } = setup(new Map([[chartKey(minutes), { candles: saved, at: NOW - 90 * HOUR }]]));
    expect(await data.open(minutes).early).toBe(saved);
  });

  it('tells a prefetch the source had no room for from one that is done', async () => {
    const { data, answer } = setup();
    answer(async () => {
      throw new FeedError('busy', 'busy');
    });
    expect(await data.prefetch(req)).toBe(false);
    answer(async () => bars(NOW - 10 * HOUR, 10));
    expect(await data.prefetch(req)).toBe(true);
  });

  it('skips a saved chart older than ten days', async () => {
    const { data } = setup(new Map([[chartKey(req), { candles: bars(0, 10), at: NOW - 241 * HOUR }]]));
    const { early, latest } = data.open(req);
    expect(await early).toBeNull();
    expect((await latest)[0].close).toBe(2);
  });

  it('never holds bars only storage vouched for, so a fixed source wins on the next switch', async () => {
    const { data, calls, answer } = setup(new Map([[chartKey(req), { candles: bars(0, 10), at: NOW - HOUR }]]));
    answer(() => Promise.reject(new FeedError('network', 'offline')));
    const first = data.open(req);
    expect(await first.early).not.toBeNull();
    await expect(first.latest).rejects.toThrow();
    data.keep(req, bars(0, 10));
    answer(async () => bars(NOW - 10 * HOUR, 10, 2));
    const second = data.open(req);
    expect((await second.latest)[0].close).toBe(2);
    expect(calls).toHaveLength(2);
  });

  it('switches back to a chart at once and uses a prefetch moments old as it is', async () => {
    const { data, calls, clock } = setup();
    await data.prefetch(req);
    expect(calls).toEqual([{ background: true }]);
    clock.now += 5_000;
    const { early, latest } = data.open(req);
    expect(await latest).toBe(await early);
    expect(calls).toHaveLength(1);
    clock.now += 60_000;
    data.keep(req, bars(NOW - 10 * HOUR, 11, 3));
    clock.now += 60_000;
    const back = data.open(req);
    expect((await back.early)?.length).toBe(11);
    await back.latest;
    expect(calls).toHaveLength(2);
  });

  it('going back to a chart it holds asks only for the bars since, and shows them joined to the rest', async () => {
    const { data, clock, limits, answer } = setup();
    answer(async () => bars(NOW - 999 * HOUR, 1000, 2));
    await data.open(req).latest;
    clock.now += 3 * HOUR;
    answer(async () => bars(NOW - HOUR, 5, 3));
    const back = data.open(req);
    expect((await back.early)?.length).toBe(1000);
    const joined = await back.latest;
    expect(limits).toEqual([1000, 5]);
    expect(joined).toHaveLength(1003);
    expect(joined.slice(-6).map((c) => c.close)).toEqual([2, 3, 3, 3, 3, 3]);
  });

  it('fetches a full page when the bars since do not reach back to the ones it holds', async () => {
    const { data, clock, limits, answer } = setup();
    answer(async () => bars(NOW - 999 * HOUR, 1000, 2));
    await data.open(req).latest;
    clock.now += 3 * HOUR;
    answer(async () => bars(NOW + 2 * HOUR, 2, 3));
    await data.open(req).latest;
    expect(limits).toEqual([1000, 5, 1000]);
  });

  it('gives up the bars a chart asked for once it moves on, unless a prefetch still wants them', async () => {
    const { data, signals, answer } = setup();
    answer(() => new Promise(() => {}));
    const left = new AbortController();
    data.open(req, left.signal);
    left.abort();
    expect(signals[0]?.aborted).toBe(true);

    void data.prefetch({ ...req, symbol: 'BINANCE:ETHUSDT' });
    const joined = new AbortController();
    data.open({ ...req, symbol: 'BINANCE:ETHUSDT' }, joined.signal);
    joined.abort();
    expect(signals[1]?.aborted).toBe(false);
  });

  it('asks again when the source declined a prefetch the chart joined', async () => {
    const { data, calls, answer } = setup();
    let declined = false;
    answer(async () => {
      if (!declined) {
        declined = true;
        throw new FeedError('busy', 'busy');
      }
      return bars(NOW - 10 * HOUR, 10, 2);
    });
    expect((await data.open(req).latest)[0].close).toBe(2);
    expect(calls).toHaveLength(2);
  });

  it('saves a page of a confirmed chart as current, and leaves an unconfirmed one as it was stored', async () => {
    const other: ChartRequest = { ...req, symbol: 'BINANCE:ETHUSDT' };
    const { data, saves } = setup();
    await data.open(req).latest;
    data.save(req, bars(NOW - 1500 * HOUR, 1500));
    data.save(other, bars(0, 7));
    expect(saves).toEqual(new Map([[chartKey(req), { candles: bars(NOW - 1000 * HOUR, 1000), at: NOW }]]));
  });

  it('saves a chart loaded in the background, so it opens at once on the next visit', async () => {
    const { data, saves } = setup();
    await data.prefetch(req);
    const next = setup(saves);
    next.answer(() => new Promise(() => {}));
    expect(await next.data.open(req).early).toEqual(bars(NOW - 10 * HOUR, 10, 2));
  });

  it("neither holds nor saves a backup's bars, and forgets a symbol's bars when its source changes", async () => {
    const { data, calls, saves, source } = setup();
    await data.open(req).latest;
    source.note = 'via OKX';
    data.forget(req.symbol);
    const { early, latest } = data.open(req);
    await latest;
    expect(await early).toBeNull();
    data.keep(req, bars(NOW, 3));
    saves.clear();
    data.save(req, bars(NOW, 3));
    expect(saves.size).toBe(0);
    await data.open(req).latest;
    expect(calls).toHaveLength(3);
  });
});
