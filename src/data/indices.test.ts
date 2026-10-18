import { describe, expect, it } from 'vitest';
import { indexEtf, indexSymbol, INDICES, marketZone, searchIndices } from './indices';
import { parseSymbol } from './symbols';

const tickers = (query: string) => searchIndices(query).map((s) => s.ticker);

describe('index symbols', () => {
  it('parse into their own market', () => {
    expect(parseSymbol('INDEX:NDX')).toEqual({ exchange: 'INDEX', ticker: 'NDX', market: 'index' });
    expect(parseSymbol('NASDAQ:AAPL').market).toBe('us');
    expect(parseSymbol('BTCUSDT').market).toBe('crypto');
  });

  it('say what they stand in for', () => {
    expect(indexSymbol(INDICES[0])).toEqual({
      id: 'INDEX:NDX',
      ticker: 'NDX',
      exchange: 'INDEX',
      market: 'index',
      alias: 'US100',
      name: 'Nasdaq 100 · live perp',
      note: 'Perp proxy',
    });
    const dow = searchIndices('us30')[0];
    expect(dow.name).toBe('Dow Jones Industrial Average · ≈ DIA × 100');
    expect(dow.note).toBe('ETF-based');
  });

  it('are found by ticker, CFD-style alias or name, ignoring punctuation', () => {
    expect(tickers('us100')).toEqual(['NDX']);
    expect(tickers('nasdaq')).toEqual(['NDX']);
    expect(tickers('s&p')).toEqual(['SPX']);
    expect(tickers('SP500')).toEqual(['SPX']);
    expect(tickers('jp225')).toEqual(['N225']);
    expect(tickers('russell')).toEqual(['RUT']);
    expect(tickers('US')).toEqual(['NDX', 'SPX', 'DJI', 'RUT']);
    expect(tickers('  ')).toEqual([]);
    expect(tickers('aapl')).toEqual([]);
  });

  it('keep time like the market behind them', () => {
    expect(indexEtf('INDEX:RUT')).toEqual({ symbol: 'ARCA:IWM', scale: 10 });
    expect(indexEtf('INDEX:SPX')).toBeNull();
    expect(indexEtf('ARCA:DJI')).toBeNull();
    expect(marketZone('INDEX:DJI')).toBe('new-york');
    expect(marketZone('INDEX:NDX')).toBe('utc');
    expect(marketZone('NASDAQ:AAPL')).toBe('new-york');
    expect(marketZone('BINANCE:BTCUSDT')).toBe('utc');
  });
});
