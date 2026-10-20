import { describe, expect, it, vi } from 'vitest';
import {
  SCREENER_QUOTES,
  fillUsdVolumes,
  fromRest,
  startBinanceScreener,
  type BinanceScreenerDeps,
  type MiniTicker,
  type RestTicker,
} from './binanceScreener';
import { rangePosition, splitPair, type ScreenerRow } from './screener';
import type { ConnectionState } from './types';

const rest = (symbol: string, last: number, open: number, high: number, low: number, quoteVolume: number): RestTicker => ({
  symbol,
  lastPrice: String(last),
  openPrice: String(open),
  highPrice: String(high),
  lowPrice: String(low),
  quoteVolume: String(quoteVolume),
});
const mini = (s: string, c: number, o: number, h: number, l: number, q: number): MiniTicker => ({
  s,
  c: String(c),
  o: String(o),
  h: String(h),
  l: String(l),
  q: String(q),
});

describe('screener helpers', () => {
  it('places the last price within the 24h range', () => {
    expect(rangePosition(15, 10, 20)).toBe(0.5);
    expect(rangePosition(10, 10, 20)).toBe(0);
    expect(rangePosition(25, 10, 20)).toBe(1);
    expect(rangePosition(5, 5, 5)).toBeNaN();
  });

  it('splits pairs on the longest known quote', () => {
    expect(splitPair('BTCUSDT', SCREENER_QUOTES)).toEqual({ base: 'BTC', quote: 'USDT' });
    expect(splitPair('ETHFDUSD', SCREENER_QUOTES)).toEqual({ base: 'ETH', quote: 'FDUSD' });
    expect(splitPair('ETHBTC', SCREENER_QUOTES)).toEqual({ base: 'ETH', quote: 'BTC' });
    expect(splitPair('USDTTRY', SCREENER_QUOTES)).toEqual({ base: 'USDT', quote: 'TRY' });
    expect(splitPair('USDT', SCREENER_QUOTES)).toEqual({ base: 'USDT', quote: '' });
  });

  it('builds rows from the REST ticker and skips halted pairs', () => {
    // Up 10 from 100: +10%, at 110 in a 90–130 range sits halfway.
    expect(fromRest(rest('SOLUSDT', 110, 100, 130, 90, 5e6))).toMatchObject({
      id: 'BINANCE:SOLUSDT',
      base: 'SOL',
      quote: 'USDT',
      change: 10,
      changePct: 10,
      range: 0.5,
    });
    expect(fromRest(rest('OLDUSDT', 0, 0, 0, 0, 0))).toBeNull();
  });

  it('converts quote volume to dollars through the market itself', () => {
    const rows = new Map<string, ScreenerRow>();
    for (const t of [
      rest('BTCUSDT', 50_000, 50_000, 50_000, 50_000, 1e9),
      rest('ETHBTC', 0.05, 0.05, 0.05, 0.05, 20),
      rest('USDTTRY', 40, 40, 40, 40, 4e8),
      rest('BTCTRY', 2e6, 2e6, 2e6, 2e6, 8e7),
      rest('XYZABC', 1, 1, 1, 1, 100),
    ]) {
      const row = fromRest(t)!;
      rows.set(row.id, row);
    }
    fillUsdVolumes(rows);
    // 20 BTC at $50,000; 80M TRY at 40 TRY per dollar.
    expect(rows.get('BINANCE:ETHBTC')!.volumeUsd).toBe(1_000_000);
    expect(rows.get('BINANCE:BTCTRY')!.volumeUsd).toBe(2_000_000);
    expect(rows.get('BINANCE:BTCUSDT')!.volumeUsd).toBe(1e9);
    expect(rows.get('BINANCE:XYZABC')!.volumeUsd).toBeNaN();
  });
});

function harness(responses: (() => Promise<Response>)[], venue: Partial<BinanceScreenerDeps> = {}) {
  let push: (batch: MiniTicker[]) => void = () => {};
  let streamState: (s: ConnectionState) => void = () => {};
  const timers: (() => void)[] = [];
  const calls: [ScreenerRow[], Set<string> | null][] = [];
  const states: ConnectionState[] = [];
  const fetch = vi.fn(() => responses.shift()!());
  const stop = startBinanceScreener(
    {
      fetch,
      stream: (_name, onMessage, onState) => {
        push = onMessage;
        streamState = onState ?? (() => {});
        return () => {};
      },
      rest: 'https://rest',
      setTimeout: (fn) => timers.push(fn),
      clearTimeout: () => {},
      ...venue,
    },
    (rows, changed) => calls.push([rows, changed]),
    (s) => states.push(s),
  );
  return { push: (b: MiniTicker[]) => push(b), streamState: (s: ConnectionState) => streamState(s), timers, calls, states, fetch, stop };
}

const ok = (body: unknown) => () => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));

describe('startBinanceScreener', () => {
  it('emits the snapshot, then only the pairs that changed', async () => {
    const h = harness([ok([rest('BTCUSDT', 100, 100, 110, 90, 1e6), rest('ETHUSDT', 10, 10, 11, 9, 1e5)])]);
    await vi.waitFor(() => expect(h.calls).toHaveLength(1));
    expect(h.calls[0][1]).toBeNull();
    expect(h.calls[0][0].map((r) => r.ticker)).toEqual(['BTCUSDT', 'ETHUSDT']);
    h.push([mini('ETHUSDT', 11, 10, 11, 9, 2e5)]);
    expect([...h.calls[1][1]!]).toEqual(['BINANCE:ETHUSDT']);
    expect(h.calls[1][0].find((r) => r.ticker === 'ETHUSDT')).toMatchObject({ price: 11, changePct: 10, range: 1, volumeUsd: 2e5 });
  });

  it('applies stream messages that beat the snapshot on top of it', async () => {
    let resolve: (r: Response) => void = () => {};
    const h = harness([() => new Promise((r) => (resolve = r))]);
    h.push([mini('BTCUSDT', 105, 100, 110, 90, 2e6)]);
    expect(h.calls).toHaveLength(0);
    resolve(new Response(JSON.stringify([rest('BTCUSDT', 100, 100, 110, 90, 1e6)])));
    await vi.waitFor(() => expect(h.calls).toHaveLength(1));
    expect(h.calls[0][0][0].price).toBe(105);
  });

  it('reports a failed snapshot and retries it', async () => {
    const h = harness([() => Promise.reject(new TypeError('offline')), ok([rest('BTCUSDT', 1, 1, 1, 1, 1)])]);
    await vi.waitFor(() => expect(h.timers).toHaveLength(1));
    expect(h.states).toEqual(['connecting', 'closed']);
    h.timers[0]();
    await vi.waitFor(() => expect(h.calls).toHaveLength(1));
    expect(h.fetch).toHaveBeenCalledTimes(2);
  });

  it('lists only the perpetuals still trading, under their own symbols, marking ones on stocks', async () => {
    const contracts = new Map([
      ['BTCUSDT', { tradfi: false }],
      ['TSLAUSDT', { tradfi: true }],
    ]);
    const snapshot = [rest('BTCUSDT', 100, 100, 110, 90, 1e6), rest('TSLAUSDT', 400, 400, 410, 390, 1e6), rest('GONEUSDT', 1, 1, 1, 1, 1)];
    const h = harness([ok(snapshot)], {
      ticker: (pair) => `${pair}.P`,
      contracts: async () => contracts,
    });
    await vi.waitFor(() => expect(h.calls).toHaveLength(1));
    expect(h.calls[0][0].map((r) => [r.id, r.base, r.quote, r.tradfi ?? false])).toEqual([
      ['BINANCE:BTCUSDT.P', 'BTC', 'USDT', false],
      ['BINANCE:TSLAUSDT.P', 'TSLA', 'USDT', true],
    ]);
    h.push([mini('GONEUSDT', 2, 1, 2, 1, 5), mini('BTCUSDT', 101, 100, 110, 90, 2e6)]);
    expect([...h.calls[1][1]!]).toEqual(['BINANCE:BTCUSDT.P']);
  });

  it('passes stream state through once the snapshot is in', async () => {
    const h = harness([ok([rest('BTCUSDT', 1, 1, 1, 1, 1)])]);
    h.streamState('open');
    await vi.waitFor(() => expect(h.calls).toHaveLength(1));
    h.streamState('closed');
    expect(h.states).toEqual(['connecting', 'open', 'closed']);
  });
});
