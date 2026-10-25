import type { HistoryPoint } from '../portfolio';
import { money, signedMoney, tone } from './money';

export type Range = '1M' | '3M' | 'YTD' | '1Y' | 'All';
// Value draws what the portfolio was worth against the money put in; Gain draws only the difference, what it earned,
// so money added or taken out doesn't move the line.
export type ChartMode = 'value' | 'gain';
export const RANGES: Range[] = ['1M', '3M', 'YTD', '1Y', 'All'];

const DAY = 86_400_000;
const PAD = { top: 8, right: 8, bottom: 20, left: 48 };

const short = (v: number) => {
  const a = Math.abs(v);
  const s = a >= 1e6 ? `${(a / 1e6).toFixed(1)}M` : a >= 1e3 ? `${(a / 1e3).toFixed(a >= 1e4 ? 0 : 1)}K` : a.toFixed(0);
  return `${v < 0 ? '−' : ''}$${s}`;
};

const axisDate = (t: number) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC' });

// Short enough for the readout's one line on a phone: the year only when it isn't this one.
const date = (t: number) => {
  const year = new Date(t).getUTCFullYear() !== new Date().getUTCFullYear();
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC', ...(year ? { year: 'numeric' } : {}) });
};

export function rangeStart(range: Range, now: number) {
  const d = new Date(now);
  switch (range) {
    case '1M':
      return now - 30 * DAY;
    case '3M':
      return now - 91 * DAY;
    case 'YTD':
      return Date.UTC(d.getUTCFullYear(), 0, 1);
    case '1Y':
      return now - 365 * DAY;
    default:
      return -Infinity;
  }
}

// The portfolio's value and the money put in, one line each on one dollar axis, the gap between them shaded green
// where it's up and red where it's down; or, in Gain mode, that gap alone against zero. A crosshair reads a day out
// above the plot. Colours come from the app's theme, so dark mode follows it.
export class PortfolioChart {
  private readonly canvas: HTMLCanvasElement;
  private readonly readout: HTMLElement;
  private points: HistoryPoint[] = [];
  private hover = -1;
  private range: Range;
  private mode: ChartMode = 'value';

  constructor(canvas: HTMLCanvasElement, readout: HTMLElement, range: Range) {
    this.canvas = canvas;
    this.readout = readout;
    this.range = range;
    canvas.addEventListener('pointermove', (e) => this.pointAt(e.offsetX));
    canvas.addEventListener('pointerdown', (e) => this.pointAt(e.offsetX));
    canvas.addEventListener('pointerleave', () => {
      this.hover = -1;
      this.draw();
    });
  }

  set(points: HistoryPoint[], range: Range, mode: ChartMode) {
    const from = rangeStart(range, Date.now());
    this.range = range;
    this.mode = mode;
    this.points = points.filter((p) => p.t >= from - DAY);
    this.hover = -1;
    this.draw();
  }

  private x(i: number, w: number) {
    const n = this.points.length;
    return PAD.left + (n > 1 ? (i / (n - 1)) * (w - PAD.left - PAD.right) : (w - PAD.left - PAD.right) / 2);
  }

  private pointAt(offsetX: number) {
    const w = this.canvas.clientWidth;
    const n = this.points.length;
    if (n === 0) {
      return;
    }
    const f = (offsetX - PAD.left) / (w - PAD.left - PAD.right);
    this.hover = Math.max(0, Math.min(n - 1, Math.round(f * (n - 1))));
    this.draw();
  }

  draw() {
    const { canvas, points } = this;
    const w = canvas.clientWidth;
    if (!w || !canvas.clientHeight) {
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr);
    // Its height comes from the page: a strip in the panel, the whole window when full screen.
    const h = canvas.clientHeight;
    canvas.height = Math.round(h * dpr);
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    this.renderReadout();
    if (points.length === 0) {
      return;
    }
    const css = getComputedStyle(canvas);
    const color = (name: string) => css.getPropertyValue(name).trim();
    const gainMode = this.mode === 'gain';
    const top = (p: HistoryPoint) => (gainMode ? p.value - p.invested : p.value);
    const base = (p: HistoryPoint) => (gainMode ? 0 : p.invested);
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of points) {
      lo = Math.min(lo, top(p), base(p));
      hi = Math.max(hi, top(p), base(p));
    }
    const pad = (hi - lo || Math.abs(hi) || 1) * 0.08;
    lo -= pad;
    hi += pad;
    const y = (v: number) => PAD.top + ((hi - v) / (hi - lo)) * (h - PAD.top - PAD.bottom);
    ctx.font = '10px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = color('--muted');
    ctx.strokeStyle = color('--border');
    ctx.lineWidth = 1;
    for (const v of [hi - pad, (hi + lo) / 2, lo + pad]) {
      const gy = Math.round(y(v)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(PAD.left, gy);
      ctx.lineTo(w - PAD.right, gy);
      ctx.stroke();
      ctx.fillText(short(v), 2, gy);
    }
    // Dates along the bottom: the first and last day and a few between, as many as the width has room for.
    ctx.textBaseline = 'alphabetic';
    const ticks = Math.max(2, Math.min(points.length, Math.floor((w - PAD.left - PAD.right) / 90) + 1));
    for (let k = 0; k < ticks; k++) {
      const i = Math.round((k / (ticks - 1)) * (points.length - 1));
      ctx.textAlign = k === 0 ? 'left' : k === ticks - 1 ? 'right' : 'center';
      ctx.fillText(axisDate(points[i].t), this.x(i, w), h - 4);
    }
    ctx.textAlign = 'left';
    const line = (pick: (p: HistoryPoint) => number, stroke: string, width: number, dash: number[]) => {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      ctx.setLineDash(dash);
      ctx.beginPath();
      points.forEach((p, i) => (i ? ctx.lineTo(this.x(i, w), y(pick(p))) : ctx.moveTo(this.x(i, w), y(pick(p)))));
      ctx.stroke();
      ctx.setLineDash([]);
    };
    // The gap, one path per colour: each day-to-day step is green when it's up on average, red when down.
    const shade = (up: boolean) => {
      ctx.beginPath();
      for (let i = 0; i + 1 < points.length; i++) {
        const [a, b] = [points[i], points[i + 1]];
        if (top(a) - base(a) + top(b) - base(b) >= 0 !== up) {
          continue;
        }
        const [xa, xb] = [this.x(i, w), this.x(i + 1, w)];
        ctx.moveTo(xa, y(top(a)));
        ctx.lineTo(xb, y(top(b)));
        ctx.lineTo(xb, y(base(b)));
        ctx.lineTo(xa, y(base(a)));
        ctx.closePath();
      }
      ctx.fillStyle = color(up ? '--up' : '--down');
      ctx.fill();
    };
    ctx.globalAlpha = 0.16;
    shade(true);
    shade(false);
    ctx.globalAlpha = 1;
    line(base, color('--muted'), 1.5, [4, 3]);
    line(top, color('--accent'), 2, []);
    if (this.hover >= 0) {
      const p = points[this.hover];
      const hx = Math.round(this.x(this.hover, w)) + 0.5;
      ctx.strokeStyle = color('--muted');
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, PAD.top);
      ctx.lineTo(hx, h - PAD.bottom);
      ctx.stroke();
      ctx.fillStyle = color('--accent');
      ctx.beginPath();
      ctx.arc(hx, y(top(p)), 4, 0, 2 * Math.PI);
      ctx.fill();
    }
  }

  // The day under the pointer, or else the gain over the range: value less money put in, at its end against its start.
  private renderReadout() {
    const { points } = this;
    if (points.length === 0) {
      this.readout.textContent = '';
      return;
    }
    if (this.hover >= 0) {
      const p = points[this.hover];
      const gain = p.value - p.invested;
      this.readout.innerHTML =
        this.mode === 'gain'
          ? `<span>${date(p.t)}</span> <span>earned</span> <strong class="${tone(gain)}">${signedMoney(gain)}</strong>`
          : `<span>${date(p.t)}</span> <strong>${money(p.value)}</strong> ` +
            `<span>put in ${money(p.invested)}</span> <span class="${tone(gain)}">${signedMoney(gain)}</span>`;
      return;
    }
    const a = points[0];
    const b = points[points.length - 1];
    if (this.mode === 'value') {
      this.readout.innerHTML = `<span>Now</span> <strong>${money(b.value)}</strong> <span>put in ${money(b.invested)}</span>`;
      return;
    }
    const gain = b.value - b.invested - (a.value - a.invested);
    this.readout.innerHTML = `<span>Gained over ${this.range === 'All' ? 'all time' : this.range}</span> <strong class="${tone(gain)}">${signedMoney(gain)}</strong>`;
  }
}
