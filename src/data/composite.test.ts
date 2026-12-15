import { describe, expect, it } from 'vitest';
import { CompositeFeed } from './composite';
import { searchIndices } from './indices';
import { parseSymbol, type SymbolInfo } from './symbols';
import type { DataFeed } from './types';

const feed = (search: (q: string) => SymbolInfo[]) => ({ searchSymbols: async (q: string) => search(q) }) as DataFeed;
const stock = (id: string, name: string): SymbolInfo => ({ id, ...parseSymbol(id), name });

describe('CompositeFeed dividend adjustment', () => {
  it('reads adjusted stocks from their own feed and everything else as it is', async () => {
    const named = (close: number) => ({ fetchCandles: async () => [{ close }] }) as unknown as DataFeed;
    const plain = named(100);
    const composite = new CompositeFeed({ crypto: plain, us: plain, index: plain, spread: plain }, {}, { us: named(97) });
    const close = async (symbol: string, dividends?: boolean) => (await composite.fetchCandles(symbol, '1d', { dividends }))[0].close;
    expect(await close('NASDAQ:AAPL', true)).toBe(97);
    expect(await close('NASDAQ:AAPL')).toBe(100);
    expect(await close('BINANCE:BTCUSDT', true)).toBe(100);
  });
});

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
