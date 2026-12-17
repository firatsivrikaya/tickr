import type { SeasonalYear } from './seasonals';

export const MONTH_STARTS = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365];
const FEB_29 = 59;
const MATCH_DAYS = 60;
const MIN_MATCH_DAYS = 20;
const CLOSED_DAYS = 5;

// Days of a 365-day year; `until` is the first day after the period.
export interface Span {
  from: number;
  until: number;
}

export interface SpanStats {
  returns: { year: number; change: number }[];
  up: number;
  average: number;
  best: { year: number; change: number };
  worst: { year: number; change: number };
}

const isLeap = (year: number) => year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
const dayIn = (year: number, day: number) => (isLeap(year) && day >= FEB_29 ? day + 1 : day);

// The year's change as of a day, carried over days the market was closed; 0 before its first.
export function changeAt(y: SeasonalYear, day: number) {
  let lo = 0;
  let hi = y.points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (y.points[mid][0] <= day) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo ? y.points[lo - 1][1] : 0;
}

// Null where the year's history starts after the period does or ends before the period does.
export function spanReturn(y: SeasonalYear, { from, until }: Span): number | null {
  const first = y.points[0];
  const last = y.points.at(-1);
  const start = dayIn(y.year, from);
  const end = dayIn(y.year, until) - 1;
  if (!first || !last || last[0] < end - CLOSED_DAYS || first[0] > start + CLOSED_DAYS || (y.partial && first[0] >= start)) {
    return null;
  }
  return (1 + changeAt(y, end)) / (1 + changeAt(y, start - 1)) - 1;
}

export function spanStats(years: SeasonalYear[], span: Span): SpanStats | null {
  const returns = years.flatMap((y) => {
    const change = spanReturn(y, span);
    return change === null ? [] : [{ year: y.year, change }];
  });
  if (!returns.length) {
    return null;
  }
  return {
    returns,
    up: returns.filter((r) => r.change > 0).length,
    average: returns.reduce((a, r) => a + r.change, 0) / returns.length,
    best: returns.reduce((a, r) => (r.change > a.change ? r : a)),
    worst: returns.reduce((a, r) => (r.change < a.change ? r : a)),
  };
}

// The mean change by each day, over the years that ran from start to end.
export function averageYear(years: SeasonalYear[]): [day: number, change: number][] {
  const whole = years.filter((y) => spanReturn(y, { from: 0, until: 365 }) !== null);
  if (!whole.length) {
    return [];
  }
  return Array.from({ length: 365 }, (_, day) => [day, whole.reduce((a, y) => a + changeAt(y, dayIn(y.year, day)), 0) / whole.length]);
}

function correlation(a: number[], b: number[]) {
  const mean = (xs: number[]) => xs.reduce((s, x) => s + x, 0) / xs.length;
  const [ma, mb] = [mean(a), mean(b)];
  let [ab, aa, bb] = [0, 0, 0];
  for (let i = 0; i < a.length; i++) {
    ab += (a[i] - ma) * (b[i] - mb);
    aa += (a[i] - ma) ** 2;
    bb += (b[i] - mb) ** 2;
  }
  return aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : NaN;
}

// The past year whose path over the same dates looked most like the latest year's last 60 trading days.
export function closestYear(past: SeasonalYear[], latest: SeasonalYear): { year: number; correlation: number } | null {
  const recent = latest.points.slice(-MATCH_DAYS);
  if (recent.length < MIN_MATCH_DAYS) {
    return null;
  }
  const path = recent.map(([, v]) => v);
  let best: { year: number; correlation: number } | null = null;
  for (const y of past) {
    if (!y.points.length || y.points[0][0] > recent[0][0] || y.points.at(-1)![0] < recent.at(-1)![0] - CLOSED_DAYS) {
      continue;
    }
    const r = correlation(path, recent.map(([day]) => changeAt(y, day)));
    if (r > (best?.correlation ?? 0)) {
      best = { year: y.year, correlation: r };
    }
  }
  return best;
}
