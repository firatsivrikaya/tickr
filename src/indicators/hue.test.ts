import { describe, expect, it } from 'vitest';
import { repeatHue, shiftHue } from './hue';
import { withInstance } from './registry';

describe('repeat copies of an indicator', () => {
  it('turn colours around the wheel, keeping lightness and alpha', () => {
    expect(shiftHue('#ff0000', 120)).toBe('rgba(0, 255, 0, 1)');
    expect(shiftHue('#f00', -120)).toBe('rgba(0, 0, 255, 1)');
    expect(shiftHue('rgba(255, 0, 0, 0.45)', 240)).toBe('rgba(0, 0, 255, 0.45)');
    expect(shiftHue('#ff000080', 120)).toBe('rgba(0, 255, 0, 0.5019607843137255)');
    expect(shiftHue('#808080', 90)).toBe('#808080');
    expect(shiftHue('#ff0000', 360)).toBe('#ff0000');
    expect(shiftHue('blue', 90)).toBe('blue');
  });

  it('get a hue no other copy uses; the first keeps its own colours', () => {
    expect(repeatHue([])).toBeUndefined();
    expect(repeatHue([undefined])).toBe(137.5);
    expect(repeatHue([undefined, 137.5])).toBe(275);
    expect(repeatHue([137.5])).toBe(275);
    const one = withInstance([], { uid: 'a', id: 'script:kama', params: {}, hue: 99 });
    expect(one[0].hue).toBeUndefined();
    const two = withInstance(one, { uid: 'b', id: 'script:kama', params: {} });
    const other = withInstance(two, { uid: 'c', id: 'ema', params: {} });
    expect(other.map((i) => i.hue)).toEqual([undefined, 137.5, undefined]);
  });
});
