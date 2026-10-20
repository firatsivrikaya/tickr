import { describe, expect, it } from 'vitest';
import { bubbleRadius, bucketLiquidations } from './liquidations';

const T0 = Date.UTC(2026, 9, 20, 12, 0);

describe('bucketLiquidations', () => {
  it('sums dollars per bar and side, placing each side at its dollar-weighted price', () => {
    const bars = bucketLiquidations(
      [
        { time: T0 + 1000, price: 100, quantity: 1, long: true },
        { time: T0 + 2000, price: 110, quantity: 3, long: true },
        { time: T0 + 3000, price: 120, quantity: 1, long: false },
        { time: T0 + 61_000, price: 90, quantity: 2, long: true },
      ],
      '1m',
    );
    const first = bars.get(T0)!;
    expect(first.long).toBe(430);
    expect(first.longPrices / first.long).toBeCloseTo((100 * 100 + 330 * 110) / 430);
    expect(first.short).toBe(120);
    expect(first.shortPrices / first.short).toBe(120);
    expect(bars.get(T0 + 60_000)!.long).toBe(180);
    expect(bucketLiquidations([0, 1].map((k) => ({ time: T0 + k * 61_000, price: 1, quantity: 1, long: true })), '1h').size).toBe(1);
  });

  it('sizes bubbles by area, within bounds', () => {
    expect(bubbleRadius(1)).toBe(2.5);
    expect(bubbleRadius(90_000)).toBe(10);
    expect(bubbleRadius(1e9)).toBe(14);
  });
});
