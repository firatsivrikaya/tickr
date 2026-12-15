import { describe, expect, it } from 'vitest';
import { startOrderBook, type DepthEvent } from './binanceBook';
import type { ConnectionState, OrderBook } from './types';

function exchange(snapshots: { lastUpdateId: number; bids: [string, string][]; asks: [string, string][] }[]) {
  let listener: ((e: DepthEvent) => void) | null = null;
  let tick: (() => void) | null = null;
  let state: ((s: ConnectionState) => void) | undefined;
  const fetched: string[] = [];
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
    stream: (_: string, onMessage: (e: DepthEvent) => void, onState?: (s: ConnectionState) => void) => {
      listener = onMessage;
      state = onState;
      return () => {
        listener = null;
      };
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: (fn: () => void) => {
      tick = fn;
      return 0;
    },
    clearInterval: () => {},
  };
  return {
    deps,
    fetched,
    send: (e: DepthEvent) => listener?.(e),
    answer: async () => {
      release?.();
      for (let i = 0; i < 5; i++) {
        await Promise.resolve();
      }
    },
    sample: () => tick?.(),
    connection: (s: ConnectionState) => state?.(s),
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

  it('drops the book when the connection is lost and loads it again once it is back', async () => {
    const ex = exchange([
      { lastUpdateId: 10, bids: [['100', '1']], asks: [] },
      { lastUpdateId: 90, bids: [['100', '7']], asks: [] },
    ]);
    const sizes: (number | undefined)[] = [];
    let lost = 0;
    const stop = startOrderBook(ex.deps, 'BTCUSDT', (b) => sizes.push(b.bids.get(100)), { onLost: () => lost++ });
    ex.connection('connecting');
    ex.connection('open');
    await ex.answer();
    ex.send(ev(11, 12, [['100', '2']]));
    expect(sizes).toEqual([1, 2]);
    ex.connection('closed');
    expect(lost).toBe(1);
    ex.sample();
    ex.connection('connecting');
    expect(ex.fetched).toHaveLength(1);
    ex.connection('open');
    expect(ex.fetched).toHaveLength(2);
    ex.send(ev(91, 92, [['100', '8']]));
    expect(sizes).toEqual([1, 2]);
    await ex.answer();
    expect(sizes.at(-1)).toBe(8);
    stop();
  });

  it('says how far the snapshot reaches, and takes a new one before the price gets there', async () => {
    const side = (best: number, step: number) => Array.from({ length: 1000 }, (_, i): [string, string] => [String(best + i * step), '1']);
    const ex = exchange([{ lastUpdateId: 10, bids: side(2000, -1), asks: side(2001, 1) }]);
    let book: OrderBook | null = null;
    const stop = startOrderBook(ex.deps, 'BTCUSDT', (b) => (book = b));
    await ex.answer();
    ex.sample();
    expect([book!.low, book!.high]).toEqual([1001, 3000]);
    expect(ex.fetched).toHaveLength(1);
    ex.send(ev(11, 12, [], side(2001, 1).slice(0, 760).map(([p]) => [p, '0'])));
    ex.sample();
    expect(ex.fetched).toHaveLength(2);
    stop();
  });
});
