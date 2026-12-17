import type { Scores } from '../shared/fundamentals.ts';
import { isYear, NET_INCOME, REVENUE, series, trailing, yearEnds, type Fact, type Facts } from './fundamentals.ts';

const ASSETS = ['Assets'];
const CURRENT_ASSETS = ['AssetsCurrent'];
const CURRENT_LIABILITIES = ['LiabilitiesCurrent'];
const LIABILITIES = ['Liabilities'];
const ALL_EQUITY = ['StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest', 'StockholdersEquity'];
const RETAINED = ['RetainedEarningsAccumulatedDeficit'];
const OPERATING_INCOME = ['OperatingIncomeLoss'];
const OPERATING_CASH = ['NetCashProvidedByUsedInOperatingActivities'];
const COST = ['CostOfRevenue', 'CostOfGoodsAndServicesSold'];
const RECEIVABLES = ['AccountsReceivableNetCurrent', 'ReceivablesNetCurrent', 'AccountsNotesAndLoansReceivableNetCurrent'];
const PLANT = ['PropertyPlantAndEquipmentNet', 'PropertyPlantAndEquipmentAndFinanceLeaseRightOfUseAssetAfterAccumulatedDepreciationAndAmortization'];
const DEPRECIATION = ['DepreciationDepletionAndAmortization', 'DepreciationAmortizationAndAccretionNet', 'DepreciationAndAmortization', 'Depreciation'];
const SELLING = ['SellingAndMarketingExpense', 'MarketingExpense'];
const ADMIN = ['GeneralAndAdministrativeExpense'];
const DEBT = ['LongTermDebtNoncurrent', 'LongTermDebt', 'LongTermDebtAndCapitalLeaseObligations'];
const SHARES = ['WeightedAverageNumberOfSharesOutstandingBasic', 'WeightedAverageNumberOfDilutedSharesOutstanding'];

type Values = (number | null)[];

const all = (xs: Values): xs is number[] => xs.every((x) => x !== null);
const combine = (f: (...xs: number[]) => number, ...lists: Values[]): Values =>
  lists[0].map((_, i) => {
    const xs = lists.map((l) => l[i]);
    const v = all(xs) ? f(...xs) : NaN;
    return Number.isFinite(v) ? v : null;
  });
const over = (a: Values, b: Values) => combine((x, y) => x / y, a, b);
const either = (a: Values, b: Values) => (all(a) ? a : b);

// Banks, insurers and property companies: none of the three models was made for their balance sheets.
const isFinancial = (sic: number) => sic >= 6000 && sic < 6800;

export function scoresOf(gaap: Facts, sic: number): Scores | null {
  if (isFinancial(sic)) {
    return null;
  }
  // The figures on these dates, all under one name, as companies rename concepts between years and the names differ in
  // what they count.
  const on = (names: string[], ends: string[], wanted: (f: Fact) => boolean, unit = 'USD'): Values => {
    for (const name of names) {
      const byEnd = new Map(series(gaap, [name], unit).filter(wanted).map((f) => [f.end, f.val]));
      if (ends.every((end) => byEnd.has(end))) {
        return ends.map((end) => byEnd.get(end)!);
      }
    }
    return ends.map(() => null);
  };
  const held = (names: string[], ends: string[]) => on(names, ends, (f) => !f.start);
  const ends = yearEnds(gaap, NET_INCOME).slice(-3).reverse();
  const z = altman(gaap, held);
  if (ends.length < 2) {
    return { year: null, z, f: null, m: null };
  }
  const years = ends.slice(0, 2);
  const during = (names: string[], unit?: string) => on(names, years, isYear, unit);

  const revenue = during(REVENUE);
  const income = during(NET_INCOME);
  const cash = during(OPERATING_CASH);
  const gross = either(during(['GrossProfit']), combine((r, c) => r - c, revenue, during(COST)));
  const assets = held(ASSETS, years);
  const opening = ends.length === 3 ? held(ASSETS, ends.slice(1)) : [null, null];
  const currentAssets = held(CURRENT_ASSETS, years);
  const currentLiabilities = held(CURRENT_LIABILITIES, years);
  const debt = held(DEBT, years);
  const shares = during(SHARES, 'shares');

  const returns = over(income, opening);
  const cashReturn = over(cash, opening);
  const leverage = over(debt, assets);
  const liquidity = over(currentAssets, currentLiabilities);
  const margin = over(gross, revenue);
  const turnover = over(revenue, opening);
  const test = (name: string, values: Values, passes: (now: number, before: number) => boolean) => ({
    name,
    pass: all(values) ? passes(values[0], values[1]) : null,
  });
  const rose = (now: number, before: number) => now > before;
  const f = [
    test('Profitable', [income[0], 0], rose),
    test('Cash flow from operations is positive', [cash[0], 0], rose),
    test('Return on assets rose', returns, rose),
    test('Cash flow is above net income', [cashReturn[0], returns[0]], rose),
    test('Long-term debt fell against assets', leverage, (now, before) => now < before || (now === 0 && before === 0)),
    test('Current ratio rose', liquidity, rose),
    test('No new shares on balance', shares, (now, before) => now <= before),
    test('Gross margin rose', margin, rose),
    test('Sales rose against assets', turnover, rose),
  ];

  const plant = held(PLANT, years);
  const depreciation = during(DEPRECIATION);
  const selling = during(['SellingGeneralAndAdministrativeExpense']);
  const admin = during(ADMIN);
  const overhead = either(selling, either(combine((a, b) => a + b, during(SELLING), admin), admin));
  const owed = combine((c, d) => c + d, currentLiabilities, all(debt) ? debt : [0, 0]);
  const index = (v: Values) => over([v[0]], [v[1]])[0];
  const before = (v: Values) => over([v[1]], [v[0]])[0];
  const parts: Values = [
    index(over(held(RECEIVABLES, years), revenue)),
    before(margin),
    index(combine((c, p, a) => 1 - (c + p) / a, currentAssets, plant, assets)),
    index(revenue),
    before(combine((d, p) => d / (p + d), depreciation, plant)),
    index(over(overhead, revenue)),
    over([combine((n, c) => n - c, income, cash)[0]], [assets[0]])[0],
    index(over(owed, assets)),
  ];
  const m = all(parts) ? parts.reduce((sum, x, i) => sum + M_WEIGHTS[i] * x, M_BASE) : null;
  return { year: years[0], z, f, m };
}

// Beneish (1999): receivables, gross margin, asset quality, sales growth, depreciation, overhead, accruals, leverage.
const M_BASE = -4.84;
const M_WEIGHTS = [0.92, 0.528, 0.404, 0.892, 0.115, -0.172, 4.679, -0.327];

// Altman (1968), but for its fourth term, 0.6 × market value over liabilities, which moves with the price.
function altman(gaap: Facts, held: (names: string[], ends: string[]) => Values): Scores['z'] {
  const end = series(gaap, ASSETS).filter((f) => !f.start).at(-1)?.end;
  if (!end) {
    return null;
  }
  const [assets] = held(ASSETS, [end]);
  const [equity] = held(ALL_EQUITY, [end]);
  const [liabilities] = either(held(LIABILITIES, [end]), combine((a, e) => a - e, [assets], [equity]));
  const terms: Values = [
    held(CURRENT_ASSETS, [end])[0],
    held(CURRENT_LIABILITIES, [end])[0],
    held(RETAINED, [end])[0],
    trailing(series(gaap, OPERATING_INCOME)),
    trailing(series(gaap, REVENUE)),
  ];
  if (!assets || !liabilities || !all(terms)) {
    return null;
  }
  const [current, due, retained, operating, sales] = terms;
  return { rest: (1.2 * (current - due) + 1.4 * retained + 3.3 * operating + sales) / assets, liabilities };
}
