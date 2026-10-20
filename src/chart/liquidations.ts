import { periodStart, UTC_CALENDAR, type Interval } from '../data/intervals';
import type { Candle, Liquidation } from '../data/types';
import { withAlpha } from './drawings';
import type { PriceScale, TimeScale } from './scales';
import type { Theme } from './theme';

// Dollars liquidated in a bar on each side, with dollar-weighted price sums to place each side's bubble.
export interface LiquidationBar {
  long: number;
  short: number;
  longPrices: number;
  shortPrices: number;
}

export type Liquidations = Map<number, LiquidationBar>;

export function addLiquidation(bars: Liquidations, l: Liquidation, interval: Interval) {
  const time = periodStart(l.time, interval, UTC_CALENDAR);
  let bar = bars.get(time);
  if (!bar) {
    bar = { long: 0, short: 0, longPrices: 0, shortPrices: 0 };
    bars.set(time, bar);
  }
  const usd = l.price * l.quantity;
  if (l.long) {
    bar.long += usd;
    bar.longPrices += usd * l.price;
  } else {
    bar.short += usd;
    bar.shortPrices += usd * l.price;
  }
}

export function bucketLiquidations(list: readonly Liquidation[], interval: Interval) {
  const bars: Liquidations = new Map();
  for (const l of list) {
    addLiquidation(bars, l, interval);
  }
  return bars;
}

// Area grows with the dollars, so a bubble ten times the size is a hundred times the money.
export const bubbleRadius = (usd: number) => Math.min(14, Math.max(2.5, Math.sqrt(usd) / 30));

// Longs liquidated are forced sells and draw red; shorts liquidated are forced buys and draw green.
export function drawLiquidations(
  ctx: CanvasRenderingContext2D,
  bars: Liquidations,
  candles: readonly Candle[],
  from: number,
  to: number,
  time: TimeScale,
  main: PriceScale,
  theme: Theme,
) {
  for (const long of [true, false]) {
    const color = long ? theme.down : theme.up;
    ctx.fillStyle = withAlpha(color, 0.3);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = from; i <= to; i++) {
      const bar = bars.get(candles[i].time);
      const usd = long ? bar?.long : bar?.short;
      if (!bar || !usd) {
        continue;
      }
      const x = time.x(i);
      const y = main.y((long ? bar.longPrices : bar.shortPrices) / usd);
      const r = bubbleRadius(usd);
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.stroke();
  }
}
