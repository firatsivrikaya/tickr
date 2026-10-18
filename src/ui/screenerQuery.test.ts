import { describe, expect, it } from 'vitest';
import type { ScreenerRow } from '../data/screener';
import { applyQuery, formatUsd, type ScreenerQuery } from './screenerQuery';

const row = (ticker: string, quote: string, changePct: number, volumeUsd: number, range = 0.5): ScreenerRow => ({
  id: `X:${ticker}`,
  ticker,
  base: ticker.slice(0, -quote.length),
  quote,
  price: 1,
  change: 0,
  changePct,
  high: 1,
  low: 1,
  quoteVolume: volumeUsd,
  volumeUsd,
  range,
});

const rows = [
  row('BTCUSDT', 'USDT', 2, 5e9, 0.9),
  row('ETHUSDT', 'USDT', -3, 2e9, NaN),
  row('PEPEUSDT', 'USDT', 12, 4e8, 0.1),
  row('DEADUSDT', 'USDT', 50, 2e5, 0.4),
  row('ETHBTC', 'BTC', 1, 3e7, 0.7),
];
const query = (q: Partial<ScreenerQuery>): ScreenerQuery => ({
  quote: 'USDT',
  list: '',
  text: '',
  minVolume: 1e6,
  sort: 'changePct',
  dir: -1,
  ...q,
});
const tickers = (q: Partial<ScreenerQuery>) => applyQuery(rows, query(q)).map((r) => r.ticker);

describe('applyQuery', () => {
  it('filters US stocks by source list, with the list sort applied', () => {
    const stock = (ticker: string, lists: string[], changePct: number, volumeUsd: number) => ({
      ...row(ticker, '', changePct, volumeUsd),
      base: ticker,
      quote: 'NASDAQ',
      lists,
    });
    const us = [
      stock('NVDA', ['active'], -1.4, 26e9),
      stock('HODO', ['active', 'gainers'], 38, 9e8),
      stock('GUTS', ['losers'], -62.7, 4e6),
      stock('TINY', ['gainers'], 133, 2e3),
    ];
    const pick = (q: Partial<ScreenerQuery>) => applyQuery(us, query({ quote: '', ...q })).map((r) => r.ticker);
    expect(pick({ list: 'active', sort: 'volumeUsd' })).toEqual(['NVDA', 'HODO']);
    // The $2K penny warrant stays hidden behind the default $1M volume floor.
    expect(pick({ list: 'gainers' })).toEqual(['HODO']);
    expect(pick({ list: 'losers', dir: 1 })).toEqual(['GUTS']);
    expect(pick({ list: '', minVolume: 0 })).toEqual(['TINY', 'HODO', 'NVDA', 'GUTS']);
  });

  it('filters by quote and minimum dollar volume, then sorts', () => {
    expect(tickers({})).toEqual(['PEPEUSDT', 'BTCUSDT', 'ETHUSDT']);
    expect(tickers({ minVolume: 0 })).toEqual(['DEADUSDT', 'PEPEUSDT', 'BTCUSDT', 'ETHUSDT']);
    expect(tickers({ quote: '' })).toEqual(['PEPEUSDT', 'BTCUSDT', 'ETHBTC', 'ETHUSDT']);
  });

  it('matches text anywhere in the ticker, case-insensitively', () => {
    expect(tickers({ quote: '', text: ' eth' })).toEqual(['ETHBTC', 'ETHUSDT']);
  });

  it('sorts both ways and keeps missing values last', () => {
    expect(tickers({ sort: 'range', dir: -1 })).toEqual(['BTCUSDT', 'PEPEUSDT', 'ETHUSDT']);
    expect(tickers({ sort: 'range', dir: 1 })).toEqual(['PEPEUSDT', 'BTCUSDT', 'ETHUSDT']);
    expect(tickers({ sort: 'ticker', dir: 1 })).toEqual(['BTCUSDT', 'ETHUSDT', 'PEPEUSDT']);
    expect(tickers({ sort: 'volumeUsd', dir: -1 })).toEqual(['BTCUSDT', 'ETHUSDT', 'PEPEUSDT']);
  });
});

describe('formatUsd', () => {
  it('abbreviates with about three significant digits', () => {
    expect(formatUsd(5.123e9)).toBe('$5.12B');
    expect(formatUsd(41_234_567)).toBe('$41.2M');
    expect(formatUsd(250_000)).toBe('$250K');
    expect(formatUsd(12.5)).toBe('$12.5');
    expect(formatUsd(NaN)).toBe('—');
  });
});
