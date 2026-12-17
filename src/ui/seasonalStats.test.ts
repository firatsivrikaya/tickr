import { describe, expect, it } from 'vitest';
import type { SeasonalYear } from './seasonals';
import { averageYear, changeAt, closestYear, MONTH_STARTS, spanReturn, spanStats } from './seasonalStats';

const whole = (year: number, change: (day: number) => number): SeasonalYear => ({
  year,
  points: Array.from({ length: year % 4 === 0 ? 366 : 365 }, (_, d) => [d, change(d)]),
});

describe('seasonal statistics', () => {
  it('carries the last close over days the market was closed', () => {
    const y: SeasonalYear = { year: 2025, points: [[1, 0.1], [4, 0.2]] };
    expect([0, 1, 3, 4, 300].map((d) => changeAt(y, d))).toEqual([0, 0.1, 0.1, 0.2, 0.2]);
  });

  it('measures a period from the close before it to its last close', () => {
    const y = whole(2025, (d) => (d < 31 ? 0.25 : d < 59 ? 0.5 : 1));
    expect(spanReturn(y, { from: 0, until: 31 })).toBeCloseTo(0.25);
    expect(spanReturn(y, { from: 31, until: 59 })).toBeCloseTo(1.5 / 1.25 - 1);
    expect(spanReturn(y, { from: 59, until: 365 })).toBeCloseTo(2 / 1.5 - 1);
  });

  it('counts February 29 in February', () => {
    const y = whole(2024, (d) => (d === 59 ? 0.5 : d > 59 ? 0.8 : 0));
    expect(spanReturn(y, { from: MONTH_STARTS[1], until: MONTH_STARTS[2] })).toBeCloseTo(0.5);
    expect(spanReturn(y, { from: MONTH_STARTS[2], until: MONTH_STARTS[3] })).toBeCloseTo(1.8 / 1.5 - 1);
  });

  it('leaves out a year that hasn’t reached the end of the period, or started after it began', () => {
    const now: SeasonalYear = { year: 2026, points: whole(2026, () => 0.1).points.slice(0, 100) };
    expect(spanReturn(now, { from: 59, until: 90 })).toBeCloseTo(0);
    expect(spanReturn(now, { from: 90, until: 120 })).toBeNull();
    const listed: SeasonalYear = { year: 2020, partial: true, points: whole(2020, () => 0).points.slice(200) };
    expect(spanReturn(listed, { from: 31, until: 59 })).toBeNull();
    expect(spanReturn(listed, { from: 243, until: 273 })).toBeCloseTo(0);
  });

  it('counts the years a period rose, with its average, best and worst', () => {
    const s = spanStats([whole(2021, () => 0.1), whole(2022, () => -0.2), whole(2023, () => 0.4)], { from: 0, until: 31 })!;
    expect([s.up, s.returns.length, s.best.year, s.worst.year]).toEqual([2, 3, 2023, 2022]);
    expect(s.average).toBeCloseTo(0.1);
    expect(spanStats([], { from: 0, until: 31 })).toBeNull();
  });

  it('averages only full years', () => {
    const part: SeasonalYear = { year: 2026, points: [[0, 9], [1, 9]] };
    const line = averageYear([whole(2021, () => 0.1), whole(2022, () => 0.3), part]);
    expect(line).toHaveLength(365);
    expect(line[100][1]).toBeCloseTo(0.2);
    expect(averageYear([part])).toEqual([]);
  });

  it('finds the past year that moved most like the latest one', () => {
    const wave = (d: number) => Math.sin(d / 9);
    const latest: SeasonalYear = { year: 2026, points: whole(2026, wave).points.slice(0, 200) };
    const past = [whole(2021, (d) => -wave(d)), whole(2022, (d) => 3 * wave(d)), whole(2023, (d) => d / 365)];
    const found = closestYear(past, latest)!;
    expect(found.year).toBe(2022);
    expect(found.correlation).toBeCloseTo(1);
    expect(closestYear(past, { year: 2026, points: latest.points.slice(0, 5) })).toBeNull();
  });
});
