import { describe, expect, it } from 'vitest';
import { tradeBar } from './tradeBar';

const DAY = 86_400_000;
const HOUR = 3_600_000;
const T = 20_000 * DAY;

describe('tradeBar', () => {
  it('keeps the bar a trade falls in', () => {
    const daily = [T, T + DAY, T + 2 * DAY].map((time) => ({ time }));
    expect(tradeBar(daily, 1, T + DAY + 9 * HOUR)).toBe(1);
  });

  it('moves a trade before the open onto that day\'s first bar', () => {
    const hourly = [T + 19 * HOUR, T + 20 * HOUR, T + DAY + 14 * HOUR, T + DAY + 15 * HOUR].map((time) => ({ time }));
    expect(tradeBar(hourly, 1, T + DAY + 9 * HOUR)).toBe(2);
  });

  it('leaves a weekly bar alone, and a day with no bars on the one before', () => {
    const weekly = [T, T + 7 * DAY].map((time) => ({ time }));
    expect(tradeBar(weekly, 0, T + 2 * DAY)).toBe(0);
    const hourly = [T + 20 * HOUR, T + 3 * DAY + 14 * HOUR].map((time) => ({ time }));
    expect(tradeBar(hourly, 0, T + DAY + 9 * HOUR)).toBe(0);
  });
});
