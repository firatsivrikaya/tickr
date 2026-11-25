import { describe, expect, it } from 'vitest';
import { CompositeFeed } from './composite';
import { searchIndices } from './indices';
import { parseSymbol, type SymbolInfo } from './symbols';
import type { DataFeed, LiveTrade, OrderBook } from './types';

const feed = (search: (q: string) => SymbolInfo[]) => ({ searchSymbols: async (q: string) => search(q) }) as DataFeed;
const stock = (id: string, name: string): SymbolInfo => ({ id, ...parseSymbol(id), name });

describe('CompositeFeed search', () => {
  const composite = new CompositeFeed({
    crypto: feed(() => []),
    us: feed((q) =>
      q === 'gold'
        ? [stock('NYSE:GOLD', 'Barrick Gold')]
        : [stock('NASDAQ:QQQ', 'Invesco QQQ'), stock('NASDAQ:NDAQ', 'Nasdaq, Inc.'), stock('NASDAQ:US', 'US')],
    ),
    index: feed(searchIndices),
    spread: feed(() => []),
  });

  it('puts an index whose name matches ahead of stocks named after it', async () => {
    const { results } = await composite.searchAll('nasdaq');
    expect(results.map((r) => r.id)).toEqual(['INDEX:NDX', 'NASDAQ:QQQ', 'NASDAQ:NDAQ', 'NASDAQ:US']);
  });

  it('still puts an exact ticker or alias first', async () => {
    expect((await composite.searchAll('us')).results[0].id).toBe('NASDAQ:US');
    expect((await composite.searchAll('us100')).results[0].id).toBe('INDEX:NDX');
  });

  it('puts a market ahead of a stock sharing its ticker', async () => {
    expect((await composite.searchAll('gold')).results.slice(0, 2).map((r) => r.id)).toEqual(['INDEX:GOLD', 'NYSE:GOLD']);
  });
});

describe('CompositeFeed order flow', () => {
  const asked: unknown[][] = [];
  const stop = () => {};
  const composite = new CompositeFeed(
    { crypto: feed(() => []), us: feed(() => []), index: feed(() => []), spread: feed(() => []) },
    {
      crypto: {
        trades: (symbol, onTrade) => {
          asked.push(['trades', symbol, onTrade]);
          return stop;
        },
        orderBook: (symbol, onBook, sampleMs) => {
          asked.push(['book', symbol, onBook, sampleMs]);
          return stop;
        },
      },
      us: {},
    },
  );

  it("asks a crypto pair's source for trades and for the book at the pace wanted", () => {
    const onTrade = (_: LiveTrade) => {};
    const onBook = (_: OrderBook) => {};
    expect(composite.trades('BINANCE:BTCUSDT', onTrade)).toBe(stop);
    expect(composite.orderBook('BINANCE:BTCUSDT', onBook, 250)).toBe(stop);
    expect(composite.orderBook('BINANCE:BTCUSDT', onBook)).toBe(stop);
    expect(asked).toEqual([
      ['trades', 'BINANCE:BTCUSDT', onTrade],
      ['book', 'BINANCE:BTCUSDT', onBook, 250],
      ['book', 'BINANCE:BTCUSDT', onBook, undefined],
    ]);
  });

  it('has neither for a market without them', () => {
    expect(composite.trades('NASDAQ:AAPL', () => {})).toBeNull();
    expect(composite.orderBook('INDEX:NDX', () => {}, 250)).toBeNull();
  });
});
