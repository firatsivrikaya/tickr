import { describe, expect, it } from 'vitest';
import { startOrderBook, type DepthEvent } from './binanceBook';
import type { OrderBook } from './types';

function exchange(snapshots: { lastUpdateId: number; bids: [string, string][]; asks: [string, string][] }[]) {
  let listener: ((e: DepthEvent) => void) | null = null;
  let tick: (() => void) | null = null;
  const fetched: string[] = [];
  const every: number[] = [];
  let release: (() => void) | null = null;
  const deps = {
    rest: 'https://x/api',
    fetch: (url: string) => {
      fetched.push(url);
      const snap = snapshots[Math.min(fetched.length - 1, snapshots.length - 1)];
      return new Promise<Response>((resolve) => {
        release = () => resolve(new Response(JSON.stringify(snap)));
      });
    },
    stream: (_: string, onMessage: (e: DepthEvent) => void) => {
      listener = onMessage;
      return () => {
        listener = null;
      };
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: (fn: () => void, ms: number) => {
      tick = fn;
      every.push(ms);
      return 0;
    },
    clearInterval: () => {},
  };
  return {
    deps,
    fetched,
    every,
    send: (e: DepthEvent) => listener?.(e),
    answer: async () => {
      release?.();
      for (let i = 0; i < 5; i++) {
        await Promise.resolve();
      }
    },
    sample: () => tick?.(),
  };
}

const ev = (U: number, u: number, b: [string, string][] = [], a: [string, string][] = [], pu?: number): DepthEvent => ({ U, u, b, a, pu });

describe('startOrderBook', () => {
  it('applies the events after the snapshot, dropping the ones it already holds', async () => {
    const ex = exchange([{ lastUpdateId: 10, bids: [['100', '1'], ['99', '2']], asks: [['101', '3']] }]);
    let book: OrderBook | null = null;
    const stop = startOrderBook(ex.deps, 'BTCUSDT', (b) => (book = b));
    ex.send(ev(8, 10, [['100', '9']]));
    ex.send(ev(11, 12, [['99', '0'], ['98', '4']], [['102', '1']]));
    await ex.answer();
    ex.sample();
    expect(book).not.toBeNull();
    expect([...book!.bids]).toEqual([
      [100, 1],
      [98, 4],
    ]);
    expect([...book!.asks]).toEqual([
      [101, 3],
      [102, 1],
    ]);
    stop();
  });

  it('starts over from a new snapshot when an event is missed, and hands out nothing while out of sync', async () => {
    const ex = exchange([
      { lastUpdateId: 10, bids: [['100', '1']], asks: [] },
      { lastUpdateId: 20, bids: [['100', '5']], asks: [] },
    ]);
    let book: OrderBook | null = null;
    let books = 0;
    const stop = startOrderBook(ex.deps, 'BTCUSDT', (b) => {
      book = b;
      books++;
    });
    await ex.answer();
    ex.send(ev(11, 12));
    ex.send(ev(15, 16));
    expect(ex.fetched).toHaveLength(2);
    ex.sample();
    expect(books).toBe(0);
    await ex.answer();
    ex.sample();
    expect(books).toBe(1);
    expect(book!.bids.get(100)).toBe(5);
    ex.send(ev(21, 22, [['100', '6']]));
    expect(book!.bids.get(100)).toBe(6);
    stop();
  });

  it("follows a perpetual's chain of events by the id of the one before", async () => {
    const ex = exchange([{ lastUpdateId: 50, bids: [['10', '1']], asks: [] }]);
    let book: OrderBook | null = null;
    const stop = startOrderBook(ex.deps, 'BTCUSDT', (b) => (book = b));
    await ex.answer();
    ex.send(ev(48, 52, [['10', '2']], [], 47));
    ex.send(ev(53, 60, [['10', '3']], [], 52));
    ex.sample();
    expect(book!.bids.get(10)).toBe(3);
    ex.send(ev(70, 75, [['10', '4']], [], 65));
    expect(ex.fetched).toHaveLength(2);
    stop();
  });

  it('hands the book out once a second unless asked for another pace', () => {
    const ex = exchange([{ lastUpdateId: 1, bids: [], asks: [] }]);
    startOrderBook(ex.deps, 'BTCUSDT', () => {})();
    startOrderBook(ex.deps, 'BTCUSDT', () => {}, 250)();
    expect(ex.every).toEqual([1000, 250]);
  });
});
