import { describe, expect, it } from 'vitest';
import type { FinancialHistory } from '../shared/fundamentals';
import { growthOf, METRICS, pointsOf, yearlyGrowth, type Point } from './companyHistory';

const ENDS = ['2023-03-31', '2023-06-30', '2023-09-30', '2023-12-31', '2024-03-31', '2024-06-30'];
const t = (end: string) => Date.parse(end);
const history = (figures: FinancialHistory['figures']): FinancialHistory => ({ symbol: 'NASDAQ:X', name: 'X', figures });
const quarters = (values: number[], filed = '2024-08-01') => ({ years: [], quarters: values.map((v, i): [string, number, string] => [ENDS[i], v, filed]) });
const metric = (id: string) => METRICS.find((m) => m.id === id)!;

describe('the history of a company', () => {
  it('adds up the last four quarters, and none across a missing one', () => {
    const h = history({ revenue: quarters([1, 2, 3, 4, 5, 6]) });
    expect(pointsOf(h, metric('revenue'), 'ttm')).toEqual([[t(ENDS[3]), 10], [t(ENDS[4]), 14], [t(ENDS[5]), 18]]);
    h.figures.revenue!.quarters.splice(2, 1);
    expect(pointsOf(h, metric('revenue'), 'ttm')).toEqual([]);
    expect(pointsOf(history({ cash: quarters([7, 8]) }), metric('cash'), 'ttm').map(([, v]) => v)).toEqual([7, 8]);
  });

  it('works out free cash flow and margins where both sides are known', () => {
    const h = history({ operatingCashFlow: quarters([10, 20]), capex: quarters([4]), revenue: quarters([40, 0]), netIncome: quarters([10, 5]) });
    expect(pointsOf(h, metric('freeCashFlow'), 'quarter')).toEqual([[t(ENDS[0]), 6]]);
    expect(pointsOf(h, metric('netMargin'), 'quarter')).toEqual([[t(ENDS[0]), 25]]);
    expect(pointsOf(h, metric('grossMargin'), 'quarter')).toEqual([]);
  });

  it('puts what was filed before a split in today’s shares', () => {
    const h = history({
      eps: { years: [['2022-12-31', 10, '2023-02-01'], ['2023-12-31', 1.5, '2024-09-01'], ['2012-12-31', 9, '2013-02-01']], quarters: [] },
      shares: { years: [['2022-12-31', 100, '2023-02-01']], quarters: [] },
    });
    const splits = [{ date: '2024-06-10', ratio: 10 }];
    expect(pointsOf(h, metric('eps'), 'year', splits).map(([, v]) => v)).toEqual([1, 1.5]);
    expect(pointsOf(h, metric('shares'), 'year', splits).map(([, v]) => v)).toEqual([1000]);
  });

  it('measures growth from where all of them begin, and leaves out a loss', () => {
    const long: Point[] = [[t('2020-12-31'), 1], [t('2021-12-31'), 2], [t('2022-12-31'), 3]];
    const short: Point[] = [[t('2021-12-25'), 10], [t('2022-12-25'), 20]];
    const loss: Point[] = [[t('2021-12-31'), -5], [t('2022-12-31'), 5]];
    expect(growthOf([long, short, loss, []]).map((p) => p.map(([, v]) => v))).toEqual([[0, 50], [0, 100], [], []]);
  });

  it('says how much it grew a year', () => {
    expect(yearlyGrowth([[t('2020-12-31'), 100], [t('2022-12-31'), 121]])).toBeCloseTo(10, 1);
    expect(yearlyGrowth([[t('2020-12-31'), -1], [t('2022-12-31'), 5]])).toBeNull();
    expect(yearlyGrowth([[t('2020-12-31'), 1]])).toBeNull();
  });
});
