import { describe, expect, it } from 'vitest';
import { realisedOf, salesOf, type Trade } from './portfolio';
import { inPeriod, statementOf, statementPeriods } from './portfolioStatement';

const at = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12).getTime();
const trade = (id: string, side: Trade['side'], qty: number, price: number, time: number, fee = 0): Trade => ({
  id,
  symbol: 'NASDAQ:AAA',
  side,
  qty,
  price,
  time,
  ...(fee ? { fee } : {}),
});

const ledger = [
  trade('a', 'buy', 10, 100, at(2025, 11, 3), 1),
  trade('b', 'buy', 10, 200, at(2026, 2, 3), 2),
  trade('c', 'sell', 15, 300, at(2026, 3, 3), 3),
  trade('d', 'sell', 5, 100, at(2026, 10, 3), 4),
];

describe('a statement', () => {
  it('counts a sale in its period against shares bought before it', () => {
    const s = statementOf(ledger, salesOf(ledger), '2026-03');
    expect(s.lines.map((l) => [l.trade.id, l.amount, l.cost, l.gain])).toEqual([['c', 4500, 2000, 2500]]);
    expect(s).toMatchObject({ realised: 2500, fees: 3, net: 2497 });
  });

  it('adds a year up, newest first, with every fee paid in it and a loss taken off', () => {
    const s = statementOf(ledger, salesOf(ledger), '2026');
    expect(s.lines.map((l) => l.trade.id)).toEqual(['d', 'c', 'b']);
    expect(s).toMatchObject({ realised: 2000, fees: 9, net: 1991 });
  });

  it('shows purchases with no gain, and adds nothing up for a period without sales', () => {
    const s = statementOf(ledger, salesOf(ledger), '2025');
    expect(s.lines).toEqual([{ trade: ledger[0], amount: 1000 }]);
    expect(s).toMatchObject({ realised: 0, fees: 1, net: -1 });
  });

  it('agrees with the ledger’s realised total across all its years', () => {
    const all = [...realisedOf(ledger).values()].reduce((n, g) => n + g, 0);
    const byYear = ['2025', '2026'].reduce((n, y) => n + statementOf(ledger, salesOf(ledger), y).realised, 0);
    expect(byYear).toBe(all);
  });

  it('lists each year ahead of its months, newest first', () => {
    expect(statementPeriods(ledger)).toEqual(['2026', '2026-10', '2026-03', '2026-02', '2025', '2025-11']);
    expect(statementPeriods([])).toEqual([]);
  });

  it('dates a trade on the day it shows under', () => {
    expect(inPeriod(new Date(2026, 0, 1, 0, 30).getTime(), '2026')).toBe(true);
    expect(inPeriod(new Date(2025, 11, 31, 23, 30).getTime(), '2026')).toBe(false);
  });

  it('gives what a sale of more than was held cost, not what it would have', () => {
    const short = [trade('a', 'buy', 10, 100, at(2026, 1, 3)), trade('b', 'sell', 12, 150, at(2026, 2, 3))];
    expect(statementOf(short, salesOf(short), '2026').lines[0]).toMatchObject({ cost: 1000, gain: 500 });
  });
});
