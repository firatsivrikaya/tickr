import { describe, expect, it, vi } from 'vitest';
import { startFootprint, type AggTrade } from './binanceFootprint';
import type { Footprint } from './types';

const T0 = Date.UTC(2026, 9, 20, 12, 0);
const MINUTE = 60_000;

// Trade i every 100 ms from T0, alternating buyer and seller, over three prices a cent apart.
const trade = (a: number): AggTrade => ({ a, p: (100 + (a % 3) / 100).toFixed(2), q: '1', T: T0 + a * 100, m: a % 2 === 1 });

function exchange(count: number, make = trade) {
  const trades = Array.from({ length: count }, (_, i) => make(i));
  const requests: string[] = [];
  let listener: ((t: AggTrade) => void) | null = null;
  const fetch = async (url: string) => {
    requests.push(url);
    const params = new URL(url).searchParams;
    const limit = Number(params.get('limit'));
    const fromId = params.get('fromId');
    const page = fromId === null ? trades.slice(-limit) : trades.slice(Number(fromId), Number(fromId) + limit);
    return new Response(JSON.stringify(page));
  };
  return {
    trades,
    requests,
    deps: {
      fetch,
      rest: 'https://x/api',
      stream: (_: string, onMessage: (t: AggTrade) => void) => {
        listener = onMessage;
        return () => {
          listener = null;
        };
      },
      setTimeout: (fn: () => void) => {
        fn();
        return 0;
      },
      clearTimeout: () => {},
    },
    push(t: AggTrade) {
      trades.push(t);
      listener?.(t);
    },
  };
}

const settle = async () => {
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 0));
  }
};

function totals(fp: Footprint) {
  let buy = 0;
  let sell = 0;
  for (const levels of fp.bars.values()) {
    for (const [b, s] of levels.values()) {
      buy += b;
      sell += s;
    }
  }
  return { buy, sell };
}

describe('footprint levels, about a hundred-thousandth of the price apart but never finer than a tick', () => {
  it.each([
    [['81508.80000000', '81508.90000000'], 0.5],
    [['2384.01', '2384.02'], 0.02],
    [['0.1900', '0.1901'], 0.0001],
    [['3', '4'], 1],
  ])('group trades at %j into levels %s apart', async (prices, step) => {
    const ex = exchange(prices.length, (a) => ({ ...trade(a), p: prices[a] }));
    let fp: Footprint | null = null;
    const stop = startFootprint(ex.deps, 'TESTUSDT', '1m', T0, (f) => (fp = f));
    await vi.waitFor(() => expect(fp).not.toBeNull(), { interval: 1 });
    expect(fp!.step).toBeCloseTo(step, 12);
    stop();
  });
});

describe('startFootprint', () => {
  it('pages back to the first bar and counts every trade once, by side, bar and price', async () => {
    const ex = exchange(2500);
    let fp: Footprint | null = null;
    const stop = startFootprint(ex.deps, 'TESTUSDT', '1m', T0, (f) => (fp = f));
    await settle();
    expect(fp).not.toBeNull();
    const f = fp!;
    expect(f.from).toBe(-Infinity);
    expect(totals(f)).toEqual({ buy: 1250, sell: 1250 });
    expect([...f.bars.keys()].sort()).toEqual([T0, T0 + MINUTE, T0 + 2 * MINUTE, T0 + 3 * MINUTE, T0 + 4 * MINUTE]);
    const first = f.bars.get(T0)!;
    expect(first.size).toBe(3);
    expect(first.get(Math.round(100 / f.step))).toEqual([100, 100]);
    stop();
  });

  it('stops paging once the first bar wanted is covered and marks where its trades start', async () => {
    const ex = exchange(15000);
    let fp: Footprint | null = null;
    const stop = startFootprint(ex.deps, 'TESTUSDT', '1m', T0 + 20 * MINUTE, (f) => (fp = f));
    await settle();
    // 15000 trades span 1500 s. The newest page reaches back to trade 14000 (1400 s in), after T0 + 20 min, so eight
    // more pages go out at once and reach trade 6000 (600 s in); the bar holding it is the partial one.
    expect(fp!.from).toBe(T0 + 10 * MINUTE);
    expect(fp!.loading).toBe(false);
    expect(fp!.start).toBe(T0 + 600_000);
    expect(ex.requests).toHaveLength(9);
    expect(totals(fp!).buy + totals(fp!).sell).toBe(9000);
    stop();
  });

  it('fetches the trades a live stream skipped and ignores ones already counted', async () => {
    const ex = exchange(10);
    let fp: Footprint | null = null;
    const stop = startFootprint(ex.deps, 'TESTUSDT', '1m', T0, (f) => (fp = f));
    await settle();
    for (let a = 10; a < 14; a++) {
      ex.trades.push(trade(a));
    }
    ex.push(trade(14));
    ex.push(trade(14));
    ex.push(trade(9));
    await settle();
    const { buy, sell } = totals(fp!);
    expect(buy + sell).toBe(15);
    expect(ex.requests.some((u) => u.includes('fromId=10'))).toBe(true);
    stop();
  });

  it('counts trades streamed before the first page arrives', async () => {
    const ex = exchange(10);
    let fp: Footprint | null = null;
    const stop = startFootprint(ex.deps, 'TESTUSDT', '1m', T0, (f) => (fp = f));
    ex.push(trade(10));
    await settle();
    const { buy, sell } = totals(fp!);
    expect(buy + sell).toBe(11);
    stop();
  });

  it('keeps only the newest bars on a chart left open', async () => {
    const ex = exchange(10);
    let fp: Footprint | null = null;
    const stop = startFootprint({ ...ex.deps, maxBars: 3 }, 'TESTUSDT', '1m', T0, (f) => (fp = f));
    await settle();
    for (let a = 10; a < 6000; a++) {
      ex.push(trade(a));
    }
    await settle();
    const kept = [...fp!.bars.keys()].sort((a, b) => a - b);
    expect(kept.length).toBeLessThanOrEqual(4);
    expect(kept.slice(-3)).toEqual([T0 + 7 * MINUTE, T0 + 8 * MINUTE, T0 + 9 * MINUTE]);
    expect(fp!.from).toBeLessThan(kept[0]);
    expect(fp!.from).toBeGreaterThanOrEqual(T0);
    stop();
  });
});
