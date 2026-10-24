import { describe, expect, it } from 'vitest';
import { merge3 } from './jsonMerge';

const sma = (length: number, extra = {}) => ({ uid: `sma${length}`, id: 'sma', params: { length }, ...extra });

describe('merge3', () => {
  it("takes whichever side changed, and this device's side when both did", () => {
    expect(merge3(1, 1, 2)).toBe(2);
    expect(merge3(1, 3, 1)).toBe(3);
    expect(merge3(1, 3, 2)).toBe(3);
    expect(merge3(1, 2, 2)).toBe(2);
  });

  it('merges objects field by field, removals included', () => {
    const base = { theme: 'dark', volume: true, sidebar: true };
    const local = { theme: 'light', volume: true };
    const server = { theme: 'dark', volume: false, sidebar: true, typeface: 'inter' };
    expect(merge3(base, local, server)).toEqual({ theme: 'light', volume: false, typeface: 'inter' });
  });

  it('merges indicators by uid: one device recolours a line while another hides it', () => {
    const base = { panes: [{ symbol: 'INDEX:NDX', indicators: [sma(50), sma(200)] }] };
    const local = { panes: [{ symbol: 'INDEX:NDX', indicators: [sma(50, { hidden: true }), sma(200)] }] };
    const server = {
      panes: [{ symbol: 'INDEX:NDX', indicators: [sma(50, { styles: [{ color: '#ff6d00' }] }), sma(200)] }],
    };
    expect(merge3(base, local, server)).toEqual({
      panes: [{ symbol: 'INDEX:NDX', indicators: [sma(50, { hidden: true, styles: [{ color: '#ff6d00' }] }), sma(200)] }],
    });
  });

  it('keeps items added on either side and drops ones removed, unless the other side edited them', () => {
    const base = [sma(9), sma(20), sma(50)];
    const local = [sma(9), sma(50, { hidden: true }), sma(100)];
    const server = [sma(9), sma(20), sma(200)];
    expect(merge3(base, local, server)).toEqual([sma(9), sma(200), sma(50, { hidden: true }), sma(100)]);
    expect(merge3([sma(20)], [], [sma(20, { hidden: true })])).toEqual([sma(20, { hidden: true })]);
  });

  it('follows a reordering from either side', () => {
    const base = [sma(9), sma(20), sma(50)];
    expect(merge3(base, [sma(50), sma(9), sma(20)], [sma(9), sma(20, { hidden: true }), sma(50)])).toEqual([
      sma(50),
      sma(9),
      sma(20, { hidden: true }),
    ]);
    expect(merge3(base, [sma(9, { hidden: true }), sma(20), sma(50)], [sma(20), sma(9), sma(50)])).toEqual([
      sma(20),
      sma(9, { hidden: true }),
      sma(50),
    ]);
  });

  it('merges lists without ids item by item while their lengths agree, else keeps this side', () => {
    expect(merge3([1, 2], [1, 3], [4, 2])).toEqual([4, 3]);
    expect(merge3([1, 2], [1, 2, 3], [4, 2])).toEqual([1, 2, 3]);
  });
});
