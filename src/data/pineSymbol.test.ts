import { describe, expect, it } from 'vitest';
import { resolvePineSymbol } from './pineSymbol';

describe('resolvePineSymbol', () => {
  it('maps the names scripts use to the markets tickr charts', () => {
    expect(resolvePineSymbol('BINANCE:BTCUSDT')).toBe('BINANCE:BTCUSDT');
    expect(resolvePineSymbol('BINANCE:ETHUSDT.P')).toBe('BINANCE:ETHUSDT.P');
    expect(resolvePineSymbol('COINBASE:BTCUSD')).toBe('BINANCE:BTCUSDT');
    expect(resolvePineSymbol('ETHBTC')).toBe('BINANCE:ETHBTC');
    expect(resolvePineSymbol('AMEX:SPY')).toBe('AMEX:SPY');
    expect(resolvePineSymbol('NYSEARCA:SPY')).toBe('ARCA:SPY');
    expect(resolvePineSymbol('NYSE:GOLD')).toBe('NYSE:GOLD');
    expect(resolvePineSymbol('SPY')).toBe('NASDAQ:SPY');
    expect(resolvePineSymbol('nasdaq:ndx')).toBe('INDEX:NDX');
    expect(resolvePineSymbol('SP:SPX')).toBe('INDEX:SPX');
    expect(resolvePineSymbol('CRYPTOCAP:BTC.D')).toBe('INDEX:BTCD');
    expect(resolvePineSymbol('CRYPTOCAP:TOTAL2')).toBe('INDEX:TOTAL2');
    expect(resolvePineSymbol('TVC:US10Y')).toBe('INDEX:US10Y');
    expect(resolvePineSymbol('CBOE:VIX')).toBe('INDEX:VIX');
    expect(resolvePineSymbol('TVC:USOIL')).toBe('INDEX:WTI');
    expect(resolvePineSymbol('OANDA:XAUUSD')).toBe('INDEX:GOLD');
    expect(resolvePineSymbol('FX:EURUSD')).toBe('INDEX:EURUSD');
    expect(resolvePineSymbol('US100')).toBe('INDEX:NDX');
    expect(resolvePineSymbol('KRX:KOSPI200')).toBe('INDEX:KS200');
    expect(resolvePineSymbol('KOSPI200')).toBe('INDEX:KS200');
  });

  it('turns a formula into a spread of the symbols it names', () => {
    expect(resolvePineSymbol('BINANCE:BTCUSDT/BINANCE:ETHUSDT')).toBe('SPREAD:BINANCE:BTCUSDT/BINANCE:ETHUSDT');
    expect(resolvePineSymbol('NASDAQ:QQQ / AMEX:SPY')).toBe('SPREAD:NASDAQ:QQQ/AMEX:SPY');
    expect(resolvePineSymbol('TVC:GOLD*2-TVC:SILVER')).toBe('SPREAD:INDEX:GOLD*2-INDEX:SILVER');
  });

  it("reads TradingView's economic series in its units, and a currency pair either way round", () => {
    expect(resolvePineSymbol('FRED:WALCL')).toBe('INDEX:FEDASSETS');
    expect(resolvePineSymbol('FRED:RRPONTSYD')).toBe('INDEX:USRRP');
    expect(resolvePineSymbol('ECONOMICS:USCBBS')).toBe('SPREAD:INDEX:FEDASSETS*1000000');
    expect(resolvePineSymbol('ECONOMICS:EUCBBS * FX_IDC:EURUSD')).toBe('SPREAD:INDEX:ECBASSETS*1000000*INDEX:EURUSD');
    expect(resolvePineSymbol('FX_IDC:JPYUSD')).toBe('SPREAD:1/INDEX:USDJPY');
    expect(resolvePineSymbol('ECONOMICS:JPCBBS * FX_IDC:JPYUSD')).toBe('SPREAD:INDEX:BOJASSETS*100000000*(1/INDEX:USDJPY)');
    expect(resolvePineSymbol('ECONOMICS:CNCBBS * FX_IDC:CNYUSD')).toBeNull();
  });

  it('gives null for what tickr has no data for', () => {
    expect(resolvePineSymbol('TVC:NOPE')).toBeNull();
    expect(resolvePineSymbol('KRX:KOSPI')).toBeNull();
    expect(resolvePineSymbol('TVC:KOSPI')).toBeNull();
    expect(resolvePineSymbol('KOSPI')).toBeNull();
    expect(resolvePineSymbol('LSE:VOD')).toBeNull();
    expect(resolvePineSymbol('LSE:VOD/AMEX:SPY')).toBeNull();
    expect(resolvePineSymbol('')).toBeNull();
  });
});
