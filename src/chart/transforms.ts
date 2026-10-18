import type { Candle } from '../data/types';

export function heikinAshi(c: Candle, prev: Candle | undefined): Candle {
  const close = (c.open + c.high + c.low + c.close) / 4;
  const open = prev ? (prev.open + prev.close) / 2 : (c.open + c.close) / 2;
  return {
    time: c.time,
    open,
    high: Math.max(c.high, open, close),
    low: Math.min(c.low, open, close),
    close,
    volume: c.volume,
  };
}
