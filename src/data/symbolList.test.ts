import { describe, expect, it } from 'vitest';
import { formatSymbolList, parseSymbolList, resolveSymbols, type SymbolLookup } from './symbolList';

const STOCKS: Record<string, string> = { AAPL: 'NASDAQ', SPY: 'ARCA', F: 'NYSE', 'BRK.B': 'NYSE', GOLD: 'NYSE' };
const PAIRS = ['BTCUSDT', 'ETHUSDT', 'ETHUSDT.P', 'ETHBTC'];
const lookup: SymbolLookup = {
  stocks: async (tickers) => new Map(tickers.flatMap((t) => (Object.hasOwn(STOCKS, t) ? [[t, STOCKS[t]] as const] : []))),
  crypto: async (pair) => PAIRS.includes(pair),
};
const offline: SymbolLookup = { stocks: async () => null, crypto: async () => null };

const ids = async (entries: string[], from = lookup) => Object.fromEntries((await resolveSymbols(entries, from)).ids);

describe('parseSymbolList', () => {
  it('reads commas, lines and spaces, and starts a list at each section', () => {
    expect(parseSymbolList('﻿nasdaq:aapl, NYSE:F\r\nSPY MSFT\n###Big coins,BINANCE:BTCUSDT,BINANCE:BTCUSDT,###Empty,')).toEqual([
      { name: null, symbols: ['NASDAQ:AAPL', 'NYSE:F', 'SPY', 'MSFT'] },
      { name: 'Big coins', symbols: ['BINANCE:BTCUSDT'] },
    ]);
  });

  it('reads back what was exported', () => {
    const lists = [
      { name: 'Big tech, US', symbols: ['NASDAQ:AAPL', 'ARCA:SPY'] },
      { name: 'Empty', symbols: [] },
      { name: 'Coins', symbols: ['BINANCE:ETHUSDT.P', 'INDEX:SPX', 'SPREAD:NASDAQ:AAPL/ARCA:SPY'] },
    ];
    expect(parseSymbolList(formatSymbolList(lists))).toEqual([
      { name: 'Big tech US', symbols: lists[0].symbols },
      { name: 'Coins', symbols: lists[2].symbols },
    ]);
    expect(formatSymbolList([lists[0]])).toBe('NASDAQ:AAPL,ARCA:SPY');
  });
});

describe('resolveSymbols', () => {
  it('finds the exchange a stock is listed on, whatever the file says', async () => {
    expect(await ids(['AAPL', 'AMEX:SPY', 'NASDAQ:F', 'NYSE:BRK.B'])).toEqual({
      AAPL: 'NASDAQ:AAPL',
      'AMEX:SPY': 'ARCA:SPY',
      'NASDAQ:F': 'NYSE:F',
      'NYSE:BRK.B': 'NYSE:BRK.B',
    });
  });

  it('takes a bare ticker for a stock first, then an index or a pair', async () => {
    expect(await ids(['GOLD', 'SPX', 'BTCUSD', 'ETHBTC', 'ETHUSDT.P'])).toEqual({
      GOLD: 'NYSE:GOLD',
      SPX: 'INDEX:SPX',
      BTCUSD: 'BINANCE:BTCUSDT',
      ETHBTC: 'BINANCE:ETHBTC',
      'ETHUSDT.P': 'BINANCE:ETHUSDT.P',
    });
  });

  it('keeps tickr’s own ids, spreads included', async () => {
    expect(await ids(['INDEX:SPX', 'SPREAD:NASDAQ:AAPL/ARCA:SPY', 'COINBASE:ETHUSD'])).toEqual({
      'INDEX:SPX': 'INDEX:SPX',
      'SPREAD:NASDAQ:AAPL/ARCA:SPY': 'SPREAD:NASDAQ:AAPL/ARCA:SPY',
      'COINBASE:ETHUSD': 'BINANCE:ETHUSDT',
    });
  });

  it('reports what no market has', async () => {
    const got = await resolveSymbols(['AAPL', 'ZZZZ', 'LSE:VOD', 'BINANCE:NOPEUSDT', 'SPREAD:NASDAQ:AAPL/NASDAQ:ZZZZ'], lookup);
    expect([...got.ids.keys()]).toEqual(['AAPL']);
    expect(got.unknown).toEqual(['ZZZZ', 'LSE:VOD', 'BINANCE:NOPEUSDT', 'SPREAD:NASDAQ:AAPL/NASDAQ:ZZZZ']);
  });

  it('trusts a named exchange while its market can’t be asked, and guesses at nothing', async () => {
    const got = await resolveSymbols(['NASDAQ:AAPL', 'BINANCE:BTCUSDT', 'SPX', 'MSFT', 'LSE:VOD'], offline);
    expect(Object.fromEntries(got.ids)).toEqual({ 'NASDAQ:AAPL': 'NASDAQ:AAPL', 'BINANCE:BTCUSDT': 'BINANCE:BTCUSDT', SPX: 'INDEX:SPX' });
    expect(got.unchecked).toEqual(['MSFT']);
    expect(got.unknown).toEqual(['LSE:VOD']);
  });
});
