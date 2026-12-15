import { describe, expect, it } from 'vitest';
import { impliedGreeks } from './blackScholes.ts';

const YEAR = 365 * 86_400_000;

describe('impliedGreeks', () => {
  // At the money for a year at 20%: d1 = 0.1, so the call is 100 × (N(0.1) − N(−0.1)) = 7.9656.
  it('finds the volatility behind a price, and its greeks', () => {
    const call = impliedGreeks(true, 100, 100, YEAR, 7.9656)!;
    expect(call.iv).toBeCloseTo(0.2, 4);
    expect(call.delta).toBeCloseTo(0.5398, 4);
    expect(call.gamma).toBeCloseTo(0.01985, 4);
    expect(call.vega).toBeCloseTo(0.39695, 4);
    expect(call.theta).toBeCloseTo(-3.9695 / 365, 5);
  });

  it('gives a put the same volatility as the call beside it', () => {
    const put = impliedGreeks(false, 100, 110, YEAR, 10 + 4.2920)!;
    const call = impliedGreeks(true, 100, 110, YEAR, 4.2920)!;
    expect(put.iv).toBeCloseTo(call.iv, 5);
    expect(put.delta).toBeCloseTo(call.delta - 1, 5);
  });

  it('has no answer for a price under what exercising pays, or after expiry', () => {
    expect(impliedGreeks(true, 100, 90, YEAR, 9.5)).toBeNull();
    expect(impliedGreeks(true, 100, 100, 0, 1)).toBeNull();
  });
});
