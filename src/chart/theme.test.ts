import { describe, expect, it } from 'vitest';
import { darkTheme, legible, lightTheme, textOn } from './theme';

describe('tag text', () => {
  it('is dark on light tags and white on the rest, so every tag stays readable', () => {
    expect(textOn(darkTheme.holding)).toBe('#131722');
    expect(textOn(lightTheme.holding)).toBe('#131722');
    const { up, down, preMarket, postMarket, overnight, alert } = darkTheme;
    for (const bg of [up, down, preMarket, postMarket, overnight, alert]) {
      expect(textOn(bg), bg).toBe('#fff');
    }
    expect(textOn('rgba(0, 0, 0, 0.5)')).toBe('#fff');
  });
});

describe('a drawing color on a theme', () => {
  const PRESETS = ['#4c8dff', '#26b67f', '#ef4f5f', '#f0b429', '#a78bfa', '#3fb6c6', '#e8833a', '#8a93a3'];
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);

  it('is left alone where it already reads against the chart', () => {
    for (const color of PRESETS) {
      expect(legible(color, darkTheme), color).toBe(color);
    }
    for (const color of ['#4c8dff', '#26b67f', '#ef4f5f', '#a78bfa', '#e8833a', '#8a93a3']) {
      expect(legible(color, lightTheme), color).toBe(color);
    }
    expect(legible('rgba(1, 2, 3, 0.5)', lightTheme)).toBe('rgba(1, 2, 3, 0.5)');
  });

  it('turns white to black on the light theme and black to white on the dark one', () => {
    expect(legible('#ffffff', lightTheme)).toBe(lightTheme.text);
    expect(legible('#000000', darkTheme)).toBe(darkTheme.text);
    expect(legible('#ffffff', darkTheme)).toBe('#ffffff');
  });

  it('darkens a pale color on the light theme until it reads, keeping it vivid', () => {
    for (const color of [...PRESETS, '#f0e442']) {
      const shown = legible(color, lightTheme);
      expect(contrast(shown, lightTheme.background), color).toBeGreaterThanOrEqual(2.5);
    }
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(legible('#f0b429', lightTheme).slice(i, i + 2), 16));
    expect(r > g && g > b).toBe(true);
    expect(r - b).toBeGreaterThanOrEqual(0xf0 - 0x29);
  });
});
