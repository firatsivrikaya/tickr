import { describe, expect, it } from 'vitest';
import { indexEtf, indexFred, indexPerp, indexSymbol, INDICES, marketZone, searchIndices } from './indices';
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
      name: 'Nasdaq 100 · live perp, FRED history',
      note: 'Perp proxy',
    });
    const dow = searchIndices('us30')[0];
    expect(dow.name).toBe('Dow Jones Industrial Average · ≈ DIA × 100');
    expect(dow.note).toBe('ETF-based');
  });

  it('are found by ticker, CFD-style alias or name, ignoring punctuation', () => {
    expect(tickers('us100')).toEqual(['NDX']);
    expect(tickers('nasdaq')).toEqual(['NDX']);
    expect(tickers('s&p')).toEqual(['SPX', 'T10Y2Y']);
    expect(tickers('SP500')).toEqual(['SPX']);
    expect(tickers('jp225')).toEqual(['N225']);
    expect(tickers('russell')).toEqual(['RUT']);
    expect(tickers('US')).toEqual([
      ...['NDX', 'SPX', 'DJI', 'RUT', 'DXY', 'WTI', 'EURUSD', 'GBPUSD', 'USDJPY', 'USDKRW', 'US02Y', 'US10Y'],
      'US30Y',
      ...['USCPI', 'USUR', 'USM2', 'USTGA', 'USRRP', 'T10Y2Y', 'USDBROAD'],
    ]);
    expect(tickers('spx500')).toEqual(['SPX']);
    expect(tickers('  ')).toEqual([]);
    expect(tickers('aapl')).toEqual([]);
  });

  it('cover commodities, forex, rates and crypto indices under their everyday names', () => {
    expect(tickers('brent')).toEqual(['BRENT']);
    expect(tickers('ukoil')).toEqual(['BRENT']);
    expect(tickers('petrol')).toEqual(['BRENT', 'WTI']);
    expect(tickers('xauusd')).toEqual(['GOLD']);
    expect(tickers('platin')).toEqual(['PLATINUM']);
    expect(tickers('eurusd')).toEqual(['EURUSD']);
    expect(tickers('yen')).toEqual(['USDJPY']);
    expect(tickers('kospi')).toEqual(['KS200']);
    expect(tickers('won')).toEqual(['USDKRW']);
    expect(tickers('korea')).toEqual(['KS200', 'USDKRW']);
    expect(tickers('us10y')).toEqual(['US10Y', 'T10Y2Y']);
    expect(tickers('treasury')).toEqual(['US02Y', 'US10Y', 'US30Y', 'USTGA', 'T10Y2Y']);
    expect(tickers('btc.d')).toEqual(['BTCD']);
    expect(tickers('total2')).toEqual(['TOTAL2']);
    const tenYear = searchIndices('us10y')[0];
    expect(tenYear.name).toBe('US 10-year Treasury yield · live perp, FRED history');
    expect(tenYear.note).toBe('Perp proxy');
    expect(indexFred('INDEX:US10Y')).toBe('DGS10');
    expect(indexPerp('INDEX:US10Y')).toBe('para:10Y');
    expect(indexFred('INDEX:NDX')).toBe('NASDAQ100');
    expect(indexFred('INDEX:BRENT')).toBe('DCOILBRENTEU');
    expect(indexFred('INDEX:GOLD')).toBe('ounce:GOLD');
    expect(searchIndices('xau')[0].name).toBe('Gold · live perp, ETF ounce price history');
    expect(indexFred('INDEX:PLATINUM')).toBeNull();
  });

  it('include economic series from FRED', () => {
    expect(tickers('cpi')).toEqual(['USCPI']);
    expect(tickers('inflation')).toEqual(['USCPI']);
    expect(tickers('vix')).toEqual(['VIX']);
    expect(tickers('dxy')).toEqual(['DXY']);
    expect(tickers('usdx')).toEqual(['DXY']);
    const cpi = searchIndices('cpi')[0];
    expect(cpi.name).toBe('US consumer price index (CPI-U) · monthly, FRED');
    expect(cpi.note).toBe('Monthly, FRED');
    expect(searchIndices('fedfunds')[0].note).toBe('Daily, FRED');
    expect(searchIndices('vix')[0].note).toBe('Daily, Cboe');
    expect(searchIndices('dxy')[0].name).toBe('US Dollar Index · daily, ECB rates');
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
