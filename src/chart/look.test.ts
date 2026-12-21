import { describe, expect, it } from 'vitest';
import { defaultLook, parseLook, shownColors, themed } from './look';
import { darkTheme, lightTheme } from './theme';

describe('the chart’s look', () => {
  it('changes nothing until something is picked', () => {
    for (const [name, base] of [['dark', darkTheme], ['light', lightTheme]] as const) {
      const t = themed(name, defaultLook());
      expect(t).toMatchObject(base);
      expect(t.candleUp).toEqual({ body: base.up, border: base.up, wick: base.up });
      expect(t.candleDown).toEqual({ body: base.down, border: base.down, wick: base.down });
      expect([t.barUp, t.barDown, t.vertGrid, t.horzGrid]).toEqual([base.up, base.down, base.grid, base.grid]);
    }
  });

  it('keeps each theme’s colors apart, and gains and losses out of the candles’ colors', () => {
    const look = defaultLook();
    look.colors.light = { bodyUp: '#ffffff', bodyDown: '#000000' };
    expect(themed('dark', look)).toEqual(themed('dark', defaultLook()));
    const t = themed('light', look);
    expect([t.up, t.down]).toEqual([lightTheme.up, lightTheme.down]);
    expect(t.candleUp).toEqual({ body: '#ffffff', border: lightTheme.text, wick: lightTheme.text });
    expect(t.barUp).toBe(lightTheme.text);
  });

  it('lets borders and wicks follow the body until they have colors of their own', () => {
    const look = defaultLook();
    look.colors.dark = { bodyUp: '#3366ff', wickUp: '#cccccc' };
    expect(themed('dark', look).candleUp).toEqual({ body: '#3366ff', border: '#3366ff', wick: '#cccccc' });
  });

  it('reads on a background of the other theme’s tone', () => {
    const look = defaultLook();
    look.colors.dark = { background: '#fdf6e3' };
    expect(themed('dark', look)).toMatchObject({ background: '#fdf6e3', text: lightTheme.text, grid: lightTheme.grid });
  });

  it('gives every picker an opaque color', () => {
    for (const color of Object.values(shownColors('dark', defaultLook()))) {
      expect(color).toMatch(/^#[\da-f]{6}$/);
    }
  });

  it('drops what isn’t a look from storage and keeps the rest', () => {
    for (const bad of [undefined, null, 'x', 3, [], { colors: 7 }]) {
      expect(parseLook(bad)).toEqual(defaultLook());
    }
    expect(parseLook({ colors: { dark: { bodyUp: '#ABCDEF', bodyDown: 'red', nope: '#000000' } }, vertGrid: false, crosshair: 'wavy' })).toEqual({
      ...defaultLook(),
      colors: { dark: { bodyUp: '#ABCDEF' }, light: {} },
      vertGrid: false,
    });
  });
});
