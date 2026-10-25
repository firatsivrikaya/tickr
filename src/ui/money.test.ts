import { describe, expect, it } from 'vitest';
import { parseDecimal } from './money';

describe('parseDecimal', () => {
  it('reads a comma or a dot as the decimal separator, and thousands when both appear', () => {
    expect(parseDecimal('212,71')).toBe(212.71);
    expect(parseDecimal(' 212.71 ')).toBe(212.71);
    expect(parseDecimal('1.234,56')).toBe(1234.56);
    expect(parseDecimal('1,234.56')).toBe(1234.56);
    expect(parseDecimal('1 234,5')).toBe(1234.5);
    expect(parseDecimal('1.234.567')).toBe(1234567);
    expect(parseDecimal(',5')).toBe(0.5);
    expect(parseDecimal('5')).toBe(5);
  });

  it('gives NaN for what isn’t a number', () => {
    for (const bad of ['', 'abc', '12a', '-5', '1,2,3.4.5', '$212']) {
      expect(parseDecimal(bad)).toBeNaN();
    }
  });
});
