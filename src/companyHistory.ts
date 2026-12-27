import type { FigureId, FigurePoint, FinancialHistory } from '../shared/fundamentals';
import type { Split } from './data/types';

const DAY = 86_400_000;
// Alpaca knows splits from here on, so what was filed before can't be put in today's shares.
const SPLITS_FROM = '2015-01-01';
const SAME_PERIOD = 10 * DAY;

export type Span = 'year' | 'ttm' | 'quarter';
export type Point = [time: number, value: number];
type Read = (figure: FigureId) => Point[];
export type Unit = 'dollars' | 'perShare' | 'percent' | 'count';

export interface Metric {
  id: string;
  label: string;
  unit: Unit;
  read(of: Read): Point[];
}

const near = (points: Point[], t: number) => points.find(([at]) => Math.abs(at - t) < SAME_PERIOD)?.[1];

function together(a: Point[], b: Point[], by: (a: number, b: number) => number): Point[] {
  return a.flatMap(([t, v]): Point[] => {
    const other = near(b, t);
    return other === undefined ? [] : [[t, by(v, other)]];
  });
}

const figure = (id: FigureId, label: string, unit: Unit): Metric => ({ id, label, unit, read: (of) => of(id) });
const share = (id: string, label: string, part: FigureId): Metric => ({
  id,
  label,
  unit: 'percent',
  read: (of) => together(of(part), of('revenue').filter(([, v]) => v > 0), (a, b) => (a / b) * 100),
});

export const METRICS: Metric[] = [
  figure('revenue', 'Revenue', 'dollars'),
  figure('grossProfit', 'Gross profit', 'dollars'),
  figure('operatingIncome', 'Operating income', 'dollars'),
  figure('netIncome', 'Net income', 'dollars'),
  figure('eps', 'Earnings per share', 'perShare'),
  figure('operatingCashFlow', 'Operating cash flow', 'dollars'),
  { id: 'freeCashFlow', label: 'Free cash flow', unit: 'dollars', read: (of) => together(of('operatingCashFlow'), of('capex'), (a, b) => a - b) },
  figure('research', 'Research and development', 'dollars'),
  figure('dividendPerShare', 'Dividends per share', 'perShare'),
  share('grossMargin', 'Gross margin', 'grossProfit'),
  share('operatingMargin', 'Operating margin', 'operatingIncome'),
  share('netMargin', 'Net margin', 'netIncome'),
  figure('cash', 'Cash', 'dollars'),
  figure('equity', 'Equity', 'dollars'),
  figure('shares', 'Shares, diluted', 'count'),
];

const PER_SHARE = new Set<FigureId>(['eps', 'dividendPerShare']);
// Not earned over a period, so four quarters don't add up.
const HELD = new Set<FigureId>(['cash', 'equity', 'shares']);

function inTodaysShares(id: FigureId, points: FigurePoint[], splits: Split[]): FigurePoint[] {
  if (!PER_SHARE.has(id) && id !== 'shares') {
    return points;
  }
  return points
    .filter(([, , filed]) => filed >= SPLITS_FROM)
    .map(([end, value, filed]) => {
      const ratio = splits.filter((s) => s.date > filed).reduce((all, s) => all * s.ratio, 1);
      return [end, PER_SHARE.has(id) ? value / ratio : value * ratio, filed];
    });
}

export function lastFour(quarters: Point[]): Point[] {
  return quarters.flatMap(([t], i): Point[] => {
    const four = quarters.slice(i - 3, i + 1);
    const isYear = i >= 3 && t - four[0][0] > 250 * DAY && t - four[0][0] < 295 * DAY;
    return isYear ? [[t, four.reduce((sum, [, v]) => sum + v, 0)]] : [];
  });
}

export function pointsOf(history: FinancialHistory, metric: Metric, span: Span, splits: Split[] = []): Point[] {
  return metric.read((id) => {
    const own = history.figures[id];
    const points = inTodaysShares(id, (span === 'year' ? own?.years : own?.quarters) ?? [], splits).map(([end, v]): Point => [Date.parse(end), v]);
    return span === 'ttm' && !HELD.has(id) ? lastFour(points) : points;
  });
}

export const since = (points: Point[], from: number) => points.filter(([t]) => t >= from);

// Growth from where every company has figures, so that all lines start at nothing. A loss has no growth to speak of.
export function growthOf(all: Point[][]): Point[][] {
  const start = Math.max(...all.filter((p) => p.length).map((p) => p[0][0]));
  return all.map((points) => {
    const own = points.filter(([t]) => t >= start - 45 * DAY);
    const base = own[0]?.[1] ?? 0;
    return base > 0 ? own.map(([t, v]): Point => [t, (v / base - 1) * 100]) : [];
  });
}

// How much it grew a year on average, between the first and the last. None from or to a loss, or within a year.
export function yearlyGrowth(points: Point[]): number | null {
  if (points.length < 2) {
    return null;
  }
  const [[from, a], [to, b]] = [points[0], points[points.length - 1]];
  const years = (to - from) / (365.25 * DAY);
  return a > 0 && b > 0 && years > 0.9 ? ((b / a) ** (1 / years) - 1) * 100 : null;
}
