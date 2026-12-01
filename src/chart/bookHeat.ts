import { periodStart, UTC_CALENDAR, type Interval } from '../data/intervals';
import type { Candle, OrderBook } from '../data/types';
import { withAlpha } from './drawings';
import type { PriceScale, TimeScale } from './scales';

export interface HeatColumn {
  sums: Map<number, number>;
  samples: number;
}

export interface BookHeat {
  step: number;
  columns: Map<number, HeatColumn>;
  latest: Map<number, number>;
  // A high percentile rather than the largest row, so one giant order doesn't wash out the rest; set once per sample,
  // so colours hold still while the chart pans.
  scale: number;
}

const MAX_COLUMNS = 2000;
const BANDS = 6;
const COLOR = '#f0b429';

export const newBookHeat = (): BookHeat => ({ step: 0, columns: new Map(), latest: new Map(), scale: 0 });

const SCALE_PERCENTILE = 0.95;

export function heatStep(price: number) {
  const target = price * 1e-4;
  const power = 10 ** Math.floor(Math.log10(target));
  const n = target / power;
  return (n >= 5 ? 5 : n >= 2 ? 2 : 1) * power;
}

export function addBookSample(heat: BookHeat, book: OrderBook, interval: Interval) {
  const bid = Math.max(...book.bids.keys());
  const ask = Math.min(...book.asks.keys());
  if (!Number.isFinite(bid) || !Number.isFinite(ask)) {
    return;
  }
  if (!heat.step) {
    heat.step = heatStep((bid + ask) / 2);
  }
  const rows = new Map<number, number>();
  for (const side of [book.bids, book.asks]) {
    for (const [price, size] of side) {
      const row = Math.round(price / heat.step);
      rows.set(row, (rows.get(row) ?? 0) + size);
    }
  }
  heat.latest = rows;
  const sizes = [...rows.values()].sort((a, b) => a - b);
  heat.scale = sizes[Math.floor((sizes.length - 1) * SCALE_PERCENTILE)] ?? 0;
  const time = periodStart(book.time, interval, UTC_CALENDAR);
  let column = heat.columns.get(time);
  if (!column) {
    column = { sums: new Map(), samples: 0 };
    heat.columns.set(time, column);
    if (heat.columns.size > MAX_COLUMNS) {
      heat.columns.delete(heat.columns.keys().next().value!);
    }
  }
  for (const [row, size] of rows) {
    column.sums.set(row, (column.sums.get(row) ?? 0) + size);
  }
  column.samples++;
}

const bandPaths: Path2D[] = [];

export function drawBookHeat(
  ctx: CanvasRenderingContext2D,
  heat: BookHeat,
  candles: readonly Candle[],
  from: number,
  to: number,
  time: TimeScale,
  main: PriceScale,
  right: number,
) {
  if (!heat.step || candles.length === 0) {
    return;
  }
  const max = heat.scale;
  if (!(max > 0)) {
    return;
  }
  for (let b = 0; b < BANDS; b++) {
    bandPaths[b] = new Path2D();
  }
  const half = time.barSpacing / 2;
  const rowTop = (row: number) => main.y((row + 0.5) * heat.step);
  const add = (row: number, size: number, left: number, width: number) => {
    const band = Math.min(BANDS - 1, Math.floor(Math.sqrt(Math.min(1, size / max)) * BANDS));
    if (band === 0 && size / max < 0.01) {
      return;
    }
    const top = rowTop(row);
    bandPaths[band].rect(left, top, width, rowTop(row - 1) - top);
  };
  for (let i = from; i <= to; i++) {
    const column = heat.columns.get(candles[i].time);
    if (!column) {
      continue;
    }
    const left = time.x(i) - half;
    for (const [row, sum] of column.sums) {
      add(row, sum / column.samples, left, time.barSpacing);
    }
  }
  const nowLeft = time.x(candles.length - 1) + half;
  if (nowLeft < right) {
    for (const [row, size] of heat.latest) {
      add(row, size, nowLeft, right - nowLeft);
    }
  }
  for (let b = 0; b < BANDS; b++) {
    ctx.fillStyle = withAlpha(COLOR, 0.08 + (0.62 * b) / (BANDS - 1));
    ctx.fill(bandPaths[b]);
  }
}
