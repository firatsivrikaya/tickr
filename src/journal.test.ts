import { describe, expect, it } from 'vitest';
import { exitsOf, groupsOf, lessonOf, openBuys, readTags, resultsOf } from './journal';
import type { Trade } from '../shared/trades';

// 2026-03-02 is a Monday.
const day = (n: number) => new Date(2026, 2, 1 + n, 12).getTime();
let id = 0;
const trade = (symbol: string, side: Trade['side'], qty: number, price: number, on: number, more: Partial<Trade> = {}): Trade => ({
  id: `t${id++}`,
  symbol: `NASDAQ:${symbol}`,
  side,
  qty,
  price,
  time: day(on),
  ...more,
});

describe('exitsOf', () => {
  it('takes the fee of the sale and its share of the buys’ fees off the gain', () => {
    const buy = trade('AAPL', 'buy', 10, 100, 1, { fee: 5, tags: ['Breakout'] });
    const sell = trade('AAPL', 'sell', 4, 110, 11, { fee: 1, tags: ['Late'] });
    const [e] = exitsOf([buy, sell], [buy, sell], null);
    expect([e.sale.gain, e.sale.fees, e.net, e.sale.days]).toEqual([40, 3, 37, 10]);
    expect(e.pct).toBeCloseTo(9.25, 9);
    expect([e.buys, e.tags]).toEqual([[buy], ['Breakout', 'Late']]);
  });

  it('averages how long the shares of several buys were held', () => {
    const list = [trade('AAPL', 'buy', 3, 100, 1), trade('AAPL', 'buy', 1, 100, 9), trade('AAPL', 'sell', 4, 100, 9)];
    expect(exitsOf(list, list, null)[0].sale.days).toBe(6);
  });

  it('keeps to a period, newest first, and leaves out sales of nothing held', () => {
    const list = [
      trade('AAPL', 'buy', 2, 100, 1),
      trade('AAPL', 'sell', 1, 90, 2),
      trade('AAPL', 'sell', 1, 90, 40),
      trade('MSFT', 'sell', 1, 90, 3),
    ];
    expect(exitsOf(list, list, null).map((e) => e.trade.id)).toEqual([list[2].id, list[1].id]);
    expect(exitsOf(list, list, '2026-03').map((e) => e.trade.id)).toEqual([list[1].id]);
  });

  it('lists the buys still held', () => {
    const list = [trade('AAPL', 'buy', 1, 100, 1), trade('AAPL', 'buy', 1, 100, 2), trade('AAPL', 'sell', 1, 90, 3)];
    expect(openBuys(list, list)).toEqual([list[1]]);
  });
});

describe('results', () => {
  const pair = (symbol: string, from: number, to: number, gain: number, tags?: string[]) => [
    trade(symbol, 'buy', 1, 100, from, tags && { tags }),
    trade(symbol, 'sell', 1, 100 + gain, to),
  ];
  const list = [...pair('AAPL', 1, 2, 30, ['Gap']), ...pair('MSFT', 2, 6, -10), ...pair('AAPL', 7, 9, 10), ...pair('TSLA', 8, 9, 0)];
  const exits = exitsOf(list, list, null);

  it('sum up wins and losses', () => {
    expect(resultsOf(exits)).toEqual({
      count: 4,
      net: 30,
      winRate: 50,
      average: 7.5,
      averageWin: 20,
      averageLoss: -10,
      profitFactor: 4,
      daysWon: 1.5,
      daysLost: 4,
    });
    expect(resultsOf([])).toMatchObject({ count: 0, net: 0, winRate: NaN, profitFactor: NaN });
  });

  it('group by symbol, tag, weekday and time held', () => {
    const net = (by: Parameters<typeof groupsOf>[1]) => groupsOf(exits, by).map((g) => [g.name, g.results.net]);
    expect(net('symbol')).toEqual([['AAPL', 40], ['TSLA', 0], ['MSFT', -10]]);
    expect(net('tag')).toEqual([['Gap', 30], ['No tag', 0]]);
    expect(net('weekday')).toEqual([['Tuesday', 40], ['Saturday', -10]]);
    expect(net('held')).toEqual([['Up to a week', 30]]);
  });

  it('say what stands out only with enough trades', () => {
    expect(lessonOf(exits)).toBeNull();
    const slow = Array.from({ length: 5 }, (_, i) => [...pair('AAPL', i, i + 2, 10), ...pair('MSFT', i, i + 8, -10)]).flat();
    expect(lessonOf(exitsOf(slow, slow, null))).toBe('You held losing trades 4.0 times as long as winning ones.');
    const deep = Array.from({ length: 5 }, (_, i) => [...pair('AAPL', i, i + 2, 10), ...pair('MSFT', i, i + 2, -20)]).flat();
    expect(lessonOf(exitsOf(deep, deep, null))).toBe('Your average loss is 2.0 times your average win.');
  });
});

describe('readTags', () => {
  it('splits, tidies and drops doubles', () => {
    expect(readTags(' news,  gap  UP , , News', ['Gap up'])).toEqual(['News', 'Gap up']);
    expect(readTags('a'.repeat(40))).toEqual(['a'.repeat(30)]);
    expect(readTags(Array.from({ length: 12 }, (_, i) => `t${i}`).join(','))).toHaveLength(10);
  });
});
