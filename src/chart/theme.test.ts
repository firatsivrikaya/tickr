import { describe, expect, it } from 'vitest';
import { darkTheme, lightTheme, textOn } from './theme';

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
