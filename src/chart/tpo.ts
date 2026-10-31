// Time Price Opportunity (market profile) chart, following TradingView's description of its TPO: each session is cut
// into 30-minute blocks (one bar each on longer intervals) lettered A–Z then a–z, every price row a block trades
// through gets that block's letter, and the value area grows from the row with the most letters one row at a time to
// 70% of them.
import type { Candle } from '../data/types';
import { withAlpha } from './drawings';
import { FONT_FAMILY } from './fonts';
import type { PriceScale } from './scales';
import type { Theme } from './theme';

export const TPO_BLOCK_MS = 30 * 60_000;
const VALUE_AREA = 0.7;
const ROWS_ON_CHART = 80;
const ROW_SAMPLE_BARS = 300;
// The initial balance: the range of the session's first hour.
const IB_BLOCKS = 2;
// The first two colours span A–Z, the last two a–z.
const GRADIENT = ['#4c8dff', '#26b67f', '#f0b429', '#ef4f5f'];

export interface Tpo {
  // Row r covers prices from (base + r) × step up to the next row.
  base: number;
  rows: number;
  counts: Int32Array;
  // Per block, its cells as (row, position in the row) pairs.
  cells: number[][];
  poc: number;
  valueLow: number;
  valueHigh: number;
  ibLow: number;
  ibHigh: number;
}

// TradingView's automatic row size: the last 300 bars' range in ticks over the 80 rows that should fit, rounded to a
// multiple of 5, 50, 500… ticks depending on its size.
export function tpoRowSize(c: Candle[], last: number, tick: number) {
  let hi = -Infinity;
  let lo = Infinity;
  for (let i = Math.max(0, last - ROW_SAMPLE_BARS + 1); i <= last; i++) {
    hi = Math.max(hi, c[i].high);
    lo = Math.min(lo, c[i].low);
  }
  const rowTicks = (hi - lo) / tick / ROWS_ON_CHART;
  if (!(rowTicks > 0)) {
    return tick;
  }
  const increment = 5 * 10 ** Math.max(0, Math.floor(Math.log10(rowTicks)) - 1);
  return Math.max(1, Math.round(rowTicks / increment) * increment) * tick;
}

export function tpoProfile(c: Candle[], from: number, to: number, step: number, blockMs: number): Tpo | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = from; i <= to; i++) {
    lo = Math.min(lo, c[i].low);
    hi = Math.max(hi, c[i].high);
  }
  if (!(hi >= lo) || !(step > 0)) {
    return null;
  }
  const base = Math.floor(lo / step + 1e-9);
  const rows = Math.floor(hi / step + 1e-9) - base + 1;
  const counts = new Int32Array(rows);
  const first = Math.floor(c[from].time / blockMs);
  const blocks = Math.floor(c[to].time / blockMs) - first + 1;
  const cells: number[][] = [];
  let ibLow = rows;
  let ibHigh = -1;
  for (let b = 0, i = from; b < blocks; b++) {
    let bl = Infinity;
    let bh = -Infinity;
    for (; i <= to && Math.floor(c[i].time / blockMs) - first === b; i++) {
      bl = Math.min(bl, c[i].low);
      bh = Math.max(bh, c[i].high);
    }
    const out: number[] = [];
    cells.push(out);
    if (!(bh >= bl)) {
      continue;
    }
    const [r0, r1] = [Math.floor(bl / step + 1e-9) - base, Math.floor(bh / step + 1e-9) - base];
    for (let r = r0; r <= r1; r++) {
      out.push(r, counts[r]++);
    }
    if (b < IB_BLOCKS) {
      ibLow = Math.min(ibLow, r0);
      ibHigh = Math.max(ibHigh, r1);
    }
  }
  const { poc, valueLow, valueHigh } = valueArea(counts);
  return { base, rows, counts, cells, poc, valueLow, valueHigh, ibLow, ibHigh };
}

// Ties for the most letters go to the row nearest the middle of the profile.
export function valueArea(counts: Int32Array) {
  const n = counts.length;
  let poc = 0;
  let total = 0;
  for (let r = 0; r < n; r++) {
    total += counts[r];
    if (counts[r] > counts[poc] || (counts[r] === counts[poc] && Math.abs(r - (n - 1) / 2) < Math.abs(poc - (n - 1) / 2))) {
      poc = r;
    }
  }
  const target = total * VALUE_AREA;
  let [lo, hi, sum] = [poc, poc, counts[poc]];
  while (sum < target && (lo > 0 || hi < n - 1)) {
    const above = hi < n - 1 ? counts[hi + 1] : -1;
    const below = lo > 0 ? counts[lo - 1] : -1;
    // An equal count goes to the row nearer the POC, and failing that to the higher one.
    const up = above > below || (above === below && hi + 1 - poc <= poc - (lo - 1));
    if (up) {
      sum += counts[++hi];
    } else {
      sum += counts[--lo];
    }
  }
  return { poc, valueLow: lo, valueHigh: hi };
}

export const tpoLetter = (block: number) => {
  const k = block % 52;
  return String.fromCharCode(k < 26 ? 65 + k : 97 + k - 26);
};

const mix = (a: string, b: string, t: number) => {
  const [x, y] = [parseInt(a.slice(1), 16), parseInt(b.slice(1), 16)];
  const ch = (s: number) => Math.round(((x >> s) & 255) * (1 - t) + ((y >> s) & 255) * t);
  return `#${((ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).padStart(6, '0')}`;
};

const COLORS = Array.from({ length: 52 }, (_, k) => (k < 26 ? mix(GRADIENT[0], GRADIENT[1], k / 25) : mix(GRADIENT[2], GRADIENT[3], (k - 26) / 25)));
const FADED = COLORS.map((c) => withAlpha(c, 0.4));

// Measured at the profile's own prices: on a log scale a row's height depends on where it is.
export const tpoRowHeight = (main: PriceScale, p: Pick<Tpo, 'base'>, step: number) =>
  Math.abs(main.y(p.base * step) - main.y((p.base + 1) * step));

// Letters stack from the session's left edge, one cell per block width; too small for letters, they're blocks.
export function drawTpo(ctx: CanvasRenderingContext2D, theme: Theme, main: PriceScale, p: Tpo, step: number, left: number, cellW: number) {
  const rowH = tpoRowHeight(main, p, step);
  const letters = cellW >= 7 && rowH >= 8;
  const size = Math.min(rowH, cellW * 1.4) * 0.85;
  const top = (r: number) => main.y((p.base + r + 1) * step);
  if (letters) {
    ctx.font = `${size}px ${FONT_FAMILY}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
  }
  const gap = rowH > 3 ? 1 : 0;
  const w = Math.max(1, cellW - (cellW > 3 ? 1 : 0));
  for (let b = 0; b < p.cells.length; b++) {
    const cells = p.cells[b];
    for (let pass = 0; pass < 2; pass++) {
      const inside = pass === 0;
      ctx.fillStyle = (inside ? COLORS : FADED)[b % 52];
      for (let k = 0; k < cells.length; k += 2) {
        const r = cells[k];
        if ((r >= p.valueLow && r <= p.valueHigh) !== inside) {
          continue;
        }
        const x = left + cells[k + 1] * cellW;
        if (letters) {
          ctx.fillText(tpoLetter(b), x + cellW / 2, top(r) + rowH / 2);
        } else {
          ctx.fillRect(x, top(r), w, Math.max(1, rowH - gap));
        }
      }
    }
  }
  ctx.strokeStyle = theme.text;
  ctx.lineWidth = 1;
  ctx.beginPath();
  const y = Math.round(top(p.poc) + rowH / 2) + 0.5;
  ctx.moveTo(left, y);
  ctx.lineTo(left + p.counts[p.poc] * cellW, y);
  if (p.ibHigh >= p.ibLow) {
    const x = Math.round(left - 2) + 0.5;
    ctx.moveTo(x, top(p.ibHigh));
    ctx.lineTo(x, top(p.ibLow) + rowH);
  }
  ctx.stroke();
}
