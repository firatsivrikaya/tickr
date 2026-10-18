import type { Candle } from '../data/types';
import {
  indicatorById,
  type IndicatorDef,
  type IndicatorOutput,
  type IndicatorSeries,
  type Marker,
  type Ray,
} from '../indicators/registry';
import { distToSegment, newId, type Drawing, type Handle, type Tool } from './drawings';
import {
  chooseTimeStep,
  formatCrosshairTime,
  formatPrice,
  formatTimeTick,
  formatVolume,
  pricePrecision,
  stepPrecision,
  timeBucket,
} from './format';
import { PriceScale, TimeScale, priceTicks } from './scales';
import { darkTheme, type Theme } from './theme';

export type ChartType = 'candles' | 'bars' | 'line' | 'area';

export interface ChartCallbacks {
  onNeedHistory?: () => void;
  onDrawingsChange?: (drawings: Drawing[]) => void;
  onToolChange?: (tool: Tool) => void;
}

interface ActiveIndicator {
  def: IndicatorDef;
  out: IndicatorOutput;
}

interface SubPane {
  ind: ActiveIndicator;
  scale: PriceScale;
}

type DragState =
  | { kind: 'pan'; lastX: number; lastY: number; scale: PriceScale }
  | { kind: 'priceAxis'; scale: PriceScale; lastY: number }
  | { kind: 'timeAxis'; lastX: number }
  | { kind: 'drawing'; drawing: Drawing; handle: Handle; startIdx: number; startPrice: number; orig: Drawing };

type Region = { kind: 'plot'; scale: PriceScale } | { kind: 'priceAxis'; scale: PriceScale } | { kind: 'timeAxis' };

const TIME_AXIS_H = 28;
const FONT_FAMILY = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const FONT = `11px ${FONT_FAMILY}`;
const FONT_BOLD = `600 12px ${FONT_FAMILY}`;
const HISTORY_THRESHOLD = 40;

const crisp = (v: number) => Math.round(v) + 0.5;

export class Chart {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly ro: ResizeObserver;
  private dpr = 1;
  private width = 0;
  private height = 0;
  private axisW = 64;
  private plotW = 0;
  private plotH = 0;

  private candles: Candle[] = [];
  private intervalMs = 3_600_000;
  private title = '';
  private precision = 2;
  private chartType: ChartType = 'candles';
  private theme: Theme = darkTheme;
  private showVolume = true;

  private readonly time = new TimeScale();
  private readonly main = new PriceScale(0.1, 0.14);
  private overlays: ActiveIndicator[] = [];
  private subs: SubPane[] = [];

  private drawings: Drawing[] = [];
  private tool: Tool = 'cursor';
  private draft: Extract<Drawing, { kind: 'trend' }> | null = null;
  private draftOrigin: { x: number; y: number } | null = null;
  private selectedId: string | null = null;
  private hoverHit: { drawing: Drawing; handle: Handle } | null = null;

  private hover: { x: number; y: number } | null = null;
  private drag: DragState | null = null;
  private frame = 0;

  constructor(
    private readonly container: HTMLElement,
    private readonly callbacks: ChartCallbacks = {},
  ) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'chart-canvas';
    container.appendChild(this.canvas);
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D is not supported');
    this.ctx = ctx;

    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerUp);
    this.canvas.addEventListener('pointerleave', this.onPointerLeave);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.canvas.addEventListener('dblclick', this.onDoubleClick);
    window.addEventListener('keydown', this.onKeyDown);

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    this.resize();
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    this.ro.disconnect();
    window.removeEventListener('keydown', this.onKeyDown);
    this.canvas.remove();
  }

  setData(candles: Candle[], intervalMs: number) {
    this.candles = candles.slice();
    this.intervalMs = intervalMs;
    const last = candles[candles.length - 1];
    this.precision = last ? pricePrecision(last.close) : 2;
    this.main.auto = true;
    this.time.scrollToEnd(candles.length);
    this.recompute();
    this.invalidate();
  }

  prependData(older: Candle[]) {
    const first = this.candles[0];
    const fresh = first ? older.filter((c) => c.time < first.time) : older;
    if (fresh.length === 0) return;
    this.candles = fresh.concat(this.candles);
    this.time.rightIndex += fresh.length;
    if (this.drag?.kind === 'drawing') this.drag.startIdx += fresh.length;
    this.recompute();
    this.invalidate();
  }

  update(c: Candle) {
    const n = this.candles.length;
    const last = this.candles[n - 1];
    if (!last || c.time < last.time) return;
    if (c.time === last.time) {
      this.candles[n - 1] = c;
    } else {
      const following = this.time.rightIndex >= n - 1;
      this.candles.push(c);
      if (following) this.time.rightIndex += 1;
    }
    this.recompute();
    this.invalidate();
  }

  lastCandle(): Candle | undefined {
    return this.candles[this.candles.length - 1];
  }

  firstCandle(): Candle | undefined {
    return this.candles[0];
  }

  setTitle(title: string) {
    this.title = title;
    this.invalidate();
  }

  setIndicators(ids: string[]) {
    const defs = ids.map(indicatorById).filter((d): d is IndicatorDef => !!d);
    const make = (def: IndicatorDef): ActiveIndicator => ({ def, out: def.compute(this.candles, this.computeContext()) });
    this.overlays = defs.filter((d) => d.overlay).map(make);
    this.subs = defs.filter((d) => !d.overlay).map((def) => ({ ind: make(def), scale: new PriceScale(0.12, 0.08) }));
    this.invalidate();
  }

  setChartType(type: ChartType) {
    this.chartType = type;
    this.invalidate();
  }

  setVolumeVisible(visible: boolean) {
    this.showVolume = visible;
    this.invalidate();
  }

  setTheme(theme: Theme) {
    this.theme = theme;
    this.invalidate();
  }

  setTool(tool: Tool) {
    this.tool = tool;
    this.draft = null;
    this.draftOrigin = null;
    this.canvas.style.cursor = tool === 'cursor' ? 'default' : 'crosshair';
    this.callbacks.onToolChange?.(tool);
    this.invalidate();
  }

  setDrawings(drawings: Drawing[]) {
    this.drawings = drawings.map((d) => ({ ...d }));
    this.selectedId = null;
    this.hoverHit = null;
    this.invalidate();
  }

  clearDrawings() {
    this.setDrawings([]);
    this.callbacks.onDrawingsChange?.([]);
  }

  resetView() {
    this.time.barSpacing = 8;
    this.time.scrollToEnd(this.candles.length);
    this.main.auto = true;
    for (const s of this.subs) s.scale.auto = true;
    this.invalidate();
  }

  private computeContext() {
    return { intervalMs: this.intervalMs };
  }

  private recompute() {
    const ctx = this.computeContext();
    for (const o of this.overlays) o.out = o.def.compute(this.candles, ctx);
    for (const s of this.subs) s.ind.out = s.ind.def.compute(this.candles, ctx);
  }

  private invalidate() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  private resize() {
    const rect = this.container.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.width = Math.max(0, Math.floor(rect.width));
    this.height = Math.max(0, Math.floor(rect.height));
    this.canvas.width = Math.round(this.width * this.dpr);
    this.canvas.height = Math.round(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    // Resizing clears the canvas, so repaint synchronously to avoid a flash.
    this.render();
  }

  private layout() {
    const { ctx } = this;
    ctx.font = FONT;
    const last = this.lastCandle();
    const sample = formatPrice(last ? last.close * 1.5 : 1000, this.precision);
    this.axisW = Math.ceil(Math.max(44, ctx.measureText(sample).width) + 20);
    this.plotW = Math.max(0, this.width - this.axisW);
    this.plotH = Math.max(0, this.height - TIME_AXIS_H);
    this.time.width = this.plotW;

    const subH = this.subs.length ? Math.min(160, Math.floor(this.plotH * 0.2)) : 0;
    const mainH = this.plotH - subH * this.subs.length;
    this.main.top = 0;
    this.main.height = mainH;
    this.subs.forEach((s, k) => {
      s.scale.top = mainH + k * subH;
      s.scale.height = subH;
    });
  }

  private autoscale(from: number, to: number) {
    const c = this.candles;
    if (this.main.auto) {
      const closeOnly = this.chartType === 'line' || this.chartType === 'area';
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = from; i <= to; i++) {
        lo = Math.min(lo, closeOnly ? c[i].close : c[i].low);
        hi = Math.max(hi, closeOnly ? c[i].close : c[i].high);
      }
      for (const o of this.overlays) {
        if (o.out.autoscale === false) continue;
        for (const s of o.out.series) [lo, hi] = extend(s.values, from, to, lo, hi);
      }
      this.main.fit(lo, hi);
    }
    for (const sub of this.subs) {
      if (!sub.scale.auto) continue;
      const fixed = sub.ind.out.range;
      if (fixed) {
        sub.scale.fit(fixed[0], fixed[1]);
        continue;
      }
      let lo = Infinity;
      let hi = -Infinity;
      for (const s of sub.ind.out.series) {
        if (s.style === 'histogram') [lo, hi] = [Math.min(lo, 0), Math.max(hi, 0)];
        [lo, hi] = extend(s.values, from, to, lo, hi);
      }
      sub.scale.fit(lo, hi);
    }
  }

  private render() {
    const { ctx, theme, dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = theme.background;
    ctx.fillRect(0, 0, this.width, this.height);
    if (this.width === 0 || this.height === 0) return;

    this.layout();
    const n = this.candles.length;
    if (n === 0) {
      ctx.fillStyle = theme.textMuted;
      ctx.font = FONT_BOLD;
      ctx.textAlign = 'center';
      ctx.fillText('Loading…', this.plotW / 2, this.plotH / 2);
      ctx.textAlign = 'left';
      return;
    }

    const [from, to] = this.time.visibleRange(n);
    this.autoscale(from, to);

    const timeTicks = this.timeTicks(from, to);
    ctx.strokeStyle = theme.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (const t of timeTicks) {
      ctx.moveTo(crisp(t.x), 0);
      ctx.lineTo(crisp(t.x), this.plotH);
    }
    ctx.stroke();

    const mainTicks = priceTicks(this.main.min, this.main.max, this.main.height);
    this.horizontalGrid(this.main, mainTicks.ticks);
    this.clip(this.main, () => {
      if (this.showVolume) this.drawVolume(from, to);
      this.drawPriceSeries(from, to);
      for (const o of this.overlays) this.drawIndicator(o.out, this.main, from, to);
      this.drawLastPriceLine();
      this.drawDrawings();
    });

    const subTicks = this.subs.map((s) => {
      const t = priceTicks(s.scale.min, s.scale.max, s.scale.height);
      this.horizontalGrid(s.scale, t.ticks);
      this.clip(s.scale, () => this.drawIndicator(s.ind.out, s.scale, from, to));
      return t;
    });

    ctx.strokeStyle = theme.border;
    ctx.beginPath();
    for (const s of this.subs) {
      ctx.moveTo(0, crisp(s.scale.top));
      ctx.lineTo(this.width, crisp(s.scale.top));
    }
    ctx.moveTo(crisp(this.plotW), 0);
    ctx.lineTo(crisp(this.plotW), this.plotH);
    ctx.moveTo(0, crisp(this.plotH));
    ctx.lineTo(this.width, crisp(this.plotH));
    ctx.stroke();

    this.priceAxisLabels(this.main, mainTicks.ticks, stepPrecision(mainTicks.step));
    this.subs.forEach((s, k) => this.priceAxisLabels(s.scale, subTicks[k].ticks, stepPrecision(subTicks[k].step)));
    ctx.fillStyle = theme.text;
    ctx.font = FONT;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const tag = this.crosshairTimeTag();
    for (const t of timeTicks) {
      if (tag && Math.abs(t.x - tag.x) < tag.w / 2 + 24) continue;
      ctx.fillText(t.label, t.x, this.plotH + TIME_AXIS_H / 2);
    }
    this.axisMarkers();

    this.drawCrosshair();
    this.drawLegends();

    if (this.time.index(0) < HISTORY_THRESHOLD) this.callbacks.onNeedHistory?.();
  }

  private clip(scale: PriceScale, draw: () => void) {
    const { ctx } = this;
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, scale.top, this.plotW, scale.height);
    ctx.clip();
    draw();
    ctx.restore();
  }

  private horizontalGrid(scale: PriceScale, ticks: number[]) {
    const { ctx } = this;
    ctx.strokeStyle = this.theme.grid;
    ctx.beginPath();
    for (const p of ticks) {
      const y = crisp(scale.y(p));
      ctx.moveTo(0, y);
      ctx.lineTo(this.plotW, y);
    }
    ctx.stroke();
  }

  private priceAxisLabels(scale: PriceScale, ticks: number[], precision: number) {
    const { ctx } = this;
    const avoid: number[] = [];
    const last = this.lastCandle();
    if (last && scale === this.main) avoid.push(this.main.y(last.close));
    if (this.hover && this.hover.x < this.plotW && this.hover.y < this.plotH) avoid.push(this.hover.y);

    ctx.fillStyle = this.theme.text;
    ctx.font = FONT;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (const p of ticks) {
      const y = scale.y(p);
      if (y < scale.top + 8 || y > scale.top + scale.height - 8) continue;
      if (avoid.some((a) => Math.abs(a - y) < 14)) continue;
      ctx.fillText(formatPrice(p, precision), this.plotW + 8, y);
    }
  }

  private timeTicks(from: number, to: number) {
    const step = chooseTimeStep(this.time.barSpacing, this.intervalMs);
    const out: { x: number; label: string }[] = [];
    let prevKey = from > 0 ? timeBucket(this.candles[from - 1].time, step) : NaN;
    let lastX = -Infinity;
    for (let i = from; i <= to; i++) {
      const t = this.candles[i].time;
      const key = timeBucket(t, step);
      if (key !== prevKey) {
        const x = this.time.x(i);
        if (x - lastX >= 60 && x > 20 && x < this.plotW - 20) {
          out.push({ x, label: formatTimeTick(t, step) });
          lastX = x;
        }
      }
      prevKey = key;
    }
    return out;
  }

  private drawVolume(from: number, to: number) {
    const { ctx, theme } = this;
    let max = 0;
    for (let i = from; i <= to; i++) max = Math.max(max, this.candles[i].volume);
    if (max <= 0) return;
    const bottom = this.main.top + this.main.height;
    const h = this.main.height * 0.18;
    const w = Math.max(1, Math.floor(this.time.barSpacing * 0.7));
    for (const up of [true, false]) {
      ctx.fillStyle = up ? theme.upVolume : theme.downVolume;
      for (let i = from; i <= to; i++) {
        const c = this.candles[i];
        if (c.close >= c.open !== up) continue;
        const vh = Math.max(1, (c.volume / max) * h);
        ctx.fillRect(Math.round(this.time.x(i) - w / 2), Math.round(bottom - vh), w, Math.ceil(vh));
      }
    }
  }

  private drawPriceSeries(from: number, to: number) {
    const { ctx, theme, main, time } = this;
    const c = this.candles;

    if (this.chartType === 'line' || this.chartType === 'area') {
      ctx.beginPath();
      for (let i = from; i <= to; i++) {
        const x = time.x(i);
        const y = main.y(c[i].close);
        if (i === from) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      if (this.chartType === 'area') {
        const bottom = main.top + main.height;
        const grad = ctx.createLinearGradient(0, main.top, 0, bottom);
        grad.addColorStop(0, theme.areaTop);
        grad.addColorStop(1, theme.areaBottom);
        ctx.save();
        ctx.lineTo(time.x(to), bottom);
        ctx.lineTo(time.x(from), bottom);
        ctx.closePath();
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.restore();
        ctx.beginPath();
        for (let i = from; i <= to; i++) {
          if (i === from) ctx.moveTo(time.x(i), main.y(c[i].close));
          else ctx.lineTo(time.x(i), main.y(c[i].close));
        }
      }
      ctx.strokeStyle = theme.line;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
      ctx.stroke();
      ctx.lineWidth = 1;
      return;
    }

    let bodyW = Math.max(1, Math.floor(time.barSpacing * 0.72));
    if (bodyW > 2 && bodyW % 2 === 0) bodyW -= 1; // odd width keeps the wick centered
    const tick = Math.max(1, Math.floor(time.barSpacing * 0.35));

    for (const up of [true, false]) {
      ctx.fillStyle = up ? theme.up : theme.down;
      for (let i = from; i <= to; i++) {
        const k = c[i];
        if (k.close >= k.open !== up) continue;
        const x = Math.round(time.x(i));
        const yh = Math.round(main.y(k.high));
        const yl = Math.round(main.y(k.low));
        const yo = Math.round(main.y(k.open));
        const yc = Math.round(main.y(k.close));
        ctx.fillRect(x, yh, 1, Math.max(1, yl - yh));
        if (this.chartType === 'bars') {
          ctx.fillRect(x - tick, yo, tick, 1);
          ctx.fillRect(x + 1, yc, tick, 1);
        } else {
          const top = Math.min(yo, yc);
          ctx.fillRect(x - (bodyW - 1) / 2, top, bodyW, Math.max(1, Math.abs(yc - yo)));
        }
      }
    }
  }

  private drawIndicator(out: IndicatorOutput, scale: PriceScale, from: number, to: number) {
    const { ctx, time } = this;
    const a = Math.max(0, from - 1);
    const b = Math.min(this.candles.length - 1, to + 1);

    if (out.fillBand && out.series.length >= 2) {
      const upper = out.series[0].values;
      const lower = out.series[out.series.length - 1].values;
      let start = a;
      while (start <= b && !(Number.isFinite(upper[start]) && Number.isFinite(lower[start]))) start++;
      if (start < b) {
        ctx.beginPath();
        for (let i = start; i <= b; i++) ctx.lineTo(time.x(i), scale.y(upper[i]));
        for (let i = b; i >= start; i--) ctx.lineTo(time.x(i), scale.y(lower[i]));
        ctx.closePath();
        ctx.fillStyle = out.fillBand;
        ctx.fill();
      }
    }

    if (out.levels) {
      ctx.strokeStyle = this.theme.levels;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      for (const l of out.levels) {
        ctx.moveTo(0, crisp(scale.y(l)));
        ctx.lineTo(this.plotW, crisp(scale.y(l)));
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    for (const s of out.series) {
      if (s.style === 'histogram') this.drawHistogram(s, scale, a, b);
      else this.drawLine(s, scale, a, b);
    }
    if (out.rays) this.drawRays(out.rays, scale, b);
    if (out.markers) this.drawMarkers(out.markers, scale, a, b);
  }

  private drawRays(rays: Ray[], scale: PriceScale, to: number) {
    const { ctx } = this;
    ctx.setLineDash([6, 4]);
    for (const r of rays) {
      if (r.index > to) continue;
      const y = crisp(scale.y(r.price));
      ctx.strokeStyle = r.color;
      ctx.beginPath();
      ctx.moveTo(Math.max(0, this.time.x(r.index)), y);
      ctx.lineTo(this.plotW, y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  private drawMarkers(markers: Marker[], scale: PriceScale, from: number, to: number) {
    const { ctx, time } = this;
    const size = Math.max(3, Math.min(6, time.barSpacing * 0.45));
    const showText = time.barSpacing >= 3;
    ctx.font = FONT;
    ctx.textAlign = 'center';
    for (const m of markers) {
      if (m.index < from || m.index > to) continue;
      const x = time.x(m.index);
      const dir = m.position === 'above' ? -1 : 1;
      const tip = scale.y(m.price) + dir * 6;
      const base = tip + dir * size * 1.6;
      ctx.fillStyle = m.color;
      ctx.beginPath();
      ctx.moveTo(x, tip);
      ctx.lineTo(x - size, base);
      ctx.lineTo(x + size, base);
      ctx.closePath();
      ctx.fill();
      if (m.text && showText) {
        ctx.textBaseline = dir < 0 ? 'bottom' : 'top';
        ctx.fillText(m.text, x, base + dir * 3);
      }
    }
  }

  private drawLine(s: IndicatorSeries, scale: PriceScale, from: number, to: number) {
    const { ctx, time } = this;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 1.5;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    let pen = false;
    for (let i = from; i <= to; i++) {
      const v = s.values[i];
      if (!Number.isFinite(v)) {
        pen = false;
        continue;
      }
      if (pen && !(s.stepped && v !== s.values[i - 1])) ctx.lineTo(time.x(i), scale.y(v));
      else ctx.moveTo(time.x(i), scale.y(v));
      pen = true;
    }
    ctx.stroke();
    ctx.lineWidth = 1;
  }

  private drawHistogram(s: IndicatorSeries, scale: PriceScale, from: number, to: number) {
    const { ctx, time } = this;
    const w = Math.max(1, Math.floor(time.barSpacing * 0.6));
    const y0 = scale.y(0);
    for (let i = from; i <= to; i++) {
      const v = s.values[i];
      if (!Number.isFinite(v)) continue;
      const y = scale.y(v);
      ctx.fillStyle = s.colorAt?.(v, i) ?? s.color;
      ctx.fillRect(Math.round(time.x(i) - w / 2), Math.min(y, y0), w, Math.max(1, Math.abs(y - y0)));
    }
  }

  private drawLastPriceLine() {
    const last = this.lastCandle();
    if (!last) return;
    const { ctx } = this;
    const y = crisp(this.main.y(last.close));
    ctx.strokeStyle = last.close >= last.open ? this.theme.up : this.theme.down;
    ctx.setLineDash([2, 3]);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(this.plotW, y);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private drawDrawings() {
    const { ctx, theme, main, time } = this;
    const all: Drawing[] = this.draft ? [...this.drawings, this.draft] : this.drawings;
    for (const d of all) {
      const active = d.id === this.selectedId || d === this.draft;
      const hovered = this.hoverHit?.drawing.id === d.id;
      ctx.strokeStyle = active ? theme.drawingSelected : theme.drawing;
      ctx.lineWidth = active || hovered ? 2 : 1.5;
      ctx.beginPath();
      if (d.kind === 'hline') {
        const y = crisp(main.y(d.price));
        ctx.moveTo(0, y);
        ctx.lineTo(this.plotW, y);
        ctx.stroke();
      } else {
        const x1 = time.x(this.timeToIndex(d.t1));
        const x2 = time.x(this.timeToIndex(d.t2));
        const y1 = main.y(d.p1);
        const y2 = main.y(d.p2);
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        if (active || hovered) {
          ctx.fillStyle = theme.background;
          for (const [x, y] of [
            [x1, y1],
            [x2, y2],
          ]) {
            ctx.beginPath();
            ctx.arc(x, y, 4, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }
        }
      }
    }
    ctx.lineWidth = 1;
  }

  private axisMarkers() {
    const { theme } = this;
    for (const d of this.drawings) {
      if (d.kind !== 'hline') continue;
      const y = this.main.y(d.price);
      if (y < this.main.top || y > this.main.top + this.main.height) continue;
      const active = d.id === this.selectedId;
      this.axisTag(formatPrice(d.price, this.precision), y, active ? theme.drawingSelected : theme.drawing, '#fff');
    }
    const last = this.lastCandle();
    if (last) {
      const y = this.main.y(last.close);
      if (y >= this.main.top && y <= this.main.top + this.main.height) {
        this.axisTag(formatPrice(last.close, this.precision), y, last.close >= last.open ? theme.up : theme.down, '#fff');
      }
    }
  }

  private axisTag(text: string, y: number, bg: string, fg: string) {
    const { ctx } = this;
    const h = 18;
    const top = Math.round(y - h / 2);
    ctx.fillStyle = bg;
    ctx.fillRect(this.plotW + 1, top, this.axisW - 1, h);
    ctx.fillStyle = fg;
    ctx.font = FONT;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, this.plotW + 8, top + h / 2 + 0.5);
  }

  private drawCrosshair() {
    const h = this.hover;
    if (!h || h.x >= this.plotW || h.y >= this.plotH || this.drag?.kind === 'drawing') return;
    const { ctx, theme, time } = this;
    const idx = Math.round(time.index(h.x));
    const x = crisp(time.x(idx));
    const y = crisp(h.y);

    ctx.strokeStyle = theme.crosshair;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, this.plotH);
    ctx.moveTo(0, y);
    ctx.lineTo(this.plotW, y);
    ctx.stroke();
    ctx.setLineDash([]);

    const scale = this.paneAt(h.y);
    const prec = scale === this.main ? this.precision : pricePrecision(Math.max(Math.abs(scale.min), Math.abs(scale.max)));
    this.axisTag(formatPrice(scale.price(h.y), prec), h.y, theme.labelBg, theme.labelText);

    const { text, w } = this.crosshairTimeTag()!;
    const left = Math.max(0, Math.min(this.plotW - w, x - w / 2));
    ctx.fillStyle = theme.labelBg;
    ctx.fillRect(left, this.plotH + 1, w, TIME_AXIS_H - 1);
    ctx.fillStyle = theme.labelText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, left + w / 2, this.plotH + TIME_AXIS_H / 2);
  }

  private crosshairTimeTag() {
    const h = this.hover;
    if (!h || h.x >= this.plotW || h.y >= this.plotH || this.drag?.kind === 'drawing') return null;
    const idx = Math.round(this.time.index(h.x));
    const text = formatCrosshairTime(this.indexToTime(idx), this.intervalMs);
    this.ctx.font = FONT;
    return { x: this.time.x(idx), text, w: this.ctx.measureText(text).width + 16 };
  }

  private drawLegends() {
    const { ctx, theme } = this;
    const n = this.candles.length;
    const h = this.hover;
    const idx =
      h && h.x < this.plotW && h.y < this.plotH ? Math.max(0, Math.min(n - 1, Math.round(this.time.index(h.x)))) : n - 1;
    const c = this.candles[idx];
    const prev = this.candles[idx - 1];
    const color = c.close >= c.open ? theme.up : theme.down;

    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    let x = 10;
    let y = 16;
    const put = (text: string, fill: string, gap = 4, font = FONT) => {
      ctx.font = font;
      ctx.fillStyle = fill;
      ctx.fillText(text, x, y);
      x += ctx.measureText(text).width + gap;
    };

    put(this.title, theme.text, 14, FONT_BOLD);
    for (const [k, v] of [
      ['O', c.open],
      ['H', c.high],
      ['L', c.low],
      ['C', c.close],
    ] as const) {
      put(k, theme.textMuted, 3);
      put(formatPrice(v, this.precision), color, 10);
    }
    const base = prev ? prev.close : c.open;
    const diff = c.close - base;
    put(
      `${diff >= 0 ? '+' : ''}${formatPrice(diff, this.precision)} (${((diff / base) * 100).toFixed(2)}%)`,
      color,
      12,
    );
    put('Vol', theme.textMuted, 3);
    put(formatVolume(c.volume), theme.text);

    for (const o of this.overlays) {
      x = 10;
      y += 18;
      put(o.def.label, theme.textMuted, 8);
      for (const s of o.out.series) put(formatPrice(s.values[idx], this.precision), s.color, 8);
    }

    for (const s of this.subs) {
      x = 10;
      y = s.scale.top + 14;
      put(s.ind.def.label, theme.textMuted, 8);
      const prec = pricePrecision(Math.max(Math.abs(s.scale.min), Math.abs(s.scale.max)));
      for (const series of s.ind.out.series) {
        const v = series.values[idx];
        put(formatPrice(v, prec), series.colorAt && Number.isFinite(v) ? series.colorAt(v, idx) : series.color, 8);
      }
    }
  }

  private indexToTime(i: number) {
    const c = this.candles;
    const n = c.length;
    if (n === 0) return 0;
    if (i <= 0) return c[0].time + i * this.intervalMs;
    if (i >= n - 1) return c[n - 1].time + (i - (n - 1)) * this.intervalMs;
    const lo = Math.floor(i);
    return c[lo].time + (i - lo) * (c[lo + 1].time - c[lo].time);
  }

  private timeToIndex(t: number) {
    const c = this.candles;
    const n = c.length;
    if (n === 0) return 0;
    if (t <= c[0].time) return (t - c[0].time) / this.intervalMs;
    if (t >= c[n - 1].time) return n - 1 + (t - c[n - 1].time) / this.intervalMs;
    let lo = 0;
    let hi = n - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (c[mid].time <= t) lo = mid;
      else hi = mid;
    }
    return lo + (t - c[lo].time) / (c[hi].time - c[lo].time);
  }

  private paneAt(y: number): PriceScale {
    for (const s of this.subs) if (y >= s.scale.top) return s.scale;
    return this.main;
  }

  private regionAt(x: number, y: number): Region {
    if (y >= this.plotH) return { kind: 'timeAxis' };
    const scale = this.paneAt(y);
    return x >= this.plotW ? { kind: 'priceAxis', scale } : { kind: 'plot', scale };
  }

  private hitTest(x: number, y: number): { drawing: Drawing; handle: Handle } | null {
    if (y >= this.main.top + this.main.height || x >= this.plotW) return null;
    for (let k = this.drawings.length - 1; k >= 0; k--) {
      const d = this.drawings[k];
      if (d.kind === 'hline') {
        if (Math.abs(y - this.main.y(d.price)) < 6) return { drawing: d, handle: 'body' };
        continue;
      }
      const x1 = this.time.x(this.timeToIndex(d.t1));
      const x2 = this.time.x(this.timeToIndex(d.t2));
      const y1 = this.main.y(d.p1);
      const y2 = this.main.y(d.p2);
      if (Math.hypot(x - x1, y - y1) < 8) return { drawing: d, handle: 'p1' };
      if (Math.hypot(x - x2, y - y2) < 8) return { drawing: d, handle: 'p2' };
      if (distToSegment(x, y, x1, y1, x2, y2) < 6) return { drawing: d, handle: 'body' };
    }
    return null;
  }

  private pos(e: PointerEvent | WheelEvent | MouseEvent) {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private emitDrawings() {
    this.callbacks.onDrawingsChange?.(this.drawings.map((d) => ({ ...d })));
  }

  private finishDraft() {
    if (!this.draft) return;
    this.drawings.push(this.draft);
    this.selectedId = this.draft.id;
    this.emitDrawings();
    this.setTool('cursor');
  }

  private onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0 || this.candles.length === 0) return;
    this.canvas.setPointerCapture(e.pointerId);
    const { x, y } = this.pos(e);
    const region = this.regionAt(x, y);

    if (region.kind === 'timeAxis') {
      this.drag = { kind: 'timeAxis', lastX: x };
      return;
    }
    if (region.kind === 'priceAxis') {
      region.scale.auto = false;
      this.drag = { kind: 'priceAxis', scale: region.scale, lastY: y };
      return;
    }

    const inMain = region.scale === this.main;
    const t = this.indexToTime(this.time.index(x));
    const p = this.main.price(y);

    if (this.tool === 'hline' && inMain) {
      this.draft = null;
      const d: Drawing = { id: newId(), kind: 'hline', price: p };
      this.drawings.push(d);
      this.selectedId = d.id;
      this.emitDrawings();
      this.setTool('cursor');
      return;
    }
    if (this.tool === 'trend' && inMain) {
      if (this.draft) {
        this.finishDraft();
      } else {
        this.draft = { id: newId(), kind: 'trend', t1: t, p1: p, t2: t, p2: p };
        this.draftOrigin = { x, y };
      }
      this.invalidate();
      return;
    }

    const hit = this.tool === 'cursor' ? this.hitTest(x, y) : null;
    if (hit) {
      this.selectedId = hit.drawing.id;
      this.drag = {
        kind: 'drawing',
        drawing: hit.drawing,
        handle: hit.handle,
        startIdx: this.time.index(x),
        startPrice: p,
        orig: { ...hit.drawing },
      };
    } else {
      this.selectedId = null;
      this.drag = { kind: 'pan', lastX: x, lastY: y, scale: region.scale };
      this.canvas.style.cursor = 'grabbing';
    }
    this.invalidate();
  };

  private onPointerMove = (e: PointerEvent) => {
    const { x, y } = this.pos(e);
    this.hover = { x, y };
    const drag = this.drag;
    const n = this.candles.length;

    if (drag?.kind === 'pan') {
      this.time.pan(x - drag.lastX);
      this.time.constrain(n);
      if (!drag.scale.auto) drag.scale.pan(y - drag.lastY);
      drag.lastX = x;
      drag.lastY = y;
    } else if (drag?.kind === 'timeAxis') {
      this.time.zoom(Math.exp((x - drag.lastX) * 0.008), this.plotW);
      this.time.constrain(n);
      drag.lastX = x;
    } else if (drag?.kind === 'priceAxis') {
      drag.scale.scale(Math.exp((y - drag.lastY) * 0.006));
      drag.lastY = y;
    } else if (drag?.kind === 'drawing') {
      this.moveDrawing(drag, x, y);
    } else {
      if (this.draft) {
        this.draft.t2 = this.indexToTime(this.time.index(x));
        this.draft.p2 = this.main.price(Math.min(y, this.main.top + this.main.height));
      }
      this.hoverHit = this.tool === 'cursor' ? this.hitTest(x, y) : null;
      this.canvas.style.cursor = this.cursorFor(x, y);
    }
    this.invalidate();
  };

  private moveDrawing(drag: Extract<DragState, { kind: 'drawing' }>, x: number, y: number) {
    const d = drag.drawing;
    const o = drag.orig;
    const idx = this.time.index(x);
    const price = this.main.price(y);
    const dIdx = idx - drag.startIdx;
    const dP = price - drag.startPrice;
    if (d.kind === 'hline' && o.kind === 'hline') {
      d.price = o.price + dP;
    } else if (d.kind === 'trend' && o.kind === 'trend') {
      if (drag.handle === 'p1') {
        d.t1 = this.indexToTime(idx);
        d.p1 = price;
      } else if (drag.handle === 'p2') {
        d.t2 = this.indexToTime(idx);
        d.p2 = price;
      } else {
        d.t1 = this.indexToTime(this.timeToIndex(o.t1) + dIdx);
        d.t2 = this.indexToTime(this.timeToIndex(o.t2) + dIdx);
        d.p1 = o.p1 + dP;
        d.p2 = o.p2 + dP;
      }
    }
  }

  private cursorFor(x: number, y: number) {
    const region = this.regionAt(x, y);
    if (region.kind === 'timeAxis') return 'ew-resize';
    if (region.kind === 'priceAxis') return 'ns-resize';
    if (this.tool !== 'cursor') return 'crosshair';
    if (this.hoverHit) return this.hoverHit.handle === 'body' ? 'move' : 'pointer';
    return 'crosshair';
  }

  private onPointerUp = (e: PointerEvent) => {
    if (this.canvas.hasPointerCapture(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    if (this.drag?.kind === 'drawing') this.emitDrawings();
    this.drag = null;

    // A trend line drawn with press-drag-release finishes on release;
    // a click without movement waits for the second click instead.
    if (this.draft && this.draftOrigin) {
      const { x, y } = this.pos(e);
      if (Math.hypot(x - this.draftOrigin.x, y - this.draftOrigin.y) > 6) this.finishDraft();
    }
    const { x, y } = this.pos(e);
    this.canvas.style.cursor = this.cursorFor(x, y);
    this.invalidate();
  };

  private onPointerLeave = () => {
    if (this.drag) return;
    this.hover = null;
    this.hoverHit = null;
    this.invalidate();
  };

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (this.candles.length === 0) return;
    const { x } = this.pos(e);
    const scale = e.deltaMode === 1 ? 16 : 1;
    const dx = e.deltaX * scale;
    const dy = e.deltaY * scale;
    if (Math.abs(dx) > Math.abs(dy) && !e.ctrlKey) {
      this.time.pan(-dx);
    } else {
      this.time.zoom(Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015)), Math.min(x, this.plotW));
    }
    this.time.constrain(this.candles.length);
    this.invalidate();
  };

  private onDoubleClick = (e: MouseEvent) => {
    const { x, y } = this.pos(e);
    const region = this.regionAt(x, y);
    if (region.kind === 'priceAxis') region.scale.auto = true;
    else if (region.kind === 'timeAxis') this.resetView();
    this.invalidate();
  };

  private onKeyDown = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.isContentEditable)) return;
    if (e.key === 'Escape') {
      this.selectedId = null;
      if (this.tool !== 'cursor') this.setTool('cursor');
      this.invalidate();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && this.selectedId) {
      this.drawings = this.drawings.filter((d) => d.id !== this.selectedId);
      this.selectedId = null;
      this.hoverHit = null;
      this.emitDrawings();
      this.invalidate();
    }
  };
}

function extend(values: number[], from: number, to: number, lo: number, hi: number): [number, number] {
  for (let i = from; i <= to; i++) {
    const v = values[i];
    if (Number.isFinite(v)) {
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
  }
  return [lo, hi];
}
