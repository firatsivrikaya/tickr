import { describe, expect, it } from 'vitest';
import { foreignQuote } from './quote';

describe('foreignQuote', () => {
  it('names what a crypto pair is priced in when that isn’t dollars', () => {
    expect(foreignQuote('BINANCE:BTCTRY')).toBe('TRY');
    expect(foreignQuote('BINANCE:ETHBTC')).toBe('BTC');
    expect(foreignQuote('BINANCE:SOLEUR')).toBe('EUR');
  });

  it('counts dollar pairs, perpetuals and stablecoin quotes as dollars', () => {
    for (const symbol of ['BINANCE:BTCUSDT', 'BINANCE:ETHUSDC', 'BINANCE:BTCFDUSD', 'BINANCE:BTCUSDT.P']) {
      expect(foreignQuote(symbol)).toBeNull();
    }
  });

  it('leaves stocks and indices alone', () => {
    expect(foreignQuote('NASDAQ:AAPL')).toBeNull();
    expect(foreignQuote('INDEX:NDX')).toBeNull();
  });
});
