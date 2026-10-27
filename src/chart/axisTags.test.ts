import { describe, expect, it } from 'vitest';
import { AXIS_TAG_H, COUNTDOWN_H, spreadTags, type AxisTag } from './axisTags';

const tag = (y: number, sub: string | null = null): AxisTag => ({ text: String(y), y, bg: '#000', sub });
const overlap = (a: AxisTag, b: AxisTag) => {
  const span = (t: AxisTag) => [t.y - AXIS_TAG_H / 2, t.y + AXIS_TAG_H / 2 + (t.sub ? COUNTDOWN_H : 0)];
  const [a0, a1] = span(a);
  const [b0, b1] = span(b);
  return a0 < b1 && b0 < a1;
};

describe('spreadTags', () => {
  it('moves a holding tag out from under the last price and its countdown', () => {
    const last = tag(980, '01:27:13');
    const holding = tag(995);
    spreadTags([last, holding], last);
    expect(last.y).toBe(980);
    expect(holding.y).toBe(980 + AXIS_TAG_H + COUNTDOWN_H);
  });

  it('keeps each tag on the side its price lies and stacks several without overlap', () => {
    const last = tag(500, '10:00');
    const above = [tag(495), tag(490)];
    const below = [tag(505), tag(510)];
    const all = [last, ...above, ...below];
    spreadTags(all, last);
    expect(last.y).toBe(500);
    expect(above.every((t) => t.y < 500)).toBe(true);
    expect(below.every((t) => t.y > 500)).toBe(true);
    for (const a of all) {
      for (const b of all) {
        expect(a !== b && overlap(a, b)).toBe(false);
      }
    }
  });

  it('leaves tags that are already apart where they are', () => {
    const last = tag(300, '05:00');
    const far = [tag(100), tag(600)];
    spreadTags([last, ...far], last);
    expect(far.map((t) => t.y)).toEqual([100, 600]);
  });

  it('stacks tags without a last price from the top down', () => {
    const tags = [tag(210), tag(200), tag(205)];
    spreadTags(tags, null);
    expect(tags.map((t) => t.y).sort((a, b) => a - b)).toEqual([200, 200 + AXIS_TAG_H, 200 + 2 * AXIS_TAG_H]);
  });

  it('keeps moved tags inside the plot, so a pile at its edge can overlap but never disappears', () => {
    const last = tag(30, '01:00');
    const above = [tag(20), tag(15)];
    const below = [tag(985), tag(990)];
    spreadTags([last, ...above, ...below], last, 0, 1000);
    for (const t of [...above, ...below]) {
      expect(t.y - AXIS_TAG_H / 2).toBeGreaterThanOrEqual(0);
      expect(t.y + AXIS_TAG_H / 2).toBeLessThanOrEqual(1000);
    }
  });
});
