// What companies report to the SEC, by the names its XBRL figures have.
import type { Split } from '../src/data/types.ts';

export interface Fact {
  start?: string;
  end: string;
  val: number;
  form?: string;
  filed?: string;
  fp?: string;
  accn?: string;
}

export type Facts = Record<string, { units?: Record<string, Fact[]> } | undefined>;

const DAY = 86_400_000;
export const days = (f: Fact) => (f.start ? (Date.parse(f.end) - Date.parse(f.start)) / DAY : 0);
export const isYear = (f: Fact) => days(f) >= 350 && days(f) <= 380;
export const isQuarter = (f: Fact) => days(f) >= 80 && days(f) <= 100;

// Filings count in the shares of their day, prices in today's.
export function inTodaysShares(facts: Facts, splits: Split[]): Facts {
  if (!splits.length) {
    return facts;
  }
  const put = (f: Fact, isPerShare: boolean): Fact => {
    const ratio = splits.filter((s) => s.date > (f.filed ?? '')).reduce((all, s) => all * s.ratio, 1);
    return ratio === 1 ? f : { ...f, val: Number((isPerShare ? f.val / ratio : f.val * ratio).toPrecision(12)) };
  };
  return Object.fromEntries(
    Object.entries(facts).map(([name, concept]) => {
      const units = Object.entries(concept?.units ?? {}).map(([unit, list]) => [
        unit,
        unit === 'shares' || unit === 'USD/shares' ? list.map((f) => put(f, unit !== 'shares')) : list,
      ]);
      return [name, { units: Object.fromEntries(units) as Record<string, Fact[]> }];
    }),
  );
}

// Each period once, as last filed: later filings restate earlier ones.
function latestByPeriod(facts: Fact[]) {
  const map = new Map<string, Fact>();
  for (const f of facts) {
    const key = `${f.start ?? ''}|${f.end}`;
    const had = map.get(key);
    if (!had || (f.filed ?? '') >= (had.filed ?? '')) {
      map.set(key, f);
    }
  }
  return [...map.values()].sort((a, b) => a.end.localeCompare(b.end));
}

// Whichever of `names` has the most recent figure (the earlier name on a tie): companies switch concepts over the
// years (Revenues to RevenueFromContractWithCustomer…). With `filedBy`, only what had been filed by that day.
export function series(facts: Facts, names: string[], unit = 'USD', filedBy?: string): Fact[] {
  let best: Fact[] = [];
  for (const name of names) {
    const list = facts[name]?.units?.[unit];
    if (!list?.length) {
      continue;
    }
    const clean = latestByPeriod(list.filter((f) => Number.isFinite(f.val) && (filedBy === undefined || (f.filed ?? '') <= filedBy)));
    if (!best.length || (clean.at(-1)?.end ?? '') > (best.at(-1)?.end ?? '')) {
      best = clean;
    }
  }
  return best;
}

// The days fiscal years ended on. Some companies (Amazon) also give the twelve months to each quarter's end in their
// quarterly reports, which are as long as a year and aren't one.
export function yearEnds(facts: Facts, names: string[]): string[] {
  const years = names.flatMap((name) => Object.values(facts[name]?.units ?? {}).flat()).filter((f) => isYear(f) && !f.form?.startsWith('10-Q'));
  return [...new Set(years.map((f) => f.end))].sort();
}

export function trailing(list: Fact[]): number | null {
  const years = list.filter(isYear);
  const year = years.at(-1);
  if (!year) {
    return null;
  }
  // Year-to-date figures start the day after the fiscal year ends; a lone quarter ending the same day doesn't.
  const startsAfter = (f: Fact) => {
    const gap = (Date.parse(f.start!) - Date.parse(year.end)) / DAY;
    return gap > 0 && gap < 8;
  };
  const ytd = list.filter((f) => f.start && !isYear(f) && f.end > year.end && startsAfter(f)).at(-1);
  if (!ytd) {
    return year.val;
  }
  const length = days(ytd);
  const before = list.find(
    (f) => Math.abs(days(f) - length) < 8 && Math.abs(Date.parse(f.end) - (Date.parse(ytd.end) - 365 * DAY)) < 8 * DAY,
  );
  return before ? Number((year.val + ytd.val - before.val).toPrecision(12)) : year.val;
}

export const REVENUE = [
  'RevenueFromContractWithCustomerExcludingAssessedTax',
  'Revenues',
  'SalesRevenueNet',
  'RevenueFromContractWithCustomerIncludingAssessedTax',
];
export const NET_INCOME = ['NetIncomeLoss', 'ProfitLoss', 'NetIncomeLossAvailableToCommonStockholdersBasic'];
export const EPS = ['EarningsPerShareDiluted', 'EarningsPerShareBasic'];
export const EQUITY = ['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'];
