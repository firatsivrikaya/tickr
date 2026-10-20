import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { CandlePatterns } from './patterns';

const candle = (open: number, high: number, low: number, close: number): Candle => ({ time: 0, open, high, low, close, volume: 1 });
// Ten ordinary candles with bodies of 1, so a body of 4 is long and one of 0.5 short.
const calm = Array.from({ length: 10 }, () => candle(100, 101.5, 99, 101));

function last(candles: Candle[]) {
  const p = new CandlePatterns(['piercing', 'stars']);
  let hits = p.step(candles[0], true);
  for (const c of candles.slice(1)) {
    hits = p.step(c, true);
  }
  return hits.map((h) => `${h.name} ${h.side}`);
}

describe('candlestick patterns', () => {
  it('finds a piercing line and a dark cloud', () => {
    expect(last([...calm, candle(104, 104.5, 99.5, 100), candle(99, 103.5, 98.5, 103)])).toEqual(['Piercing 1']);
    expect(last([...calm, candle(100, 104.5, 99.5, 104), candle(105, 105.5, 100.5, 101)])).toEqual(['Dark cloud -1']);
  });

  it('previews the forming candle without counting it', () => {
    const p = new CandlePatterns(['piercing']);
    for (const c of [...calm, candle(104, 104.5, 99.5, 100)]) {
      p.step(c, true);
    }
    expect(p.step(candle(99, 103.5, 98.5, 103), false)).toHaveLength(1);
    expect(p.step(candle(99, 100, 98.5, 99.5), false)).toHaveLength(0);
  });
});
