import { describe, expect, it } from 'vitest';
import { toHex } from './indicatorSettings';

describe('toHex', () => {
  it('normalizes the color formats used by indicator defaults', () => {
    expect(toHex('#AbC')).toBe('#aabbcc');
    expect(toHex('#26B67F')).toBe('#26b67f');
    expect(toHex('rgba(91, 141, 239, 0.45)')).toBe('#5b8def');
    expect(toHex('rgb(0,0,0)')).toBe('#000000');
  });
});
