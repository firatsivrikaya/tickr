import { describe, expect, it } from 'vitest';
import { rowMultiple, shortVolume } from './footprint';
import { PriceScale } from './scales';

describe('footprint', () => {
  it('writes volumes short enough for a cell', () => {
    expect(shortVolume(0)).toBe('0');
    expect(shortVolume(0.004)).toBe('<.01');
    expect(shortVolume(0.4567)).toBe('0.46');
    expect(shortVolume(12.34)).toBe('12.3');
    expect(shortVolume(512.6)).toBe('513');
    expect(shortVolume(4321)).toBe('4.3K');
    expect(shortVolume(54_321)).toBe('54K');
    expect(shortVolume(2_500_000)).toBe('2.5M');
  });

  it('merges levels into rows at least 13 pixels tall', () => {
    const scale = new PriceScale();
    scale.height = 500;
    scale.min = 100;
    scale.max = 200;
    expect(rowMultiple(1, scale, 150)).toBe(5);
    expect(rowMultiple(0.01, scale, 150)).toBe(500);
    expect(rowMultiple(10, scale, 150)).toBe(1);
  });
});
