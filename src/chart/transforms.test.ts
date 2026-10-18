import { describe, expect, it } from 'vitest';
import { heikinAshi } from './transforms';

describe('heikinAshi', () => {
  it('averages the bar for close and the previous HA body for open', () => {
    const first = heikinAshi({ time: 0, open: 10, high: 14, low: 8, close: 12, volume: 1 }, undefined);
    expect(first).toEqual({ time: 0, open: 11, high: 14, low: 8, close: 11, volume: 1 });
    const second = heikinAshi({ time: 1, open: 12, high: 13, low: 11.5, close: 12.5, volume: 2 }, first);
    expect(second.open).toBe(11);
    expect(second.close).toBe(12.25);
    expect(second.low).toBe(11);
    expect(second.high).toBe(13);
  });
});
