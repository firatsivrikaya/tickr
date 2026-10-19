import { describe, expect, it } from 'vitest';
import { matchScore } from './commandPalette';

describe('matchScore', () => {
  it('matches words in any order and letters in order', () => {
    expect(matchScore('ema', 'Add indicator: EMA')).not.toBeNull();
    expect(matchScore('ind ema', 'Add indicator: EMA')).not.toBeNull();
    expect(matchScore('rsi', 'Add indicator: EMA')).toBeNull();
    expect(matchScore('fbr', 'Draw: Fibonacci retracement')).not.toBeNull();
    expect(matchScore('rsi', 'Draw: Long position')).toBeNull();
  });

  it('ranks whole words above scattered letters', () => {
    const word = matchScore('ema', 'Add indicator: EMA')!;
    const scattered = matchScore('ema', 'Draw: Element map')!;
    expect(word).toBeGreaterThan(scattered);
    expect(matchScore('4h', 'Interval: 4 hours 4h')!).toBeGreaterThan(matchScore('4h', 'Interval: 4 hours')!);
  });

  it('lets everything through an empty query', () => {
    expect(matchScore('  ', 'anything')).toBe(0);
  });
});
