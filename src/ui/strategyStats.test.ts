import { describe, expect, it } from 'vitest';
import type { StrategyTrade } from '../indicators/registry';
import { distribution, drawdowns, monthlyReturns, riskRatios, sideStats } from './strategyStats';

const trade = (direction: 1 | -1, profit: number, bars: number, entryPrice = 100, qty = 1): StrategyTrade => ({
  entryId: 'e',
  entryComment: '',
  direction,
  qty,
  entryBar: 10,
  entryTime: 0,
  entryPrice,
  commission: 1,
  exitBar: 10 + bars,
  exitTime: 1,
  exitPrice: entryPrice,
  profit,
});

const monthOf = (t: number) => {
  const d = new Date(t);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
};

describe('sideStats', () => {
  it('adds up wins, losses and holding times', () => {
    const s = sideStats([trade(1, 30, 4), trade(1, -10, 2), trade(-1, 20, 6)]);
    expect(s).toMatchObject({
      trades: 3,
      wins: 2,
      losses: 1,
      netProfit: 40,
      grossProfit: 50,
      grossLoss: 10,
      profitFactor: 5,
      avgWin: 25,
      avgLoss: 10,
      largestWin: 30,
      largestLoss: -10,
      avgBars: 4,
      avgBarsWin: 5,
      avgBarsLoss: 2,
      commission: 3,
    });
    expect(s.winRate).toBeCloseTo(66.667, 3);
    expect(s.avgTrade).toBeCloseTo(13.333, 3);
  });

  it('leaves the averages undefined without trades', () => {
    const s = sideStats([]);
    expect(s.trades).toBe(0);
    expect(s.winRate).toBeNaN();
    expect(s.profitFactor).toBeNaN();
    expect(s.largestWin).toBeNaN();
  });
});

describe('monthlyReturns', () => {
  it('measures each month from where the one before ended', () => {
    const at = (iso: string, equity: number) => ({ time: Date.parse(iso), equity });
    const months = monthlyReturns(
      [at('2026-01-05', 1010), at('2026-01-30', 1100), at('2026-02-10', 1050), at('2026-02-27', 990), at('2026-04-01', 1089)],
      1000,
      monthOf,
    );
    expect(months.map((m) => m.month)).toEqual([2026 * 12, 2026 * 12 + 1, 2026 * 12 + 3]);
    expect(months[0].pct).toBeCloseTo(10, 9);
    expect(months[1].pct).toBeCloseTo(-10, 9);
    expect(months[2].pct).toBeCloseTo(10, 9);
  });
});

describe('riskRatios', () => {
  it('divides the mean excess monthly return by its deviation and by the downside deviation', () => {
    // Returns 10%, -10%, 10% with a 12% risk-free rate: 1% a month, so the mean excess is 2.333…%.
    const months = [10, -10, 10].map((pct, month) => ({ month, pct }));
    const { sharpe, sortino } = riskRatios(months, 12);
    const excess = 0.1 / 3 - 0.01;
    expect(sharpe).toBeCloseTo(excess / Math.sqrt(((0.2 / 3) ** 2 * 2 + (0.4 / 3) ** 2) / 3), 9);
    expect(sortino).toBeCloseTo(excess / Math.sqrt(0.11 ** 2 / 3), 9);
  });

  it('needs two months', () => {
    expect(riskRatios([{ month: 0, pct: 5 }], 2).sharpe).toBeNaN();
  });
});

describe('drawdowns', () => {
  it('measures each point from the highest equity so far', () => {
    const dd = drawdowns([{ equity: 900 }, { equity: 1200 }, { equity: 900 }, { equity: 1300 }], 1000);
    [-10, 0, -25, 0].forEach((v, i) => expect(dd[i]).toBeCloseTo(v, 9));
  });
});

describe('distribution', () => {
  it('bins returns on entry value with an edge at zero, the highest in the last bin', () => {
    // +3%, +1%, -2% on 100, and +1.5 on 50, which is +3% too.
    const bins = distribution([trade(1, 3, 1), trade(1, 1, 1), trade(1, -2, 1), trade(1, 1.5, 1, 50, 1)], 6);
    expect(bins.map((b) => [b.from, b.to, b.count])).toEqual([
      [-2, -1, 1],
      [-1, 0, 0],
      [0, 1, 0],
      [1, 2, 1],
      [2, 3, 2],
    ]);
  });

  it('picks the finest round width that fits the bins', () => {
    const bins = distribution([trade(1, 3, 1), trade(1, -2, 1)]);
    expect(bins[0]).toEqual({ from: -2, to: -1.75, count: 1 });
    expect(bins).toHaveLength(20);
  });

  it('is empty without closed trades', () => {
    expect(distribution([])).toEqual([]);
  });
});
