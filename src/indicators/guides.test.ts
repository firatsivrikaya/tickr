import { describe, expect, it } from 'vitest';
import { guidesOf, indicatorById } from './registry';

describe('guidesOf', () => {
  it("lists an indicator's levels and then its midline, as TradingView draws RSI", () => {
    const rsi = indicatorById('rsi')!;
    expect(guidesOf(rsi).map((g) => [g.value, g.mid])).toEqual([
      [30, false],
      [70, false],
      [50, true],
    ]);
    expect(rsi.zone).toEqual({ band: 'rgba(126, 87, 194, 0.1)', gradient: true });
    expect(indicatorById('stoch')!.zone?.gradient).toBeUndefined();
  });

  it("applies the user's value, colour and visibility to each line", () => {
    const rsi = indicatorById('rsi')!;
    const inst = { uid: 'r', id: 'rsi', params: {}, levels: [{ hidden: true }, { value: 80, color: '#ff0000' }] };
    const [lower, upper, mid] = guidesOf(rsi, inst);
    expect(lower).toMatchObject({ value: 30, hidden: true, color: null });
    expect(upper).toMatchObject({ value: 80, hidden: false, color: '#ff0000' });
    expect(mid).toMatchObject({ value: 50, hidden: false });
  });
});
