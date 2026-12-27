import { describe, expect, it } from 'vitest';
import type { Fact, Facts } from './facts.ts';
import { historyOf, quarterPoints, wholeCounts } from './financialHistory.ts';

const fact = (start: string | undefined, end: string, val: number, form = '10-Q'): Fact => ({ start, end, val, form, filed: end });
const usd = (...facts: Fact[]) => ({ units: { USD: facts } });

describe('financial history', () => {
  it('works out the quarters a cash flow statement gives only as the year so far', () => {
    const facts = [
      fact('2023-01-01', '2023-03-31', 10),
      fact('2023-01-01', '2023-06-30', 25),
      fact('2023-01-01', '2023-09-30', 45),
      fact('2023-01-01', '2023-12-31', 70, '10-K'),
    ];
    expect(quarterPoints(facts).map(([end, v]) => [end, v])).toEqual([['2023-03-31', 10], ['2023-06-30', 15], ['2023-09-30', 20], ['2023-12-31', 25]]);
  });

  it('takes an average’s last quarter from the year’s', () => {
    const facts = [
      fact('2023-01-01', '2023-03-31', 100),
      fact('2023-04-01', '2023-06-30', 100),
      fact('2023-07-01', '2023-09-30', 98),
      fact('2023-01-01', '2023-12-31', 98.5, '10-K'),
    ];
    expect(quarterPoints(facts, true).at(-1)).toEqual(['2023-12-31', 96, '2023-12-31']);
    const restated = [...facts.slice(0, 3), fact('2023-01-01', '2023-12-31', 197, '10-K')];
    expect(quarterPoints(restated, true)).toHaveLength(3);
  });

  it('puts a count filed in millions among whole ones right, and leaves a split alone', () => {
    const counts = [4_330_000_000, 4334, 4_320_000, 4_310_000_000, 200_000_000, 4_300_000_000, 4_300_000_000];
    expect(wholeCounts(counts.map((v, i) => [`${i}`, v, ''])).map(([, v]) => v)).toEqual([4_330_000_000, 4_334_000_000, 4_320_000_000, 4_310_000_000, 200_000_000, 4_300_000_000, 4_300_000_000]);
  });

  it('goes on under whatever name a figure was filed, the newest name first', () => {
    const year = (y: number, val: number) => fact(`${y}-01-01`, `${y}-12-31`, val, '10-K');
    const gaap: Facts = {
      SalesRevenueNet: usd(year(2015, 1), year(2016, 2), year(2017, 99)),
      RevenueFromContractWithCustomerExcludingAssessedTax: usd(year(2017, 3), year(2019, 5)),
      Revenues: usd(year(2018, 4)),
      CashAndCashEquivalentsAtCarryingValue: usd(fact(undefined, '2019-12-31', 7), fact(undefined, '2019-09-30', 6)),
    };
    const { figures } = historyOf('NASDAQ:X', 'X', gaap);
    expect(figures.revenue!.years.map(([end, v]) => [end.slice(0, 4), v])).toEqual([['2015', 1], ['2016', 2], ['2017', 3], ['2018', 4], ['2019', 5]]);
    expect(figures.cash).toEqual({ years: [['2019-12-31', 7, '2019-12-31']], quarters: [['2019-09-30', 6, '2019-09-30'], ['2019-12-31', 7, '2019-12-31']] });
    expect(figures.eps).toBeUndefined();
  });
});
