import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PaperAccount } from '../shared/paper.ts';
import { createPaperApi, PaperService } from './paper.ts';
import type { PriceListener, PriceSource } from './prices.ts';

const tempDir = () => mkdtempSync(join(tmpdir(), 'tickr-paper-'));
const S = 'BINANCE:BTCUSDT';

class FakeSource implements PriceSource {
  symbols: string[] = [];
  readonly emit: PriceListener;
  constructor(emit: PriceListener) {
    this.emit = emit;
  }
  setSymbols(ids: string[]) {
    this.symbols = ids;
  }
  close() {}
}

function service(dir = tempDir()) {
  let source!: FakeSource;
  const paper = new PaperService(dir, { crypto: (emit) => (source = new FakeSource(emit)) });
  return { paper, source: () => source, dir };
}

describe('PaperService', () => {
  it('watches symbols with open orders and fills them on live prices', () => {
    const { paper, source } = service();
    const updates: PaperAccount[] = [];
    paper.subscribe((_, a) => updates.push(structuredClone(a)));
    paper.place({ symbol: S, side: 'buy', type: 'limit', qty: 1, price: 95 }, 100);
    expect(source().symbols).toEqual([S]);
    source().emit(S, 96);
    expect(paper.snapshot().positions).toEqual([]);
    source().emit(S, 94);
    expect(paper.snapshot().positions).toEqual([{ symbol: S, qty: 1, avgPrice: 94 }]);
    expect(source().symbols).toEqual([]);
    expect(updates.length).toBe(2);
  });

  it('fills at the live price after a symbol went unwatched, not the last one it saw', () => {
    const { paper, source } = service();
    paper.place({ symbol: S, side: 'buy', type: 'limit', qty: 1, price: 100 }, 100);
    source().emit(S, 100);
    expect(paper.snapshot().positions).toEqual([{ symbol: S, qty: 1, avgPrice: 100 }]);
    expect(source().symbols).toEqual([]);

    paper.close(S, 150);
    expect(paper.snapshot().positions).toHaveLength(1);
    source().emit(S, 150);

    expect(paper.snapshot().positions).toEqual([]);
    expect(paper.snapshot().fills.map((f) => f.price).sort()).toEqual([100, 150]);
  });

  it('refuses a pair not priced in dollars, which the account couldn\u2019t count', () => {
    const { paper } = service();
    expect(() => paper.place({ symbol: 'BINANCE:BTCTRY', side: 'buy', type: 'market', qty: 1 }, 100)).toThrow(/priced in TRY/);
    expect(paper.snapshot().cash).toBe(100_000);
  });

  it('shows where a trailing stop has moved to at most once a second, and at once when it fills', () => {
    vi.useFakeTimers();
    try {
      const { paper, source } = service();
      const levels: (number | undefined)[] = [];
      paper.subscribe((_, a) => levels.push(a.orders[0]?.price));
      paper.place({ symbol: S, side: 'sell', type: 'trailing', qty: 1, trail: 5 }, 100);
      for (const p of [101, 104, 108, 110]) {
        source().emit(S, p);
      }
      expect(levels).toEqual([95]);
      vi.advanceTimersByTime(1000);
      expect(levels).toEqual([95, 105]);
      source().emit(S, 104);
      expect(levels).toEqual([95, 105, undefined]);
      expect(paper.snapshot().positions).toEqual([{ symbol: S, qty: -1, avgPrice: 104 }]);
      paper.shutdown();
    } finally {
      vi.useRealTimers();
    }
  });

  it('fills a market order at once when it already has a price, and keeps the account on disk', async () => {
    const { paper, source, dir } = service();
    paper.place({ symbol: S, side: 'buy', type: 'limit', qty: 1, price: 1 }, 100);
    source().emit(S, 100);
    paper.place({ symbol: S, side: 'buy', type: 'market', qty: 2 });
    expect(paper.snapshot().positions[0]).toMatchObject({ qty: 2, avgPrice: 100 });
    await paper.flush();
    expect(new PaperService(dir, {}).snapshot().positions[0]).toMatchObject({ qty: 2 });
  });
});

describe('paper API', () => {
  let server: Server | null = null;
  afterEach(() => server?.close());

  it('places, cancels and resets, and explains rejected orders', async () => {
    const { paper } = service();
    const api = createPaperApi(paper);
    server = createServer((req, res) => void api(req, res));
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/api/paper`;
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', body: JSON.stringify(body) });

    const placed = await post('/orders', { order: { symbol: S, side: 'buy', type: 'limit', qty: 1, price: 90 }, quote: 100 });
    expect(placed.status).toBe(201);
    const { id } = (await placed.json()) as { id: string };
    expect((await fetch(`${base}/orders/${id}`, { method: 'DELETE' })).status).toBe(200);

    const rejected = await post('/orders', { order: { symbol: S, side: 'buy', type: 'market', qty: 1e9 }, quote: 100 });
    expect(rejected.status).toBe(400);
    expect(((await rejected.json()) as { error: string }).error).toContain('buying power');

    const reset = await post('/reset', { cash: 5000 });
    expect(((await reset.json()) as PaperAccount).cash).toBe(5000);
    expect((await post('/reset', { cash: -1 })).status).toBe(400);
    expect((await post('/close', { symbol: S })).status).toBe(400);
    expect((await post('/reverse', { symbol: S })).status).toBe(400);

    await post('/orders', { order: { symbol: S, side: 'buy', type: 'market', qty: 4 }, quote: 100 });
    paper.snapshot().orders.length = 0;
    paper.snapshot().positions = [{ symbol: S, qty: 4, avgPrice: 100 }];
    const kept = (await (await post('/exits', { symbol: S, quote: 100, takeProfit: 120 })).json()) as PaperAccount;
    expect(kept.orders).toMatchObject([{ type: 'limit', qty: 4, price: 120, reduceOnly: true }]);
    expect(((await (await post('/close', { symbol: S, part: 0.5, quote: 100 })).json()) as { qty: number }).qty).toBe(2);
    expect(((await (await post('/reverse', { symbol: S, quote: 100 })).json()) as { qty: number }).qty).toBe(8);
    expect((await post('/nothing', { symbol: S })).status).toBe(404);
  });
});
