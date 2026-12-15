import { describe, expect, it, vi } from 'vitest';
import { addTrade, TickFeed, type CountedTrade, type TickBar } from './binanceTicks';
import type { Candle } from './types';

const SYMBOL = 'BINANCE:AAAUSDT';

// Aggregate `a` stands for trades 3a to 3a + 2, so cuts every 10 trades fall inside aggregates.
const trade = (a: number): CountedTrade => ({ a, p: String(100 + (a % 7)), q: '3', f: a * 3, l: a * 3 + 2, T: 1_000_000 + Math.floor(a / 5) * 10, m: a % 2 === 0 });

function market(size: number) {
  const trades = Array.from({ length: size }, (_, a) => trade(a));
  const state = { send: (_: CountedTrade) => {}, asked: 0, stopped: false };
  const feed = new TickFeed(() => ({
    pair: 'AAAUSDT',
    rest: '',
    fetch: async (url) => {
      state.asked++;
      const params = new URL(url, 'http://x').searchParams;
      const limit = Number(params.get('limit'));
      const from = params.has('fromId') ? Number(params.get('fromId')) : Math.max(0, trades.length - limit);
      return Response.json(trades.slice(from, from + limit));
    },
    stream: (_, onMessage) => {
      state.send = onMessage;
      return () => (state.stopped = true);
    },
  }));
  const grow = (n: number) => {
    for (let i = 0; i < n; i++) {
      trades.push(trade(trades.length));
    }
    return trades[trades.length - 1];
  };
  return { feed, state, trades, grow };
}

function whole(trades: CountedTrade[], count: number) {
  const bars: TickBar[] = [];
  trades.forEach((t) => addTrade(bars, t, count));
  return bars.map((b) => b.candle);
}

const prices = (bars: Candle[]) => bars.map(({ open, high, low, close, volume }) => [open, high, low, close, Number(volume.toFixed(6))]);

describe('bars of N trades', () => {
  it('count every trade an aggregate stands for, sharing one that crosses into the next bar', () => {
    const bars = whole([0, 1, 2, 3].map(trade), 10);
    expect(prices(bars)).toEqual([
      [100, 103, 100, 103, 10],
      [103, 103, 103, 103, 2],
    ]);
    expect(bars[0].buyVolume).toBeCloseTo(4);
  });

  it('have times of their own when a burst fills several in a millisecond', () => {
    const times = whole([{ ...trade(0), f: 0, l: 49 }], 10).map((b) => b.time);
    expect(times).toEqual([0, 1, 2, 3, 4].map((k) => 1_000_000 + k));
  });

  it('are the same loaded page by page as built from every trade', async () => {
    const { feed, trades } = market(25_000);
    let bars = await feed.fetchCandles(SYMBOL, '10T', { limit: 1000 });
    expect(bars).toHaveLength(1000);
    for (;;) {
      const older = await feed.fetchCandles(SYMBOL, '10T', { limit: 1000, endTime: bars[0].time - 1 });
      if (!older.length) {
        break;
      }
      bars = older.concat(bars);
    }
    expect(prices(bars)).toEqual(prices(whole(trades, 10)));
    expect(bars.every((b, i) => i === 0 || b.time > bars[i - 1].time)).toBe(true);
  });

  it('carry on live from the last one loaded, filling in what was missed', async () => {
    const { feed, state, trades, grow } = market(5000);
    const bars = await feed.fetchCandles(SYMBOL, '100T', { limit: 50 });
    const held = new Map(bars.map((b) => [b.time, b]));
    const onCandle = vi.fn((c: Candle) => held.set(c.time, c));
    feed.subscribeCandles(SYMBOL, '100T', onCandle, undefined, bars.at(-1));
    state.send(grow(1));
    const asked = state.asked;
    state.send(grow(2500));
    state.send(grow(1));
    await vi.waitFor(() => expect([...held.values()].at(-1)!.volume).toBeCloseTo(whole(trades, 100).at(-1)!.volume));
    expect(state.asked).toBe(asked + 3);
    expect(prices([...held.values()])).toEqual(prices(whole(trades, 100).slice(-held.size)));
  });

  it('ask for a fresh load after missing more than is worth filling in', async () => {
    const { feed, state, grow } = market(5000);
    const bars = await feed.fetchCandles(SYMBOL, '100T', { limit: 50 });
    const onGap = vi.fn();
    feed.subscribeCandles(SYMBOL, '100T', () => {}, undefined, bars.at(-1), { onGap });
    state.send(grow(60_000));
    await vi.waitFor(() => expect(onGap).toHaveBeenCalledOnce());
    expect(state.stopped).toBe(true);
  });
});
