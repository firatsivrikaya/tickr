import type { Candle, Footprint } from '../data/types';
import { FONT_FAMILY } from './fonts';
import type { PriceScale, TimeScale } from './scales';
import type { Theme } from './theme';

// Narrower bars show plain candles: the cells' numbers wouldn't fit.
export const MIN_SPACING = 64;
const MIN_ROW_PX = 13;
const MAX_ROWS = 512;
// Buying at a price this many times the selling one level below it (or the reverse) is an imbalance.
const IMBALANCE = 3;
const STRIP = 7;

const buys = new Float64Array(MAX_ROWS);
const sells = new Float64Array(MAX_ROWS);
let scanMultiple = 1;
let scanLow = 0;
let scanRows = 0;
let scanStep = 1;
let scanMain: PriceScale | null = null;

function accumulate(cell: [number, number], level: number) {
  const row = Math.min(scanRows - 1, Math.max(0, Math.floor(level / scanMultiple) - scanLow));
  buys[row] += cell[0];
  sells[row] += cell[1];
}

// The top edge of a row in pixels; row -1's top is row 0's bottom.
const rowTop = (r: number) => Math.round(scanMain!.y(((scanLow + r + 1) * scanMultiple - 0.5) * scanStep));

export function shortVolume(v: number) {
  if (v >= 1e6) {
    return `${(v / 1e6).toFixed(1)}M`;
  }
  if (v >= 1e4) {
    return `${(v / 1e3).toFixed(0)}K`;
  }
  if (v >= 1e3) {
    return `${(v / 1e3).toFixed(1)}K`;
  }
  if (v >= 100) {
    return v.toFixed(0);
  }
  if (v >= 10) {
    return v.toFixed(1);
  }
  if (v === 0) {
    return '0';
  }
  return v >= 0.01 ? v.toFixed(2) : '<.01';
}

// The fewest levels per row (1, 2 or 5 times a power of ten) that keep a row tall enough to read.
export function rowMultiple(step: number, main: PriceScale, price: number) {
  for (let power = 1; power < 1e12; power *= 10) {
    for (const m of [1, 2, 5]) {
      if (Math.abs(main.y(price) - main.y(price + step * m * power)) >= MIN_ROW_PX) {
        return m * power;
      }
    }
  }
  return 1e12;
}

// Each covered bar as a ladder of rows: volume sold at the bid on the left, bought at the ask on the right, shaded by
// size, with imbalances coloured, the busiest row outlined and the bar's delta (bought minus sold) beneath. A slim
// candle at the left keeps the bar's open, high, low and close.
export function drawFootprints(
  ctx: CanvasRenderingContext2D,
  fp: Footprint,
  bars: Candle[],
  from: number,
  to: number,
  time: TimeScale,
  main: PriceScale,
  theme: Theme,
) {
  const last = bars[to];
  if (!last) {
    return;
  }
  scanMultiple = rowMultiple(fp.step, main, last.close);
  scanStep = fp.step;
  scanMain = main;
  const half = time.barSpacing * 0.46;
  ctx.font = `10px ${FONT_FAMILY}`;
  ctx.textBaseline = 'middle';
  for (let i = from; i <= to; i++) {
    const c = bars[i];
    const levels = fp.bars.get(c.time);
    if (!levels || c.time < fp.from) {
      continue;
    }
    let lowLevel = Math.round(c.low / fp.step);
    let highLevel = Math.round(c.high / fp.step);
    // The bar the fetched trades start part way through shows only the prices those trades reached.
    if (c.time === fp.from && fp.start > c.time) {
      lowLevel = Infinity;
      highLevel = -Infinity;
      for (const level of levels.keys()) {
        lowLevel = Math.min(lowLevel, level);
        highLevel = Math.max(highLevel, level);
      }
    }
    scanLow = Math.floor(lowLevel / scanMultiple);
    scanRows = Math.min(MAX_ROWS, Math.floor(highLevel / scanMultiple) - scanLow + 1);
    buys.fill(0, 0, scanRows);
    sells.fill(0, 0, scanRows);
    levels.forEach(accumulate);
    let max = 0;
    let poc = 0;
    let delta = 0;
    for (let r = 0; r < scanRows; r++) {
      max = Math.max(max, buys[r], sells[r]);
      delta += buys[r] - sells[r];
      if (buys[r] + sells[r] > buys[poc] + sells[poc]) {
        poc = r;
      }
    }
    const x = Math.round(time.x(i));
    const left = Math.round(x - half);
    const cells = left + STRIP;
    const right = Math.round(x + half);
    const mid = Math.round((cells + right) / 2);

    for (let r = 0; r < scanRows; r++) {
      const top = rowTop(r);
      const h = Math.max(1, rowTop(r - 1) - top - 1);
      ctx.fillStyle = theme.down;
      ctx.globalAlpha = max ? 0.08 + 0.5 * (sells[r] / max) : 0.08;
      ctx.fillRect(cells, top, mid - cells - 1, h);
      ctx.fillStyle = theme.up;
      ctx.globalAlpha = max ? 0.08 + 0.5 * (buys[r] / max) : 0.08;
      ctx.fillRect(mid, top, right - mid, h);
    }
    ctx.globalAlpha = 1;

    for (let r = 0; r < scanRows; r++) {
      const y = (rowTop(r) + rowTop(r - 1)) / 2;
      const sellHeavy = r < scanRows - 1 && sells[r] > 0 && sells[r] >= IMBALANCE * buys[r + 1];
      const buyHeavy = r > 0 && buys[r] > 0 && buys[r] >= IMBALANCE * sells[r - 1];
      ctx.textAlign = 'right';
      ctx.fillStyle = sellHeavy ? theme.down : theme.text;
      ctx.fillText(shortVolume(sells[r]), mid - 4, y);
      ctx.textAlign = 'left';
      ctx.fillStyle = buyHeavy ? theme.up : theme.text;
      ctx.fillText(shortVolume(buys[r]), mid + 3, y);
    }

    ctx.strokeStyle = theme.text;
    ctx.lineWidth = 1;
    const pocTop = rowTop(poc);
    ctx.strokeRect(cells + 0.5, pocTop + 0.5, right - cells - 1, rowTop(poc - 1) - pocTop - 2);

    const up = c.close >= c.open;
    ctx.fillStyle = up ? theme.up : theme.down;
    const yh = Math.round(main.y(c.high));
    const yl = Math.round(main.y(c.low));
    const yo = Math.round(main.y(c.open));
    const yc = Math.round(main.y(c.close));
    ctx.fillRect(left + 2, yh, 1, Math.max(1, yl - yh));
    ctx.fillRect(left, Math.min(yo, yc), 5, Math.max(1, Math.abs(yc - yo)));

    ctx.textAlign = 'center';
    ctx.fillStyle = delta >= 0 ? theme.up : theme.down;
    ctx.fillText(`${delta >= 0 ? '+' : '−'}${shortVolume(Math.abs(delta))}`, (cells + right) / 2, rowTop(-1) + 9);
  }
  ctx.textAlign = 'left';
}
