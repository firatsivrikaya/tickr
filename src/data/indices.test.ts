import { describe, expect, it } from 'vitest';
import { indexEtf, indexFred, indexSymbol, INDICES, marketZone, searchIndices } from './indices';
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
    expect(tickers('US')).toEqual(['NDX', 'SPX', 'DJI', 'RUT', 'WTI', 'US10Y']);
    expect(tickers('  ')).toEqual([]);
    expect(tickers('aapl')).toEqual([]);
  });

  it('cover commodities and rates under their everyday names', () => {
    expect(tickers('brent')).toEqual(['BRENT']);
    expect(tickers('ukoil')).toEqual(['BRENT']);
    expect(tickers('petrol')).toEqual(['BRENT', 'WTI']);
    expect(tickers('xauusd')).toEqual(['GOLD']);
    expect(tickers('us10y')).toEqual(['US10Y']);
    expect(tickers('treasury')).toEqual(['US10Y']);
    const tenYear = searchIndices('us10y')[0];
    expect(tenYear.name).toBe('US 10-year Treasury yield · daily close, Federal Reserve');
    expect(tenYear.note).toBe('Daily, FRED');
    expect(indexFred('INDEX:US10Y')).toBe('DGS10');
    expect(indexFred('INDEX:BRENT')).toBeNull();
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
