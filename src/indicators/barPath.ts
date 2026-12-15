import type { Candle } from '../data/types.ts';

// As TradingView assumes without intrabar data: open to the nearer extreme, then the other, then the close.
export const barPath = (b: Candle) =>
  b.high - b.open <= b.open - b.low ? [b.open, b.high, b.low, b.close] : [b.open, b.low, b.high, b.close];
