import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FormingBar } from './formingBar';
import type { Candle } from './types';

const bar = (close: number, volume = 10): Candle => ({ time: 60_000, open: 100, high: 101, low: 99, close, volume });

describe('FormingBar', () => {
  let seen: Candle[];
  let forming: FormingBar;

  beforeEach(() => {
    vi.useFakeTimers();
    seen = [];
    forming = new FormingBar((c) => seen.push(c));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('passes the exchange’s bar on at once', () => {
    forming.push(bar(100), 119_999, 500, false);
    expect(seen).toEqual([bar(100)]);
  });

  it('moves the close and stretches the range with trades since the push, many trades as one update', () => {
    forming.push(bar(100), 119_999, 500, false);
    forming.trade(102, 70_010, 510);
    forming.trade(98, 70_020, 511);
    forming.trade(100.5, 70_030, 512);
    expect(seen).toHaveLength(1);
    vi.advanceTimersByTime(100);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual({ ...bar(100.5), high: 102, low: 98 });
  });

  it('ignores trades the push already counted', () => {
    forming.push(bar(100), 119_999, 500, false);
    forming.trade(105, 69_990, 499);
    vi.advanceTimersByTime(100);
    expect(seen).toEqual([bar(100)]);
  });

  it('lets the next push replace what trades built, and drops the update still waiting', () => {
    forming.push(bar(100), 119_999, 500, false);
    forming.trade(102, 70_010, 510);
    forming.push(bar(101, 12), 119_999, 520, false);
    vi.advanceTimersByTime(100);
    expect(seen).toEqual([bar(100), bar(101, 12)]);
  });

  it('keeps a trade newer than a push that arrives after it', () => {
    forming.push(bar(100), 119_999, 500, false);
    forming.trade(102, 72_010, 521);
    forming.push(bar(101, 12), 119_999, 520, false);
    expect(seen.at(-1)).toEqual({ ...bar(102, 12), high: 102 });
  });

  it('starts the next bar from the first trades after this one settled', () => {
    forming.push(bar(100), 119_999, 500, true);
    forming.trade(103, 120_000, 530);
    forming.trade(104, 120_050, 531);
    vi.advanceTimersByTime(100);
    expect(seen.at(-1)).toEqual({ time: 120_000, open: 103, high: 104, low: 103, close: 104, volume: 0 });
  });

  it('holds the next bar back until this one’s settled push, which the chart must see first', () => {
    forming.push(bar(100), 119_999, 500, false);
    forming.trade(103, 120_000, 530);
    vi.advanceTimersByTime(100);
    expect(seen).toEqual([bar(100)]);
    forming.push(bar(101, 12), 119_999, 529, true);
    expect(seen.slice(1)).toEqual([bar(101, 12), { time: 120_000, open: 103, high: 103, low: 103, close: 103, volume: 0 }]);
  });

  it('gives way to the exchange’s own next bar', () => {
    forming.push(bar(100), 119_999, 500, true);
    forming.trade(103, 120_000, 530);
    const own = { time: 120_000, open: 103, high: 103, low: 103, close: 103, volume: 2 };
    forming.push(own, 179_999, 530, false);
    vi.advanceTimersByTime(100);
    expect(seen.at(-1)).toEqual(own);
  });

  it('sends nothing after it is cancelled', () => {
    forming.push(bar(100), 119_999, 500, false);
    forming.trade(102, 70_010, 510);
    forming.cancel();
    vi.advanceTimersByTime(100);
    expect(seen).toHaveLength(1);
  });
});
