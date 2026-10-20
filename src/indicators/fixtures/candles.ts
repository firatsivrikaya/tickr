import type { Candle } from '../../data/types';

// The fixtures' rows as candles: time, OHLC, volume and the taker-bought part of it (null where unknown).
export const fixtureCandles = (fx: { rows: (number | null)[][] }): Candle[] =>
  fx.rows.map(([time, open, high, low, close, volume, buyVolume]) => ({
    time: time!,
    open: open!,
    high: high!,
    low: low!,
    close: close!,
    volume: volume!,
    ...(buyVolume === null || buyVolume === undefined ? {} : { buyVolume }),
  }));
