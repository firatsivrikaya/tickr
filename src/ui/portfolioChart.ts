import { FONT_FAMILY } from '../chart/fonts';
import { darkTheme, lightTheme, type Theme } from '../chart/theme';
import { tickerOf } from '../data/symbols';
import type { Flow, HistoryPoint } from '../portfolio';
import { money, signedMoney, tone } from './money';

export type Range = '1M' | '3M' | 'YTD' | '1Y' | 'All' | 'Custom';
// Value draws what the portfolio was worth against the money invested; Gain draws only the difference, what it earned,
// so money added or taken out doesn't move the line.
export type ChartMode = 'value' | 'gain';
export const RANGES: Range[] = ['1M', '3M', 'YTD', '1Y', 'All', 'Custom'];

// A custom range's first and last day, as UTC midnights.
export interface Period {
  from: number;
  to: number;
}

const DAY = 86_400_000;
// Room around the plot: the value axis on the right, as on the price chart, and dates below.
const PAD = { top: 10, right: 8, bottom: 22, left: 4 };
const AXIS_GAP = 8;
const FONT_SIZE = 11;
const MIN_TICK_GAP = 40;
const MAX_TICKS = 8;
const MIN_DATE_GAP = 64;
// The fewest days the view zooms in to.
const MIN_DAYS = 7;
// The height from which the lines are named at their ends.
const LABELLED_HEIGHT = 260;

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

// Dollars as the axis shows them, every label in one unit, the one its largest value calls for: whole dollars below
// ten thousand, then thousands ("$12.5K"), then millions; with as many decimals as the step needs.
function axisMoney(v: number, step: number, largest: number) {
  if (Math.abs(v) < step / 1e6) {
    return '$0';
  }
  const sign = v < 0 ? '−' : '';
  const [unit, suffix] = largest >= 1e6 ? [1e6, 'M'] : largest >= 1e4 ? [1e3, 'K'] : [1, ''];
  const decimals = Math.max(0, Math.min(2, Math.ceil(-Math.log10(step / unit) - 1e-9)));
  const text = (Math.abs(v) / unit).toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return `${sign}$${text}${suffix}`;
}

// A round step, 1, 2 or 5 times a power of ten, giving about `count` ticks over `span`.
export function niceStep(span: number, count: number) {
  const raw = span / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  return (unit < 1.5 ? 1 : unit < 3 ? 2 : unit < 7 ? 5 : 10) * power;
}

interface TimeTick {
  t: number;
  // The start of a year (or, over weeks, of a month): labelled in bold, as the price chart marks them.
  major: boolean;
}

// Calendar ticks between two UTC days, as many as `room` has space for: Mondays over a short span, otherwise the
// first of every month, two, three, six or twelve.
export function timeTicks(from: number, to: number, room: number): { ticks: TimeTick[]; weeks: boolean } {
  const span = (to - from) / DAY;
  const fits = Math.max(2, Math.floor(room / MIN_DATE_GAP));
  const ticks: TimeTick[] = [];
  if (span / 7 <= fits * 1.5) {
    const every = Math.max(1, Math.round(span / 7 / fits));
    const first = new Date(from);
    const monday = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), first.getUTCDate() + ((8 - first.getUTCDay()) % 7));
    for (let t = monday; t <= to; t += 7 * every * DAY) {
      ticks.push({ t, major: new Date(t).getUTCDate() <= 7 * every });
    }
    return { ticks, weeks: true };
  }
  const months = [1, 2, 3, 6, 12].find((m) => span / 30.4 / m <= fits) ?? 12;
  const start = new Date(from);
  for (let k = start.getUTCFullYear() * 12 + start.getUTCMonth() + 1; ; k++) {
    const t = Date.UTC(Math.floor(k / 12), k % 12, 1);
    if (t > to) {
      return { ticks, weeks: false };
    }
    if ((k % 12) % months === 0) {
      ticks.push({ t, major: k % 12 === 0 });
    }
  }
}

const tickLabel = ({ t, major }: TimeTick, weeks: boolean) => {
  const d = new Date(t);
  if (major && !weeks) {
    return String(d.getUTCFullYear());
  }
  return d.toLocaleDateString(undefined, weeks ? { day: 'numeric', month: 'short', timeZone: 'UTC' } : { month: 'short', timeZone: 'UTC' });
};

// Short enough for the readout's one line on a phone: the year only when it isn't this one.
const readoutDate = (t: number) => {
  const year = new Date(t).getUTCFullYear() !== new Date().getUTCFullYear();
  return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', timeZone: 'UTC', ...(year ? { year: 'numeric' } : {}) });
};

// A day's trades in words: "Sold SMH $2,424", or with the first two named and a count of the rest when there are
// many ("Sold EUV, NVDA +5 $5,909").
function flowsText(flows: Flow[]) {
  const parts: string[] = [];
  for (const side of ['buy', 'sell'] as const) {
    const these = flows.filter((f) => f.side === side);
    if (!these.length) {
      continue;
    }
    const verb = side === 'buy' ? 'Bought' : 'Sold';
    const total = these.reduce((n, f) => n + f.amount, 0);
    const names = [...new Set(these.map((f) => tickerOf(f.symbol)))];
    const named = names.length <= 3 ? names.join(', ') : `${names.slice(0, 2).join(', ')} +${names.length - 2}`;
    parts.push(`${verb} ${named} ${dollars(total)}`);
  }
  return parts.join(' · ');
}

// Whole dollars, for the readout's second line, which has to fit a phone: "−$3,516".
const dollars = (v: number) => `${v < 0 ? '−' : ''}$${Math.round(Math.abs(v)).toLocaleString('en-US')}`;
const signedDollars = (v: number) => (Math.round(v) > 0 ? `+${dollars(v)}` : dollars(v));

const withAlpha = (hex: string, alpha: number) => {
  const n = parseInt(hex.slice(1, 7), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
};

// The plot's edges and its value scale, worked out once per frame.
interface Layout {
  w: number;
  h: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  lo: number;
  hi: number;
  step: number;
  // The largest value on the axis, which sets its unit.
  largest: number;
}

// The portfolio over time, drawn like the price chart: a value axis on the right with round ticks, calendar dates
// below, the latest value tagged on the axis, and a crosshair that reads any day out above the plot.
//
// Value draws what the holdings were worth, green while they were above the money invested (dashed) and red while
// below; Gain draws only their difference as a baseline chart, green above break-even and red below. Colours
// and type follow the price chart's theme, and the chart redraws itself when the theme changes.
export class PortfolioChart {
  private readonly canvas: HTMLCanvasElement;
  private readonly readout: HTMLElement;
  private readonly legend: HTMLElement;
  // Every day of the history, and the stretch of it on show: set by the range, then moved by dragging and zooming.
  private all: HistoryPoint[] = [];
  private view = { start: 0, end: -1 };
  private points: HistoryPoint[] = [];
  private hover = -1;
  // A mouse drag or one-finger swipe panning the view, and a two-finger pinch zooming it.
  private drag: { x: number; start: number; end: number; moved: boolean } | null = null;
  private readonly touches = new Map<number, number>();
  private pinch: { gap: number; start: number; end: number; anchor: number } | null = null;
  private range: Range;
  private mode: ChartMode = 'value';
  private period: Period | null = null;
  private layout: Layout | null = null;

  constructor(canvas: HTMLCanvasElement, readout: HTMLElement, legend: HTMLElement, range: Range) {
    this.canvas = canvas;
    this.readout = readout;
    this.legend = legend;
    this.range = range;
    canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    canvas.addEventListener('pointermove', (e) => this.onMove(e));
    canvas.addEventListener('pointerup', (e) => this.onUp(e));
    canvas.addEventListener('pointercancel', (e) => this.onUp(e));
    canvas.addEventListener('pointerleave', (e) => {
      if (e.pointerType === 'mouse' && !this.drag && this.hover >= 0) {
        this.hover = -1;
        this.draw();
      }
    });
    canvas.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    canvas.addEventListener('dblclick', () => this.resetView());
    new MutationObserver(() => this.draw()).observe(document.documentElement, { attributeFilter: ['data-theme'] });
  }

  set(points: HistoryPoint[], range: Range, mode: ChartMode, period: Period | null = null) {
    // A refresh of the same view keeps where it was panned to and the day pointed at; another range starts afresh.
    const window = range === 'Custom' ? period : null;
    const sameView = range === this.range && mode === this.mode && JSON.stringify(window) === JSON.stringify(this.period);
    const atEnd = this.view.end >= this.all.length - 1;
    const grew = points.length - this.all.length;
    this.all = points;
    this.range = range;
    this.mode = mode;
    this.period = window;
    if (!sameView || this.view.end < 0) {
      this.resetView();
      return;
    }
    // New days arriving keep a view on the latest day on it.
    if (atEnd && grew > 0) {
      this.setView(this.view.start + grew, this.view.end + grew);
    } else {
      this.setView(this.view.start, this.view.end);
    }
  }

  // The range's own stretch: from its first day to the latest, or a custom period's days.
  private defaultView() {
    const { all } = this;
    const last = all.length - 1;
    const first = (from: number) => Math.max(0, all.findIndex((p) => p.t >= from));
    if (this.period) {
      const { from, to } = this.period;
      let end = last;
      while (end > 0 && all[end].t > to) {
        end--;
      }
      return { start: Math.min(first(from), Math.max(0, end)), end: Math.max(0, end) };
    }
    return { start: first(rangeStart(this.range, Date.now()) - DAY), end: last };
  }

  private resetView() {
    const { start, end } = this.defaultView();
    this.hover = -1;
    this.setView(start, end);
  }

  // Shows days `start` to `end`, kept within the history and to at least a week.
  private setView(start: number, end: number) {
    const last = this.all.length - 1;
    const count = Math.min(this.all.length, Math.max(MIN_DAYS, Math.round(end - start + 1)));
    let s = Math.round(start);
    s = Math.max(0, Math.min(last - count + 1, s));
    this.view = { start: s, end: s + count - 1 };
    this.points = this.all.slice(this.view.start, this.view.end + 1);
    if (this.hover >= this.points.length) {
      this.hover = -1;
    }
    this.draw();
  }

  // Whether the view is the range's own, or one panned or zoomed away from it.
  private get moved() {
    const d = this.defaultView();
    return d.start !== this.view.start || d.end !== this.view.end;
  }

  private onDown(e: PointerEvent) {
    if (e.pointerType === 'mouse' && e.button !== 0) {
      return;
    }
    // Keeps the drag going when the pointer leaves the chart; a pointer the browser no longer tracks can't be captured.
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // The drag still works while the pointer stays over the chart.
    }
    if (e.pointerType !== 'mouse') {
      this.touches.set(e.pointerId, e.offsetX);
    }
    if (this.touches.size === 2) {
      const [a, b] = [...this.touches.values()];
      const l = this.layout;
      const anchor = l ? this.view.start + ((Math.min(a, b) + Math.abs(a - b) / 2 - l.left) / (l.right - l.left)) * (this.points.length - 1) : 0;
      this.pinch = { gap: Math.max(20, Math.abs(a - b)), start: this.view.start, end: this.view.end, anchor };
      this.drag = null;
      return;
    }
    this.drag = { x: e.offsetX, start: this.view.start, end: this.view.end, moved: false };
  }

  private onMove(e: PointerEvent) {
    if (this.touches.has(e.pointerId)) {
      this.touches.set(e.pointerId, e.offsetX);
    }
    if (this.pinch && this.touches.size === 2) {
      const [a, b] = [...this.touches.values()];
      const { gap, start, end, anchor } = this.pinch;
      const scale = gap / Math.max(20, Math.abs(a - b));
      const count = (end - start + 1) * scale;
      const f = (anchor - start) / Math.max(1, end - start);
      this.setView(anchor - f * (count - 1), anchor - f * (count - 1) + count - 1);
      return;
    }
    if (this.drag) {
      const dx = e.offsetX - this.drag.x;
      if (!this.drag.moved && Math.abs(dx) < 4) {
        return;
      }
      this.drag.moved = true;
      this.canvas.classList.add('panning');
      this.hover = -1;
      const shift = -dx * ((this.drag.end - this.drag.start) / Math.max(1, (this.layout?.right ?? 1) - (this.layout?.left ?? 0)));
      this.setView(this.drag.start + shift, this.drag.end + shift);
      return;
    }
    if (e.pointerType === 'mouse') {
      this.pointAt(e.offsetX);
    }
  }

  // A tap or click that didn't pan points at the day under it.
  private onUp(e: PointerEvent) {
    this.touches.delete(e.pointerId);
    if (this.touches.size < 2) {
      this.pinch = null;
    }
    if (this.drag && !this.drag.moved && e.type === 'pointerup') {
      this.pointAt(e.offsetX);
    }
    this.drag = null;
    this.canvas.classList.remove('panning');
  }

  // Zooms around the day under the pointer: in on a scroll up, out on a scroll down.
  private onWheel(e: WheelEvent) {
    const l = this.layout;
    if (!l || this.all.length < 2) {
      return;
    }
    e.preventDefault();
    const { start, end } = this.view;
    const count = end - start + 1;
    const next = count * (e.deltaY > 0 ? 1.15 : 1 / 1.15);
    const f = Math.max(0, Math.min(1, (e.offsetX - l.left) / (l.right - l.left)));
    const anchor = start + f * (count - 1);
    this.setView(anchor - f * (next - 1), anchor - f * (next - 1) + next - 1);
  }

  private get theme(): Theme {
    return document.documentElement.dataset.theme === 'light' ? lightTheme : darkTheme;
  }

  // What the line follows, and what it is measured against: the money invested, or break-even.
  private top(p: HistoryPoint) {
    return this.mode === 'gain' ? p.value - p.invested : p.value;
  }

  private base(p: HistoryPoint) {
    return this.mode === 'gain' ? 0 : p.invested;
  }

  // The range's result: the gain at its end against the gain at its start, which leaves out money added or taken out.
  private result() {
    const { points } = this;
    const [a, b] = [points[0], points[points.length - 1]];
    return b.value - b.invested - (a.value - a.invested);
  }

  private x(i: number, l: Layout) {
    const n = this.points.length;
    return l.left + (n > 1 ? (i / (n - 1)) * (l.right - l.left) : (l.right - l.left) / 2);
  }

  private y(v: number, l: Layout) {
    return l.top + ((l.hi - v) / (l.hi - l.lo)) * (l.bottom - l.top);
  }

  private pointAt(offsetX: number) {
    const n = this.points.length;
    const l = this.layout;
    if (n === 0 || !l) {
      return;
    }
    const f = (offsetX - l.left) / (l.right - l.left);
    const i = Math.max(0, Math.min(n - 1, Math.round(f * (n - 1))));
    if (i !== this.hover) {
      this.hover = i;
      this.draw();
    }
  }

  // Round value ticks spanning every point with a little air, and the axis as wide as its widest label.
  private measure(ctx: CanvasRenderingContext2D, w: number, h: number): Layout {
    let lo = Infinity;
    let hi = -Infinity;
    for (const p of this.points) {
      lo = Math.min(lo, this.top(p), this.base(p));
      hi = Math.max(hi, this.top(p), this.base(p));
    }
    if (hi - lo < 1e-9) {
      hi += Math.max(1, Math.abs(hi) * 0.01);
      lo -= Math.max(1, Math.abs(lo) * 0.01);
    }
    const step = niceStep(hi - lo, Math.max(2, Math.min(MAX_TICKS, Math.floor((h - PAD.top - PAD.bottom) / MIN_TICK_GAP))));
    const air = (hi - lo) * 0.06;
    lo = Math.floor((lo - air) / step) * step;
    hi = Math.ceil((hi + air) / step) * step;
    const largest = Math.max(Math.abs(lo), Math.abs(hi));
    const last = this.points[this.points.length - 1];
    let widest = Math.max(
      ctx.measureText(axisMoney(this.top(last), step / 10, largest)).width,
      ctx.measureText(axisMoney(last.invested, step / 10, largest)).width,
    );
    for (let v = lo; v <= hi + step / 2; v += step) {
      widest = Math.max(widest, ctx.measureText(axisMoney(v, step, largest)).width);
    }
    const right = w - PAD.right - widest - AXIS_GAP;
    return { w, h, left: PAD.left, right, top: PAD.top, bottom: h - PAD.bottom, lo, hi, step, largest };
  }

  draw() {
    const { canvas, points } = this;
    // Its size comes from the page: a strip in the panel, the whole window when full screen.
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!w || !h) {
      return;
    }
    const dpr = window.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d')!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    this.renderReadout();
    if (points.length === 0) {
      this.layout = null;
      this.legend.textContent = '';
      return;
    }
    ctx.font = `${FONT_SIZE}px ${FONT_FAMILY}`;
    const l = this.measure(ctx, w, h);
    this.layout = l;
    const theme = this.theme;
    this.drawGrid(ctx, l, theme);
    if (this.mode === 'gain') {
      this.drawBaseline(ctx, l, theme);
    } else {
      this.drawValue(ctx, l, theme);
    }
    // Only on a chart tall enough to need them: full screen. In the panel's strip they'd only crowd it.
    if (l.h >= LABELLED_HEIGHT) {
      this.drawLineLabels(ctx, l, theme);
    }
    // Pointing at a day tags that day's values in place of the latest ones.
    if (this.hover >= 0) {
      this.drawCrosshair(ctx, l, theme);
    } else {
      this.drawLastTag(ctx, l, theme);
    }
    this.renderLegend(theme);
  }

  // The lines' keys in their own colours.
  private renderLegend(theme: Theme) {
    const key = (color: string, dashed: boolean) => `<span class="pf-key${dashed ? ' dashed' : ''}" style="border-color: ${color}"></span>`;
    const dashed = this.mode === 'gain' ? 'Break-even' : 'Invested';
    this.legend.innerHTML = `${key(theme.up, false)}In profit${key(theme.down, false)}In loss${key(theme.textMuted, true)}${dashed}`;
  }

  private drawGrid(ctx: CanvasRenderingContext2D, l: Layout, theme: Theme) {
    const first = this.points[0].t;
    const last = this.points[this.points.length - 1].t;
    const { ticks, weeks } = timeTicks(first, last, l.right - l.left);
    const at = (t: number) => l.left + ((t - first) / Math.max(1, last - first)) * (l.right - l.left);
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let v = l.lo; v <= l.hi + l.step / 2; v += l.step) {
      const y = Math.round(this.y(v, l)) + 0.5;
      ctx.moveTo(l.left, y);
      ctx.lineTo(l.right, y);
    }
    for (const tick of ticks) {
      const x = Math.round(at(tick.t)) + 0.5;
      ctx.moveTo(x, l.top);
      ctx.lineTo(x, l.bottom);
    }
    ctx.stroke();
    ctx.fillStyle = theme.textMuted;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let v = l.lo; v <= l.hi + l.step / 2; v += l.step) {
      ctx.fillText(axisMoney(v, l.step, l.largest), l.right + AXIS_GAP, this.y(v, l));
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    let lastRight = -Infinity;
    for (const tick of ticks) {
      const label = tickLabel(tick, weeks);
      ctx.font = `${tick.major ? '600 ' : ''}${FONT_SIZE}px ${FONT_FAMILY}`;
      const x = at(tick.t);
      const half = ctx.measureText(label).width / 2;
      if (x - half >= lastRight + 8 && x + half <= l.right) {
        ctx.fillStyle = tick.major ? theme.text : theme.textMuted;
        ctx.fillText(label, x, l.h - 6);
        lastRight = x + half;
      }
    }
    ctx.font = `${FONT_SIZE}px ${FONT_FAMILY}`;
  }

  private path(ctx: CanvasRenderingContext2D, l: Layout, pick: (p: HistoryPoint) => number) {
    this.points.forEach((p, i) => {
      const x = this.x(i, l);
      const y = this.y(pick(p), l);
      if (i) {
        ctx.lineTo(x, y);
      } else {
        ctx.moveTo(x, y);
      }
    });
  }

  // The value against the money invested: each stretch green while it's above (in profit then) and red while below,
  // the gap between the two shaded to match, and the money invested dashed.
  private drawValue(ctx: CanvasRenderingContext2D, l: Layout, theme: Theme) {
    const { points } = this;
    const ahead = (i: number) => points[i].value - points[i].invested + points[i + 1].value - points[i + 1].invested >= 0;
    for (const up of [true, false]) {
      ctx.beginPath();
      for (let i = 0; i + 1 < points.length; i++) {
        if (ahead(i) !== up) {
          continue;
        }
        const [xa, xb] = [this.x(i, l), this.x(i + 1, l)];
        ctx.moveTo(xa, this.y(points[i].value, l));
        ctx.lineTo(xb, this.y(points[i + 1].value, l));
        ctx.lineTo(xb, this.y(points[i + 1].invested, l));
        ctx.lineTo(xa, this.y(points[i].invested, l));
        ctx.closePath();
      }
      ctx.fillStyle = withAlpha(up ? theme.up : theme.down, 0.14);
      ctx.fill();
    }
    ctx.lineJoin = 'round';
    ctx.strokeStyle = theme.textMuted;
    ctx.lineWidth = 1.25;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    this.path(ctx, l, (p) => p.invested);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    for (const up of [true, false]) {
      ctx.strokeStyle = up ? theme.up : theme.down;
      ctx.beginPath();
      for (let i = 0; i + 1 < points.length; i++) {
        if (ahead(i) === up) {
          ctx.moveTo(this.x(i, l), this.y(points[i].value, l));
          ctx.lineTo(this.x(i + 1, l), this.y(points[i + 1].value, l));
        }
      }
      ctx.stroke();
    }
    ctx.lineCap = 'butt';
    if (points.length === 1) {
      ctx.fillStyle = points[0].value >= points[0].invested ? theme.up : theme.down;
      ctx.beginPath();
      ctx.arc(this.x(0, l), this.y(points[0].value, l), 3, 0, 2 * Math.PI);
      ctx.fill();
    }
  }

  // Gain against break-even: green and filled above it, red below, split exactly at the zero line.
  private drawBaseline(ctx: CanvasRenderingContext2D, l: Layout, theme: Theme) {
    const zero = this.y(0, l);
    ctx.strokeStyle = theme.textMuted;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(l.left, Math.round(zero) + 0.5);
    ctx.lineTo(l.right, Math.round(zero) + 0.5);
    ctx.stroke();
    ctx.setLineDash([]);
    for (const up of [true, false]) {
      const color = up ? theme.up : theme.down;
      ctx.save();
      ctx.beginPath();
      ctx.rect(l.left - 2, up ? 0 : zero, l.right - l.left + 4, up ? zero : l.h - zero);
      ctx.clip();
      const fade = ctx.createLinearGradient(0, up ? l.top : l.bottom, 0, zero);
      fade.addColorStop(0, withAlpha(color, 0.24));
      fade.addColorStop(1, withAlpha(color, 0.02));
      ctx.beginPath();
      this.path(ctx, l, (p) => this.top(p));
      ctx.lineTo(this.x(this.points.length - 1, l), zero);
      ctx.lineTo(this.x(0, l), zero);
      ctx.closePath();
      ctx.fillStyle = fade;
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      ctx.beginPath();
      this.path(ctx, l, (p) => this.top(p));
      ctx.stroke();
      ctx.restore();
    }
  }

  // Each line named at its right end, so the chart reads without the legend: "Value" in its colour, "Invested" in
  // grey on the dashed line (or "Break-even" on the Gain view's zero line). The two are kept apart, the higher line's
  // name above it and the lower's below.
  private drawLineLabels(ctx: CanvasRenderingContext2D, l: Layout, theme: Theme) {
    const last = this.points[this.points.length - 1];
    const lineY = this.y(this.top(last), l);
    const baseY = this.y(this.base(last), l);
    const lineAbove = lineY <= baseY;
    const named = [
      { text: this.mode === 'gain' ? 'Profit' : 'Value', y: lineY, above: lineAbove, color: last.value >= last.invested ? theme.up : theme.down },
      { text: this.mode === 'gain' ? 'Break-even' : 'Invested', y: baseY, above: !lineAbove, color: theme.textMuted },
    ];
    ctx.font = `600 ${FONT_SIZE}px ${FONT_FAMILY}`;
    ctx.textAlign = 'right';
    ctx.lineJoin = 'round';
    for (const n of named) {
      const y = Math.max(l.top + FONT_SIZE, Math.min(l.bottom - 3, n.y + (n.above ? -6 : FONT_SIZE + 4)));
      ctx.textBaseline = 'alphabetic';
      ctx.strokeStyle = theme.background;
      ctx.lineWidth = 3;
      ctx.strokeText(n.text, l.right - 6, y);
      ctx.fillStyle = n.color;
      ctx.fillText(n.text, l.right - 6, y);
    }
    ctx.font = `${FONT_SIZE}px ${FONT_FAMILY}`;
  }

  // A tag on the axis on a label's background, as the price chart marks values there.
  private tag(ctx: CanvasRenderingContext2D, l: Layout, y: number, text: string, bg: string, fg: string) {
    const height = FONT_SIZE + 8;
    const top = Math.max(0, Math.min(l.h - height, y - height / 2));
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.roundRect(l.right + 2, top, l.w - l.right - 2, height, 3);
    ctx.fill();
    ctx.fillStyle = fg;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, l.right + AXIS_GAP, top + height / 2 + 0.5);
  }

  // The value's tag and, on the Value view, the money invested's, in its line's grey; pulled apart when they'd overlap,
  // each keeping its side.
  private tagPair(ctx: CanvasRenderingContext2D, l: Layout, p: HistoryPoint, theme: Theme) {
    const value = { y: this.y(this.top(p), l), text: axisMoney(this.top(p), l.step / 10, l.largest) };
    const color = p.value >= p.invested ? theme.up : theme.down;
    if (this.mode === 'gain') {
      this.tag(ctx, l, value.y, value.text, color, '#ffffff');
      return;
    }
    const putIn = { y: this.y(p.invested, l), text: axisMoney(p.invested, l.step / 10, l.largest) };
    const height = FONT_SIZE + 8;
    const gap = Math.abs(value.y - putIn.y);
    if (gap < height + 2) {
      const middle = (value.y + putIn.y) / 2;
      const half = (height + 2) / 2;
      const valueAbove = value.y <= putIn.y;
      value.y = middle + (valueAbove ? -half : half);
      putIn.y = middle + (valueAbove ? half : -half);
    }
    this.tag(ctx, l, putIn.y, putIn.text, theme.textMuted, theme.background);
    this.tag(ctx, l, value.y, value.text, color, '#ffffff');
  }

  // The latest day's values, tagged on the axis, with a dotted line across from the value's end.
  private drawLastTag(ctx: CanvasRenderingContext2D, l: Layout, theme: Theme) {
    const last = this.points[this.points.length - 1];
    const y = Math.round(this.y(this.top(last), l)) + 0.5;
    ctx.strokeStyle = withAlpha(last.value >= last.invested ? theme.up : theme.down, 0.6);
    ctx.lineWidth = 1;
    ctx.setLineDash([1, 3]);
    ctx.beginPath();
    ctx.moveTo(this.x(this.points.length - 1, l), y);
    ctx.lineTo(l.right, y);
    ctx.stroke();
    ctx.setLineDash([]);
    this.tagPair(ctx, l, last, theme);
  }

  private drawCrosshair(ctx: CanvasRenderingContext2D, l: Layout, theme: Theme) {
    const p = this.points[this.hover];
    const x = Math.round(this.x(this.hover, l)) + 0.5;
    const y = this.y(this.top(p), l);
    ctx.strokeStyle = theme.crosshair;
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(x, l.top);
    ctx.lineTo(x, l.bottom);
    ctx.moveTo(l.left, Math.round(y) + 0.5);
    ctx.lineTo(l.right, Math.round(y) + 0.5);
    ctx.stroke();
    ctx.setLineDash([]);
    // The value's dot, ringed in the background colour so it stands clear of the lines beneath.
    const dot = (cy: number, color: string, r: number) => {
      ctx.fillStyle = theme.background;
      ctx.beginPath();
      ctx.arc(x, cy, r + 2, 0, 2 * Math.PI);
      ctx.fill();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, cy, r, 0, 2 * Math.PI);
      ctx.fill();
    };
    dot(y, p.value >= p.invested ? theme.up : theme.down, 4);
    this.tagPair(ctx, l, p, theme);
    const label = readoutDate(p.t);
    const width = ctx.measureText(label).width + 12;
    const left = Math.max(l.left, Math.min(l.right - width, x - width / 2));
    ctx.fillStyle = theme.labelBg;
    ctx.beginPath();
    ctx.roundRect(left, l.bottom + 3, width, FONT_SIZE + 6, 3);
    ctx.fill();
    ctx.fillStyle = theme.labelText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, left + width / 2, l.bottom + 3 + (FONT_SIZE + 6) / 2 + 0.5);
  }

  // Two lines, always both, so the chart below never moves. The first says where the portfolio stood: its value
  // against the money invested, and the profit between them. The second says what moved it: the market, as the change
  // in profit, apart from the money the trades put in or took out.
  private renderReadout() {
    const { points } = this;
    if (points.length === 0) {
      this.readout.innerHTML = '';
      return;
    }
    const line = (first: string, second: string) => `<span>${first}</span><span>${second}</span>`;
    const market = (v: number) => `Market <b class="${tone(v)}">${signedDollars(v)}</b>`;
    const profit = (p: HistoryPoint) => p.value - p.invested;
    if (this.hover >= 0) {
      const p = points[this.hover];
      const before = points[this.hover - 1];
      const moved = before ? profit(p) - profit(before) : 0;
      const stood =
        this.mode === 'gain'
          ? `${readoutDate(p.t)} · profit <strong class="${tone(profit(p))}">${signedMoney(profit(p))}</strong>`
          : `${readoutDate(p.t)} · <strong>${money(p.value)}</strong> · invested ${money(p.invested)} · ` +
            `<b class="${tone(profit(p))}">${signedMoney(profit(p))}</b>`;
      this.readout.innerHTML = line(stood, `${market(moved)} · ${p.flows ? flowsText(p.flows) : 'no trades'}`);
      return;
    }
    const b = points[points.length - 1];
    let into = 0;
    let out = 0;
    for (const p of points.slice(1)) {
      for (const f of p.flows ?? []) {
        if (f.side === 'buy') {
          into += f.amount;
        } else {
          out += f.amount;
        }
      }
    }
    // A view moved by hand names no period: its dates are on the axis, and the line has to fit a phone.
    const over = this.moved
      ? ''
      : this.period
        ? `${readoutDate(this.period.from)} – ${readoutDate(this.period.to)}`
        : this.range === 'All'
          ? 'All time'
          : this.range;
    const stood =
      this.mode === 'gain'
        ? `Profit now <strong class="${tone(profit(b))}">${signedMoney(profit(b))}</strong>`
        : `<strong>${money(b.value)}</strong> · invested ${money(b.invested)} · <b class="${tone(profit(b))}">${signedMoney(profit(b))}</b>`;
    this.readout.innerHTML = line(stood, `${over ? `${over}: ` : ''}${market(this.result())} · in ${dollars(into)} · out ${dollars(out)}`);
  }
}
