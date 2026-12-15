import { describe, expect, it } from 'vitest';
import { TENORS } from '../../shared/yields';
import { monthsBefore, tenorAt, yieldTicks } from './yieldCurve';

describe('monthsBefore', () => {
  it('keeps the day of the month, or takes the last of a shorter one', () => {
    expect(monthsBefore('2026-12-15', 1)).toBe('2026-11-15');
    expect(monthsBefore('2026-01-15', 12)).toBe('2025-01-15');
    expect(monthsBefore('2026-03-31', 1)).toBe('2026-02-28');
    expect(monthsBefore('2024-03-31', 1)).toBe('2024-02-29');
  });
});

describe('yieldTicks', () => {
  it('covers the curves with a few round steps, below zero and when flat', () => {
    expect(yieldTicks(4.29, 5.28)).toEqual([4.25, 4.5, 4.75, 5, 5.25, 5.5]);
    expect(yieldTicks(0, 0).length).toBeGreaterThan(1);
    expect(yieldTicks(-0.05, 0.3)[0]).toBeLessThanOrEqual(-0.05);
  });
});

describe('tenorAt', () => {
  it('runs from the shortest to the longest either way', () => {
    for (const even of [true, false]) {
      const all = TENORS.map((_, i) => tenorAt(i, even));
      expect([all[0], all.at(-1)]).toEqual([0, 1]);
      expect(all).toEqual([...all].sort((a, b) => a - b));
    }
  });
});
