import { describe, expect, it } from 'vitest';
import { SpreadFeed } from './spread';
import { evaluate, formatFormula, parseFormula, spreadId, spreadOf } from './spreadFormula';
import { parseSymbol, type SymbolInfo } from './symbols';
import type { Candle, DataFeed, Ticker } from './types';

const HOUR = 3_600_000;
const bar = (time: number, o: number, h: number, l: number, c: number): Candle => ({ time, open: o, high: h, low: l, close: c, volume: 5 });

describe('formulas', () => {
  it('parses with precedence, parentheses, numbers and repeated legs', () => {
    const s = parseFormula('gold*2 - silver/(btcusdt+1000SHIBUSDT) + gold')!;
    expect(s.legs).toEqual(['GOLD', 'SILVER', 'BTCUSDT', '1000SHIBUSDT']);
    expect(evaluate(s.root, [10, 6, 1, 2])).toBe(10 * 2 - 6 / 3 + 10);
    expect(formatFormula(s)).toBe('GOLD*2-SILVER/(BTCUSDT+1000SHIBUSDT)+GOLD');
    expect(formatFormula(parseFormula('A-(B-C)')!)).toBe('A-(B-C)');
    expect(formatFormula(parseFormula('(A-B)-C')!)).toBe('A-B-C');
    expect(evaluate(parseFormula('-A*2.5')!.root, [2])).toBe(-5);
  });

  it('refuses what isn’t a formula', () => {
    for (const bad of ['BTCUSDT', '2*3', 'A/', '(A+B', 'A+B)', 'A++B', 'A/B/C/D/E/F/G/H', '']) {
      expect(parseFormula(bad)).toBeNull();
    }
  });

  it('round-trips through a symbol id that shows without exchanges', () => {
    const id = spreadId(parseFormula('BINANCE:BTCUSDT/BINANCE:ETHUSDT')!);
    expect(id).toBe('SPREAD:BINANCE:BTCUSDT/BINANCE:ETHUSDT');
    expect(parseSymbol(id)).toEqual({ exchange: 'SPREAD', ticker: 'BTCUSDT/ETHUSDT', market: 'spread' });
    expect(spreadOf(id)!.legs).toEqual(['BINANCE:BTCUSDT', 'BINANCE:ETHUSDT']);
    expect(spreadOf('BINANCE:BTCUSDT')).toBeNull();
  });
});

describe('formula bars', () => {
  const history = (a: Candle[], b: Candle[]) =>
    new SpreadFeed(() => ({
      fetchCandles: async (s: string) => (s === 'NASDAQ:A' ? a : b),
      subscribeCandles: () => () => {},
    }));
  const ratio = 'SPREAD:NASDAQ:A/BINANCE:BUSDT';

  it('combines bars of the same period, skipping ones a leg lacks', async () => {
    const a = [bar(0, 10, 12, 9, 11), bar(HOUR, 11, 11, 11, 11), bar(2 * HOUR, 11, 13, 10, 12)];
    const b = [bar(0, 5, 6, 4, 5), bar(2 * HOUR, 6, 6, 4, 4)];
    expect(await history(a, b).fetchCandles(ratio, '1h')).toEqual([
      { time: 0, open: 2, high: 9 / 4, low: 2, close: 11 / 5, volume: 0 },
      { time: 2 * HOUR, open: 11 / 6, high: 3, low: 11 / 6, close: 3, volume: 0 },
    ]);
  });

  it('matches days stamped in different time zones', async () => {
    const day = Date.UTC(2026, 9, 19);
    const stock = [bar(day + 4 * HOUR, 100, 100, 100, 100)];
    const crypto = [bar(day, 50, 50, 50, 50)];
    expect((await history(stock, crypto).fetchCandles(ratio, '1d')).map((c) => c.close)).toEqual([2]);
  });

  it('drops bars the formula has no value for', async () => {
    expect(await history([bar(0, 1, 1, 1, 1)], [bar(0, 0, 0, 0, 0)]).fetchCandles(ratio, '1h')).toEqual([]);
  });
});

describe('the formula feed', () => {
  const series: Record<string, Candle[]> = {
    'BINANCE:BTCUSDT': [bar(0, 100, 100, 100, 100), bar(HOUR, 110, 110, 110, 110)],
    'BINANCE:ETHUSDT': [bar(0, 10, 10, 10, 10), bar(HOUR, 11, 11, 11, 11)],
  };
  const live = new Map<string, (c: Candle) => void>();
  let tick: (t: Ticker) => void = () => {};
  const legs: DataFeed = {
    fetchCandles: async (s, _i, o) => series[s].slice(-(o?.limit ?? 1000)),
    subscribeCandles: (s, _i, onCandle) => {
      live.set(s, onCandle);
      return () => live.delete(s);
    },
    subscribeTickers: (_symbols, onTick) => {
      tick = onTick;
      return () => {};
    },
    searchSymbols: async (q) => [{ id: `BINANCE:${q}`, ticker: q, exchange: 'BINANCE', market: 'crypto' } satisfies SymbolInfo],
  };
  const feed = new SpreadFeed(() => legs);
  const id = 'SPREAD:BINANCE:BTCUSDT/BINANCE:ETHUSDT';

  it('streams a new bar when one leg trades in it, at the other leg’s last price', async () => {
    const out: Candle[] = [];
    const stop = feed.subscribeCandles(id, '1h', (c) => out.push(c));
    await new Promise((r) => setTimeout(r, 0));
    live.get('BINANCE:BTCUSDT')!(bar(2 * HOUR, 110, 121, 110, 121));
    expect(out.at(-1)).toMatchObject({ time: 2 * HOUR, close: 11, high: 11 });
    stop();
    expect(live.size).toBe(0);
  });

  it('prices watchlist rows from the legs’ tickers', () => {
    const out: Ticker[] = [];
    feed.subscribeTickers([id], (t) => out.push(t));
    tick({ symbol: 'BINANCE:BTCUSDT', price: 120, change: 20, changePct: 20 });
    expect(out).toEqual([]);
    tick({ symbol: 'BINANCE:ETHUSDT', price: 10, change: 0, changePct: 0 });
    expect(out[0]).toMatchObject({ symbol: id, price: 12, change: 2 });
    expect(out[0].changePct).toBeCloseTo(20);
  });

  it('turns a typed formula into a symbol', async () => {
    expect(await feed.searchSymbols('btcusdt / ethusdt')).toEqual([
      { id, ticker: 'BTCUSDT/ETHUSDT', exchange: 'SPREAD', market: 'spread', name: 'Formula of symbols' },
    ]);
    expect(await feed.searchSymbols('btc')).toEqual([]);
  });

  it('offers each reading of a ticker more than one market lists, one kind of market first', async () => {
    const found: Record<string, SymbolInfo[]> = {
      GOLD: [
        { id: 'NYSE:GOLD', ticker: 'GOLD', exchange: 'NYSE', market: 'us', name: 'Barrick Gold' },
        { id: 'INDEX:GOLD', ticker: 'GOLD', exchange: 'INDEX', market: 'index', name: 'Gold · live perp' },
      ],
      SILVER: [{ id: 'INDEX:SILVER', ticker: 'SILVER', exchange: 'INDEX', market: 'index', name: 'Silver · live perp' }],
    };
    const metals = new SpreadFeed(() => ({ ...legs, searchSymbols: async (q: string) => found[q] ?? [] }));
    expect((await metals.searchSymbols('gold/silver')).map((s) => [s.id, s.name])).toEqual([
      ['SPREAD:INDEX:GOLD/INDEX:SILVER', 'Gold (INDEX)/Silver (INDEX)'],
      ['SPREAD:NYSE:GOLD/INDEX:SILVER', 'Barrick Gold (NYSE)/Silver (INDEX)'],
    ]);
  });
});
