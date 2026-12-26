export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export class TimeScale {
  width = 0;
  // TradingView's defaults: 6 px a bar and ten bars of room past the last.
  barSpacing = 6;
  rightIndex = 0;
  readonly minSpacing = 0.5;
  maxSpacing = 80;
  readonly rightMargin = 10;
  ahead = 0;

  x(i: number) {
    return this.width - (this.rightIndex - i) * this.barSpacing;
  }

  index(x: number) {
    return this.rightIndex - (this.width - x) / this.barSpacing;
  }

  zoom(factor: number, anchorX: number) {
    const anchor = this.index(anchorX);
    this.barSpacing = clamp(this.barSpacing * factor, this.minSpacing, this.maxSpacing);
    this.rightIndex = anchor + (this.width - anchorX) / this.barSpacing;
  }

  pan(dx: number) {
    this.rightIndex -= dx / this.barSpacing;
  }

  scrollToEnd(barCount: number) {
    const room = this.width > 0 ? Math.min(this.rightMargin, (this.width * 0.1) / this.barSpacing) : this.rightMargin;
    this.rightIndex = barCount - 1 + Math.max(room, Math.min(this.ahead, (this.width * 0.35) / this.barSpacing));
  }

  constrain(barCount: number) {
    const visibleBars = this.width / this.barSpacing;
    this.rightIndex = clamp(this.rightIndex, Math.min(5, barCount - 1), barCount - 1 + visibleBars * 0.8);
  }

  visibleRange(barCount: number): [number, number] {
    const from = Math.max(0, Math.floor(this.index(0)));
    const to = Math.min(barCount - 1, Math.ceil(this.rightIndex));
    return [from, to];
  }
}

export type ScaleMode = 'linear' | 'log' | 'percent' | 'indexed';
export const SCALE_MODES: readonly ScaleMode[] = ['linear', 'log', 'percent', 'indexed'];

export class PriceScale {
  top = 0;
  height = 0;
  min = 0;
  max = 1;
  auto = true;
  positive = false;
  mode: ScaleMode = 'linear';
  flipped = false;
  base = 1;
  clearTop = 0;

  constructor(
    private marginTop = 0.08,
    private marginBottom = 0.08,
  ) {}

  private unit(p: number) {
    return this.mode === 'log' ? Math.log(Math.max(p, 1e-12)) : p;
  }

  private fromUnit(u: number) {
    return this.mode === 'log' ? Math.exp(u) : u;
  }

  y(price: number) {
    const lo = this.unit(this.min);
    const hi = this.unit(this.max);
    const fromTop = (hi - this.unit(price)) / (hi - lo);
    return this.top + (this.flipped ? 1 - fromTop : fromTop) * this.height;
  }

  price(y: number) {
    const lo = this.unit(this.min);
    const hi = this.unit(this.max);
    const at = (y - this.top) / this.height;
    return this.fromUnit(hi - (this.flipped ? 1 - at : at) * (hi - lo));
  }

  // Where the space between two prices starts on screen, whichever way up the scale is.
  topOf(a: number, b: number) {
    return Math.min(this.y(a), this.y(b));
  }

  between(a: number, b: number) {
    return Math.abs(this.y(a) - this.y(b));
  }

  setMarginBottom(margin: number) {
    this.marginBottom = margin;
  }

  fit(lo: number, hi: number) {
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
      return;
    }
    this.positive = lo >= 0;
    if (this.mode === 'log' && lo <= 0) {
      lo = hi > 0 ? hi / 100 : 1;
    }
    let [ulo, uhi] = [this.unit(lo), this.unit(hi)];
    if (uhi === ulo) {
      const pad = Math.abs(uhi) * 0.01 || 1;
      ulo -= pad;
      uhi += pad;
    }
    const top = this.height > 0 ? Math.max(this.marginTop, Math.min(0.5, this.clearTop / this.height)) : this.marginTop;
    const span = (uhi - ulo) / (1 - top - this.marginBottom);
    this.min = this.fromUnit(ulo - span * (this.flipped ? top : this.marginBottom));
    this.max = this.fromUnit(uhi + span * (this.flipped ? this.marginBottom : top));
  }

  scale(factor: number) {
    const lo = this.unit(this.min);
    const hi = this.unit(this.max);
    const mid = (lo + hi) / 2;
    const half = ((hi - lo) / 2) * factor;
    this.min = this.fromUnit(mid - half);
    this.max = this.fromUnit(mid + half);
  }

  pan(dy: number) {
    const lo = this.unit(this.min);
    const hi = this.unit(this.max);
    const delta = ((this.flipped ? -dy : dy) / this.height) * (hi - lo);
    this.min = this.fromUnit(lo + delta);
    this.max = this.fromUnit(hi + delta);
  }
}

export function niceStep(span: number, target: number) {
  const raw = span / Math.max(1, target);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  const nice = n < 1.42 ? 1 : n < 2.24 ? 2 : n < 3.54 ? 2.5 : n < 7.08 ? 5 : 10;
  return nice * mag;
}

export function priceTicks(min: number, max: number, heightPx: number) {
  const step = niceStep(max - min, heightPx / 32);
  if (!(step > 0) || !Number.isFinite(step)) {
    return { step: 1, ticks: [] as number[] };
  }
  const ticks: number[] = [];
  // Multiply rather than accumulate to avoid float drift; `+ 0` turns -0 into 0.
  for (let k = Math.ceil(min / step); k * step <= max; k++) {
    ticks.push(k * step + 0);
  }
  return { step, ticks };
}

const LOG_MANTISSAS = [[1], [1, 2, 5], [1, 1.5, 2, 3, 5, 7], [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 7, 8, 9]];

export function logTicks(min: number, max: number, heightPx: number) {
  if (!(min > 0) || !(max > min)) {
    return null;
  }
  const pxPerUnit = heightPx / Math.log(max / min);
  let best: number[] | null = null;
  for (const mantissas of LOG_MANTISSAS) {
    const ticks: number[] = [];
    for (let e = Math.floor(Math.log10(min)); e <= Math.ceil(Math.log10(max)); e++) {
      for (const m of mantissas) {
        const v = m * 10 ** e;
        if (v >= min && v <= max) {
          ticks.push(v);
        }
      }
    }
    const tightest = Math.min(...ticks.slice(1).map((v, i) => Math.log(v / ticks[i]) * pxPerUnit));
    if (ticks.length >= 2 && tightest >= 36) {
      best = ticks;
    }
  }
  return best && best.length >= 3 ? best : null;
}
