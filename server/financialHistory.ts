import type { FigureId, FigurePoint, FinancialHistory } from '../shared/fundamentals.ts';
import { EPS, EQUITY, type Fact, type Facts, NET_INCOME, REVENUE, isQuarter, isYear, series, yearEnds } from './facts.ts';

const DAY = 86_400_000;
// Alpaca knows splits from here on, so what was filed before can't be put in today's shares.
const SPLITS_FROM = '2015-01-01';

interface Source {
  // The names companies have filed it under, any of which may cover only some years.
  names: string[];
  unit?: string;
  // Held on a day rather than earned over a period.
  held?: boolean;
}

const SOURCES: Record<FigureId, Source> = {
  revenue: { names: [...REVENUE, 'RevenuesNetOfInterestExpense', 'SalesRevenueGoodsNet'] },
  grossProfit: { names: ['GrossProfit'] },
  operatingIncome: { names: ['OperatingIncomeLoss'] },
  netIncome: { names: NET_INCOME },
  eps: { names: EPS, unit: 'USD/shares' },
  dividendPerShare: { names: ['CommonStockDividendsPerShareDeclared', 'CommonStockDividendsPerShareCashPaid'], unit: 'USD/shares' },
  operatingCashFlow: { names: ['NetCashProvidedByUsedInOperatingActivities', 'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations'] },
  capex: { names: ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets'] },
  research: { names: ['ResearchAndDevelopmentExpense'] },
  cash: { names: ['CashAndCashEquivalentsAtCarryingValue', 'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents'], held: true },
  equity: { names: EQUITY, held: true },
  shares: { names: ['WeightedAverageNumberOfDilutedSharesOutstanding', 'WeightedAverageNumberOfSharesOutstandingBasic'], unit: 'shares' },
};

const point = (f: Fact, value = f.val): FigurePoint => [f.end, value];
const span = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / DAY;

// Quarters as filed, and those worked out from figures for the year so far, which is all a cash flow statement has.
export function quarterPoints(facts: Fact[], averaged = false): FigurePoint[] {
  const out = new Map(facts.filter(isQuarter).map((f) => [f.end, point(f)]));
  if (averaged) {
    const known = [...out.values()];
    return inOrder([...known, ...lastQuarters(facts, known)]);
  }
  const byStart = new Map<string, Fact[]>();
  for (const f of facts.filter((f) => f.start)) {
    byStart.set(f.start!, [...(byStart.get(f.start!) ?? []), f]);
  }
  for (const sofar of byStart.values()) {
    for (const [i, f] of sofar.entries()) {
      const before = sofar.slice(0, i).find((b) => span(b.end, f.end) >= 80 && span(b.end, f.end) <= 100);
      if (before && !out.has(f.end)) {
        out.set(f.end, point(f, Number((f.val - before.val).toPrecision(12))));
      }
    }
  }
  return inOrder([...out.values()]);
}

// An average can't be taken apart by subtraction: the last quarter is what brings the other three to the year's.
function lastQuarters(facts: Fact[], known: FigurePoint[]): FigurePoint[] {
  return facts.filter(isYear).flatMap((year) => {
    const others = known.filter(([end]) => end > year.start! && end < year.end);
    const isMissing = !known.some(([end]) => Math.abs(span(end, year.end)) < 45);
    const last = 4 * year.val - others.reduce((sum, [, v]) => sum + v, 0);
    // Far from the year's, it is a split that the year was restated for and its quarters weren't.
    return isMissing && others.length === 3 && Math.abs(last / year.val - 1) < 0.25 ? [point(year, last)] : [];
  });
}

const inOrder = (points: FigurePoint[]) => points.sort((a, b) => a[0].localeCompare(b[0]));

// Companies change the name they file a figure under, so what the newest name lacks comes from the others.
function joined(lists: FigurePoint[][]): FigurePoint[] {
  const newestFirst = lists.filter((l) => l.length).sort((a, b) => b[b.length - 1][0].localeCompare(a[a.length - 1][0]));
  return newestFirst.reduce<FigurePoint[]>((all, list) => {
    const missing = list.filter(([end]) => !all.some(([had]) => Math.abs(span(had, end)) < 45));
    return inOrder([...all, ...missing]);
  }, []);
}

// Some file a count in thousands or millions as if it were whole, which its other counts give away.
export function wholeCounts(points: FigurePoint[]): FigurePoint[] {
  const usual = points.map(([, v]) => v).sort((a, b) => a - b)[points.length >> 1];
  return points.map(([end, v]) => {
    const scale = [1e3, 1e6].find((k) => (v * k) / usual > 0.5 && (v * k) / usual < 2) ?? 1;
    return [end, v * scale];
  });
}

export function historyOf(symbol: string, name: string, gaap: Facts): FinancialHistory {
  const ends = new Set(yearEnds(gaap, [...REVENUE, ...NET_INCOME]));
  const figures: FinancialHistory['figures'] = {};
  for (const [id, { names, unit, held }] of Object.entries(SOURCES) as [FigureId, Source][]) {
    const lists = names.map((n) => series(gaap, [n], unit).filter((f) => !unit || (f.filed ?? '') >= SPLITS_FROM));
    const years = joined(lists.map((l) => l.filter((f) => ends.has(f.end) && (held ? !f.start : isYear(f))).map((f) => point(f))));
    const quarters = joined(lists.map((l) => (held ? l.filter((f) => !f.start).map((f) => point(f)) : quarterPoints(l, id === 'shares'))));
    if (years.length || quarters.length) {
      figures[id] = id === 'shares' ? { years: wholeCounts(years), quarters: wholeCounts(quarters) } : { years, quarters };
    }
  }
  return { symbol, name, figures };
}
