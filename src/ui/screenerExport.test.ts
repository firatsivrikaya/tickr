import { describe, expect, it } from 'vitest';
import { listRow } from '../data/listScreener';
import { ruleFor } from '../indicators/rules';
import { screenerCsv } from './screenerExport';

describe('screenerCsv', () => {
  it('writes the rows in order with a column per rule, and leaves unknown values empty', () => {
    const rows = [
      { ...listRow({ symbol: 'NASDAQ:AAPL', price: 200, change: 2, changePct: 1, volume: 1000 }), name: 'Apple, Inc.' },
      listRow({ symbol: 'INDEX:SPX', price: 6900.5, change: -1, changePct: -0.01 }),
    ];
    const rule = ruleFor('rsi', {}, { kind: 'plot', plot: 0 }, 'above', { kind: 'value', value: 70 });
    const csv = screenerCsv(rows, [rule], (id) => (id === 'NASDAQ:AAPL' ? [{ pass: true, value: 71.25 }] : undefined));
    expect(csv.split('\r\n')).toEqual([
      'Symbol,Name,Price,Change,Change %,Volume (USD),Position in day range %,RSI 14 above 70',
      'NASDAQ:AAPL,"Apple, Inc.",200,2,1,200000,,71.25',
      'INDEX:SPX,,6900.5,-1,-0.01,,,',
      '',
    ]);
  });

  it('counts a watchlist row’s volume in dollars only where its price is in dollars', () => {
    const volume = (symbol: string) => listRow({ symbol, price: 2, change: 0, changePct: 0, volume: 10 }).volumeUsd;
    expect([volume('NASDAQ:AAPL'), volume('BINANCE:SOLUSDT'), volume('BINANCE:ETHBTC')]).toEqual([20, 20, NaN]);
  });
});
