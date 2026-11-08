import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { seasonalYears, yearsIn } from './seasonals';

const day = (iso: string, close: number): Candle => ({ time: Date.parse(iso), open: close, high: close, low: close, close, volume: 1 });

describe('seasonals', () => {
  it('measures each year from the previous year’s last close', () => {
    const years = seasonalYears([
      day('2024-12-30T00:00:00Z', 90),
      day('2024-12-31T00:00:00Z', 100),
      day('2025-01-01T00:00:00Z', 110),
      day('2025-03-01T00:00:00Z', 80),
      day('2025-12-31T00:00:00Z', 120),
      day('2026-01-02T00:00:00Z', 60),
    ]);
    expect(years.map((y) => y.year)).toEqual([2024, 2025, 2026]);
    expect(years[0].points).toEqual([
      [364, 0],
      [365, 100 / 90 - 1],
    ]);
    expect(years[1].points.map(([d, v]) => [d, Number(v.toFixed(4))])).toEqual([
      [0, 0.1],
      [59, -0.2],
      [364, 0.2],
    ]);
    expect(years[2].points).toEqual([[1, -0.5]]);
  });

  it('places a stock’s day, stamped at midnight New York time, on its own date', () => {
    const [y] = seasonalYears([day('2026-01-02T05:00:00Z', 10), day('2026-01-05T05:00:00Z', 11)]);
    expect(y.points.map(([d]) => d)).toEqual([1, 4]);
  });

  it('keeps the latest eight years, or the latest eight of one part of the US election cycle', () => {
    const years = Array.from({ length: 40 }, (_, i) => ({ year: 1987 + i, points: [] }));
    expect(yearsIn(years, 'all').map((y) => y.year)).toEqual([2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026]);
    expect(yearsIn(years, 'election').map((y) => y.year)).toEqual([1996, 2000, 2004, 2008, 2012, 2016, 2020, 2024]);
    expect(yearsIn(years, 'midterm').map((y) => y.year)).toEqual([1998, 2002, 2006, 2010, 2014, 2018, 2022, 2026]);
    expect(yearsIn(years, 'post').at(-1)?.year).toBe(2025);
    expect(yearsIn(years, 'pre').at(-1)?.year).toBe(2023);
    expect(yearsIn(years.slice(-2), 'election')).toEqual([]);
  });
});
