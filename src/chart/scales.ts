export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export class TimeScale {
  width = 0;
  barSpacing = 8;
  rightIndex = 0;
  readonly minSpacing = 0.5;
  readonly maxSpacing = 80;
  readonly rightMargin = 6;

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
    this.rightIndex = barCount - 1 + this.rightMargin;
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

export class PriceScale {
  top = 0;
  height = 0;
  min = 0;
  max = 1;
  auto = true;

  constructor(
    private marginTop = 0.08,
    private marginBottom = 0.08,
  ) {}

  y(price: number) {
    return this.top + ((this.max - price) / (this.max - this.min)) * this.height;
  }

  price(y: number) {
    return this.max - ((y - this.top) / this.height) * (this.max - this.min);
  }

  fit(lo: number, hi: number) {
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return;
    if (hi === lo) {
      const pad = Math.abs(hi) * 0.01 || 1;
      lo -= pad;
      hi += pad;
    }
    const span = hi - lo;
    const usable = 1 - this.marginTop - this.marginBottom;
    this.min = lo - (span / usable) * this.marginBottom;
    this.max = hi + (span / usable) * this.marginTop;
  }

  scale(factor: number) {
    const mid = (this.min + this.max) / 2;
    const half = ((this.max - this.min) / 2) * factor;
    this.min = mid - half;
    this.max = mid + half;
  }

  pan(dy: number) {
    const delta = (dy / this.height) * (this.max - this.min);
    this.min += delta;
    this.max += delta;
  }
}

export function niceStep(span: number, target: number) {
  const raw = span / Math.max(1, target);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  const nice = n < 1.5 ? 1 : n < 3 ? 2 : n < 7 ? 5 : 10;
  return nice * mag;
}

export function priceTicks(min: number, max: number, heightPx: number) {
  const step = niceStep(max - min, heightPx / 56);
  if (!(step > 0) || !Number.isFinite(step)) return { step: 1, ticks: [] as number[] };
  const ticks: number[] = [];
  // Multiply rather than accumulate to avoid float drift; `+ 0` turns -0 into 0.
  for (let k = Math.ceil(min / step); k * step <= max; k++) ticks.push(k * step + 0);
  return { step, ticks };
}
