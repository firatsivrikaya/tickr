import { describe, expect, it } from 'vitest';
import { niceStep, timeTicks } from './portfolioChart';

const day = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d);
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

describe('portfolio chart scales', () => {
  it('steps values by 1, 2 or 5 times a power of ten', () => {
    expect(niceStep(23_000, 4)).toBe(5_000);
    expect(niceStep(1_300, 4)).toBe(500);
    expect(niceStep(90, 5)).toBe(20);
    expect(niceStep(0.7, 4)).toBe(0.2);
  });

  it('marks Mondays over a few weeks', () => {
    const { ticks, weeks } = timeTicks(day(2026, 9, 25), day(2026, 10, 25), 300);
    expect(weeks).toBe(true);
    expect(ticks.map((k) => iso(k.t))).toEqual(['2026-09-28', '2026-10-05', '2026-10-12', '2026-10-19']);
  });

  it('marks the first of the month over longer spans, with years as the major ticks', () => {
    const { ticks, weeks } = timeTicks(day(2025, 4, 8), day(2026, 10, 25), 300);
    expect(weeks).toBe(false);
    expect(ticks.map((k) => iso(k.t))).toEqual(['2025-07-01', '2026-01-01', '2026-07-01']);
    expect(ticks.map((k) => k.major)).toEqual([false, true, false]);
  });
});
