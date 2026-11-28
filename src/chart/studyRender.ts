import {
  guidesOf,
  type Fill,
  type Guide,
  type IndicatorInstance,
  type Marker,
  type Ray,
  type Zone,
} from '../indicators/registry';
import type { VolumeProfile } from '../indicators/profile';
import type { RunnerSeries, StudyRunner } from '../indicators/runner';
import type { WorkerRunner } from '../indicators/workerRunner';
import { gradient } from '../pine/values';
import { inkOn, withAlpha } from './drawings';
import { FONT } from './fonts';
import type { PriceScale, TimeScale } from './scales';
import { drawScriptDrawings, type ScriptView } from './scriptRender';

export type StudyView = ScriptView;
export interface Study {
  inst: IndicatorInstance;
  runner: StudyRunner | WorkerRunner;
}

// Pine's color.green and color.red, which TradingView's RSI fills past its levels with.
const OVERBOUGHT = '#4CAF50';
const OVERSOLD = '#F23645';

const crisp = (v: number) => Math.round(v) + 0.5;
const spans = (a: number[], b: number[], i: number) =>
  Number.isFinite(a[i]) && Number.isFinite(a[i + 1]) && Number.isFinite(b[i]) && Number.isFinite(b[i + 1]);
const parseAlpha = (color: string) => (color.length === 9 && color[0] === '#' ? parseInt(color.slice(7), 16) / 255 : 1);

export function bodyWidth(time: TimeScale) {
  const w = Math.max(1, Math.floor(time.barSpacing * 0.72));
  return w > 2 && w % 2 === 0 ? w - 1 : w; // odd width keeps the wick centered
}

export function drawStudy(v: StudyView, active: Study, scale: PriceScale) {
  const { ctx } = v;
  const { def, series } = active.runner;
  for (const f of def.fills ?? []) {
    // Only series the user hid stop a fill: scripts often fill between plots they don't draw themselves.
    if (active.inst.styles?.[f.a]?.hidden || active.inst.styles?.[f.b]?.hidden) {
      continue;
    }
    if (f.gradient) {
      drawGradientFill(v, series[f.a], series[f.b], series[f.gradient[0]], series[f.gradient[1]], scale);
    } else if (f.colors === undefined) {
      drawFill(v, series[f.a], series[f.b], f, scale);
    } else {
      drawColoredFill(v, series[f.a], series[f.b], series[f.colors]?.colors, scale);
    }
  }

  const guides = def.levels || def.midline !== undefined ? guidesOf(def, active.inst) : null;
  if (def.zone && guides) {
    drawZone(v, active, guides, def.zone, scale);
  }

  if (guides) {
    ctx.setLineDash([4, 4]);
    for (const g of guides) {
      if (g.hidden) {
        continue;
      }
      ctx.strokeStyle = g.color ?? v.theme.levels;
      ctx.globalAlpha = g.mid ? 0.5 : 1;
      ctx.beginPath();
      ctx.moveTo(0, crisp(scale.y(g.value)));
      ctx.lineTo(v.plotW, crisp(scale.y(g.value)));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.setLineDash([]);
  }

  series.forEach((s, k) => {
    const style = styleOf(active, k);
    if (style.hidden) {
      return;
    }
    if (s.style === 'histogram') {
      drawHistogram(v, s, scale, style.color);
    } else if (s.style === 'dots') {
      drawDots(v, s, scale, style.color, style.width);
    } else if (s.style === 'area') {
      drawArea(v, s, scale, style.color);
      drawLine(v, s, scale, style.color, style.width);
    } else if (s.style === 'candles' && s.open !== undefined && series[s.open]) {
      drawSeriesCandles(v, s, series[s.open], scale);
    } else {
      drawLine(v, s, scale, style.color, style.width);
    }
  });
  const [from, to] = seriesRange(v, 0);
  drawRays(v, active.runner.rays, scale, to);
  drawMarkers(v, active.runner.markers, scale, from, to);
  drawMarkers(v, active.runner.tipMarkers, scale, from, to);
  const drawings = active.runner.drawings;
  if (drawings) {
    const shift = active.runner.drawingShift;
    drawScriptDrawings(shift ? { ...v, shift } : v, drawings, scale);
  }
}

// Series an indicator declares hidden (a script's alert conditions, fill helpers) are computed but never drawn.
export function styleOf(a: Study, k: number) {
  const o = a.inst.styles?.[k];
  const s = a.runner.series[k];
  return { color: o?.color, width: o?.width ?? s?.width ?? 1.5, hidden: !!o?.hidden || !!s?.hidden };
}

export function drawProfileRows(
  v: StudyView,
  main: PriceScale,
  p: VolumeProfile,
  left: number,
  right: number,
  width: number,
  fromLeft: boolean,
) {
  const { ctx, theme } = v;
  let max = 0;
  for (let r = 0; r < p.up.length; r++) {
    max = Math.max(max, p.up[r] + p.down[r]);
  }
  if (!(max > 0)) {
    return;
  }
  const colors = [withAlpha(theme.up, 0.2), withAlpha(theme.down, 0.2), withAlpha(theme.up, 0.45), withAlpha(theme.down, 0.45)];
  for (let r = 0; r < p.up.length; r++) {
    const top = main.y(p.low + (r + 1) * p.step);
    const height = main.y(p.low + r * p.step) - top;
    const h = Math.max(1, height > 3 ? height - 1 : height);
    const value = r >= p.valueLow && r <= p.valueHigh ? 2 : 0;
    const upW = (width * p.up[r]) / max;
    const downW = (width * p.down[r]) / max;
    const x = fromLeft ? left : right - upW - downW;
    ctx.fillStyle = colors[value];
    ctx.fillRect(x, top, upW, h);
    ctx.fillStyle = colors[value + 1];
    ctx.fillRect(x + upW, top, downW, h);
  }
  const y = Math.round(main.y(p.low + (p.poc + 0.5) * p.step));
  ctx.strokeStyle = theme.alert;
  ctx.lineWidth = fromLeft ? 1 : 2;
  ctx.beginPath();
  ctx.moveTo(left, y);
  ctx.lineTo(right, y);
  ctx.stroke();
  ctx.lineWidth = 1;
}

function drawLine(v: StudyView, s: RunnerSeries, scale: PriceScale, override: string | undefined, width: number) {
  const { ctx, time } = v;
  const off = s.offset ?? 0;
  const [from, to] = seriesRange(v, off);
  ctx.lineWidth = width;
  ctx.lineJoin = 'round';
  let color = override ?? s.colors?.[from] ?? s.color;
  ctx.strokeStyle = color;
  ctx.beginPath();
  let pen = false;
  for (let i = from; i <= to; i++) {
    const v = s.values[i];
    if (!Number.isFinite(v)) {
      pen = false;
      continue;
    }
    const x = time.x(i + off);
    const y = scale.y(v);
    const c = override ?? s.colors?.[i] ?? s.color;
    if (pen && c !== color) {
      ctx.lineTo(x, y);
      ctx.stroke();
      ctx.strokeStyle = color = c;
      ctx.beginPath();
      ctx.moveTo(x, y);
      continue;
    }
    if (pen && !(s.stepped && v !== s.values[i - 1])) {
      ctx.lineTo(x, y);
    } else {
      ctx.moveTo(x, y);
    }
    pen = true;
  }
  ctx.stroke();
  ctx.lineWidth = 1;
}

function drawHistogram(v: StudyView, s: RunnerSeries, scale: PriceScale, override: string | undefined) {
  const { ctx, time } = v;
  const off = s.offset ?? 0;
  const [from, to] = seriesRange(v, off);
  const w = Math.max(1, Math.floor(time.barSpacing * 0.6));
  const y0 = scale.y(s.base ?? 0);
  for (let i = from; i <= to; i++) {
    const v = s.values[i];
    if (!Number.isFinite(v)) {
      continue;
    }
    const y = scale.y(v);
    ctx.fillStyle = override ?? s.colors?.[i] ?? s.color;
    ctx.fillRect(Math.round(time.x(i + off) - w / 2), Math.min(y, y0), w, Math.max(1, Math.abs(y - y0)));
  }
}

function drawDots(v: StudyView, s: RunnerSeries, scale: PriceScale, override: string | undefined, width = 1) {
  const { ctx, time } = v;
  const off = s.offset ?? 0;
  const [from, to] = seriesRange(v, off);
  // A wider line draws a bigger dot, so a script can ring one dot with another, as Pine does.
  const r = width >= 2 ? width + 0.5 : Math.max(1.2, Math.min(2.5, time.barSpacing * 0.2));
  let color = '';
  for (let i = from; i <= to; i++) {
    const v = s.values[i];
    if (!Number.isFinite(v)) {
      continue;
    }
    const c = override ?? s.colors?.[i] ?? s.color;
    if (c !== color) {
      if (color) {
        ctx.fill();
      }
      ctx.fillStyle = color = c;
      ctx.beginPath();
    }
    const x = time.x(i + off);
    const y = scale.y(v);
    ctx.moveTo(x + r, y);
    ctx.arc(x, y, r, 0, Math.PI * 2);
  }
  if (color) {
    ctx.fill();
  }
}

function drawArea(v: StudyView, s: RunnerSeries, scale: PriceScale, override: string | undefined) {
  const { ctx, time } = v;
  const off = s.offset ?? 0;
  const [from, to] = seriesRange(v, off);
  const y0 = scale.y(s.base ?? 0);
  const paths = new Map<string, Path2D>();
  const values = s.values;
  eachRun(
    from,
    to,
    (i) => {
      if (!Number.isFinite(values[i]) || !Number.isFinite(values[i + 1])) {
        return null;
      }
      const color = override ?? s.colors?.[i + 1] ?? s.color;
      let path = paths.get(color);
      if (!path) {
        paths.set(color, (path = new Path2D()));
      }
      return path;
    },
    (path, start, end) => {
      path.moveTo(time.x(start + off), y0);
      for (let i = start; i <= end; i++) {
        path.lineTo(time.x(i + off), scale.y(values[i]));
      }
      path.lineTo(time.x(end + off), y0);
      path.closePath();
    },
  );
  for (const [color, path] of paths) {
    ctx.fillStyle = color;
    ctx.globalAlpha = parseAlpha(color) < 1 ? 1 : 0.25;
    ctx.fill(path);
  }
  ctx.globalAlpha = 1;
}

function drawSeriesCandles(v: StudyView, close: RunnerSeries, open: RunnerSeries, scale: PriceScale) {
  const { ctx, time, theme } = v;
  const off = close.offset ?? 0;
  const [from, to] = seriesRange(v, off);
  const w = bodyWidth(time);
  for (const up of [true, false]) {
    ctx.fillStyle = up ? theme.up : theme.down;
    for (let i = from; i <= to; i++) {
      const c = close.values[i];
      const o = open.values[i];
      if (!Number.isFinite(c) || !Number.isFinite(o) || c >= o !== up) {
        continue;
      }
      const yo = Math.round(scale.y(o));
      const yc = Math.round(scale.y(c));
      ctx.fillRect(Math.round(time.x(i + off)) - (w - 1) / 2, Math.min(yo, yc), w, Math.max(1, Math.abs(yc - yo)));
    }
  }
}

function drawFill(v: StudyView, a: RunnerSeries, b: RunnerSeries, fill: Fill, scale: PriceScale) {
  const { ctx } = v;
  const off = a.offset ?? 0;
  const [from, to] = seriesRange(v, off);
  const above = new Path2D();
  const below = new Path2D();
  const av = a.values;
  const bv = b.values;
  eachRun(
    from,
    to,
    (i) => {
      if (!spans(av, bv, i)) {
        return null;
      }
      return fill.colorBelow && av[i] < bv[i] ? below : above;
    },
    (path, start, end) => band(v.time, path, av, bv, start, end, off, scale),
  );
  ctx.fillStyle = fill.color;
  ctx.fill(above);
  if (fill.colorBelow) {
    ctx.fillStyle = fill.colorBelow;
    ctx.fill(below);
  }
}

// One path per colour, so a fill that changes colour bar by bar still costs one fill() call per colour.
function drawColoredFill(
  v: StudyView,
  a: RunnerSeries,
  b: RunnerSeries,
  colors: (string | undefined)[] | undefined,
  scale: PriceScale,
) {
  if (!colors) {
    return;
  }
  const { ctx } = v;
  const off = a.offset ?? 0;
  const [from, to] = seriesRange(v, off);
  const paths = new Map<string, Path2D>();
  const av = a.values;
  const bv = b.values;
  eachRun(
    from,
    to,
    (i) => {
      const color = colors[i + 1];
      if (!color || !spans(av, bv, i)) {
        return null;
      }
      let path = paths.get(color);
      if (!path) {
        paths.set(color, (path = new Path2D()));
      }
      return path;
    },
    (path, start, end) => band(v.time, path, av, bv, start, end, off, scale),
  );
  for (const [color, path] of paths) {
    ctx.fillStyle = color;
    ctx.fill(path);
  }
}

const GRADIENT_STEPS = 16;

interface Shade {
  from: string;
  to: string;
  clip: Path2D;
  steps: Path2D[];
}

// A gradient that follows two moving lines has no canvas equivalent, so it is drawn as steps between them, clipped to
// the fill: one set of paths per pair of colours, whatever the number of bars.
function drawGradientFill(
  v: StudyView,
  a: RunnerSeries,
  b: RunnerSeries,
  top: RunnerSeries | undefined,
  bottom: RunnerSeries | undefined,
  scale: PriceScale,
) {
  if (!top?.colors || !bottom?.colors) {
    return;
  }
  const { ctx, time } = v;
  const off = a.offset ?? 0;
  const [from, to] = seriesRange(v, off);
  const shades = new Map<string, Shade>();
  const clips = new Map<Path2D, Shade>();
  const [av, bv, tv, lv, tc, lc] = [a.values, b.values, top.values, bottom.values, top.colors, bottom.colors];
  const beyond = ctx.canvas.height;
  eachRun(
    from,
    to,
    (i) => {
      const [upper, lower] = [tc[i + 1], lc[i + 1]];
      if (!upper || !lower || !spans(av, bv, i) || !spans(tv, lv, i)) {
        return null;
      }
      const key = `${upper}${lower}`;
      let shade = shades.get(key);
      if (!shade) {
        shade = { from: upper, to: lower, clip: new Path2D(), steps: Array.from({ length: GRADIENT_STEPS }, () => new Path2D()) };
        shades.set(key, shade);
        clips.set(shade.clip, shade);
      }
      return shade.clip;
    },
    (clip, start, end) => {
      band(time, clip, av, bv, start, end, off, scale);
      const { steps } = clips.get(clip)!;
      for (let k = 0; k < GRADIENT_STEPS; k++) {
        // The first and last steps run on past their line, as a canvas gradient holds its end colours.
        const edge = (i: number, at: number) => {
          const y0 = scale.y(tv[i]);
          const y1 = scale.y(lv[i]);
          const reach = at === 0 || at === GRADIENT_STEPS ? Math.sign(y1 - y0 || 1) * (at === 0 ? -beyond : beyond) : 0;
          return y0 + ((y1 - y0) * at) / GRADIENT_STEPS + reach;
        };
        steps[k].moveTo(time.x(start + off), edge(start, k));
        for (let i = start + 1; i <= end; i++) {
          steps[k].lineTo(time.x(i + off), edge(i, k));
        }
        for (let i = end; i >= start; i--) {
          steps[k].lineTo(time.x(i + off), edge(i, k + 1));
        }
      }
    },
  );
  for (const shade of shades.values()) {
    ctx.save();
    ctx.clip(shade.clip);
    for (let k = 0; k < GRADIENT_STEPS; k++) {
      ctx.fillStyle = gradient(k + 0.5, 0, GRADIENT_STEPS, shade.from, shade.to) as string;
      ctx.fill(shade.steps[k]);
    }
    ctx.restore();
  }
}

// TradingView's overbought/oversold shading: a band between the outer levels and, where the indicator has it, the
// first line's swings past them filled from clear at the level to solid at the end of its range.
function drawZone(v: StudyView, active: Study, guides: Guide[], zone: Zone, scale: PriceScale) {
  const { ctx, time } = v;
  let low = Infinity;
  let high = -Infinity;
  for (const g of guides) {
    if (!g.mid) {
      low = Math.min(low, g.value);
      high = Math.max(high, g.value);
    }
  }
  if (!(high > low)) {
    return;
  }
  const fills = active.inst.fills;
  const yLow = scale.y(low);
  const yHigh = scale.y(high);
  if (!fills?.band?.hidden) {
    ctx.fillStyle = fills?.band?.color ? withAlpha(fills.band.color, 0.1) : zone.band;
    ctx.fillRect(0, yHigh, v.plotW, yLow - yHigh);
  }
  const s = active.runner.series[0];
  if (!zone.gradient || fills?.gradientHidden || !s || styleOf(active, 0).hidden) {
    return;
  }
  const [min, max] = active.runner.def.range ?? [scale.min, scale.max];
  const off = s.offset ?? 0;
  const [from, to] = seriesRange(v, off);
  const values = s.values;
  const above = new Path2D();
  const below = new Path2D();
  eachRun(
    from,
    to,
    (i) => (Number.isFinite(values[i]) && Number.isFinite(values[i + 1]) ? above : null),
    (_, start, end) => {
      above.moveTo(time.x(start + off), yHigh);
      below.moveTo(time.x(start + off), yLow);
      for (let i = start; i <= end; i++) {
        const y = scale.y(values[i]);
        above.lineTo(time.x(i + off), y);
        below.lineTo(time.x(i + off), y);
      }
      above.lineTo(time.x(end + off), yHigh);
      below.lineTo(time.x(end + off), yLow);
    },
  );
  for (const [path, level, extreme, color] of [
    [above, yHigh, scale.y(max), OVERBOUGHT],
    [below, yLow, scale.y(min), OVERSOLD],
  ] as const) {
    if (Math.abs(extreme - level) < 1) {
      continue;
    }
    const gradient = ctx.createLinearGradient(0, level, 0, extreme);
    gradient.addColorStop(0, withAlpha(color, 0));
    gradient.addColorStop(1, withAlpha(color, 1));
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, Math.min(level, extreme), v.plotW, Math.abs(extreme - level));
    ctx.clip();
    ctx.fillStyle = gradient;
    ctx.fill(path);
    ctx.restore();
  }
}

function drawRays(v: StudyView, rays: Ray[], scale: PriceScale, to: number) {
  const { ctx } = v;
  ctx.setLineDash([6, 4]);
  for (const r of rays) {
    if (r.index > to) {
      continue;
    }
    const y = crisp(scale.y(r.price));
    ctx.strokeStyle = r.color;
    ctx.beginPath();
    ctx.moveTo(Math.max(0, v.time.x(r.index)), y);
    ctx.lineTo(v.plotW, y);
    ctx.stroke();
  }
  ctx.setLineDash([]);
}

function drawMarkers(v: StudyView, markers: Marker[], scale: PriceScale, from: number, to: number) {
  const { ctx, time } = v;
  const size = Math.max(3, Math.min(6, time.barSpacing * 0.45));
  const showText = time.barSpacing >= 3;
  ctx.font = FONT;
  ctx.textAlign = 'center';
  for (const m of markers) {
    if (m.index < from || m.index > to) {
      continue;
    }
    const x = time.x(m.index);
    const dir = m.position === 'above' ? -1 : 1;
    ctx.fillStyle = m.color;
    ctx.beginPath();
    if (m.dot) {
      ctx.arc(x, scale.y(m.price), size * 0.6, 0, 2 * Math.PI);
      ctx.fill();
      continue;
    }
    const tip = scale.y(m.price) + dir * 6;
    if (m.text && showText) {
      const w = ctx.measureText(m.text).width + 10;
      const h = 17;
      const top = dir > 0 ? tip + 4 : tip - 4 - h;
      ctx.moveTo(x, tip);
      ctx.lineTo(x + 4, tip + dir * 4);
      ctx.lineTo(x - 4, tip + dir * 4);
      ctx.closePath();
      ctx.roundRect(x - w / 2, top, w, h, 3);
      ctx.fill();
      ctx.fillStyle = inkOn(toHexColor(m.color));
      ctx.textBaseline = 'middle';
      ctx.fillText(m.text, x, top + h / 2 + 0.5);
      continue;
    }
    const far = tip + dir * size * 1.6;
    const [point, base] = m.away ? [far, tip] : [tip, far];
    ctx.moveTo(x, point);
    ctx.lineTo(x - size, base);
    ctx.lineTo(x + size, base);
    ctx.closePath();
    ctx.fill();
  }
}

// Walks the segments between neighbouring bars and hands over each stretch that goes to the same path, so a fill is
// one polygon per stretch rather than one shape per bar; thousands of sub-pixel shapes are slow to rasterise.
function eachRun(
  from: number,
  to: number,
  pathOf: (i: number) => Path2D | null,
  draw: (path: Path2D, start: number, end: number) => void,
) {
  let start = from;
  let current: Path2D | null = null;
  for (let i = from; i <= to; i++) {
    const path = i < to ? pathOf(i) : null;
    if (path === current) {
      continue;
    }
    if (current) {
      draw(current, start, i);
    }
    current = path;
    start = i;
  }
}

function band(
  time: TimeScale,
  path: Path2D,
  a: number[],
  b: number[],
  start: number,
  end: number,
  off: number,
  scale: PriceScale,
) {
  path.moveTo(time.x(start + off), scale.y(a[start]));
  for (let i = start + 1; i <= end; i++) {
    path.lineTo(time.x(i + off), scale.y(a[i]));
  }
  for (let i = end; i >= start; i--) {
    path.lineTo(time.x(i + off), scale.y(b[i]));
  }
  path.closePath();
}

function seriesRange(v: StudyView, offset: number): [number, number] {
  const n = v.candles.length;
  const from = Math.floor(v.time.index(0)) - offset - 1;
  const to = Math.ceil(v.time.rightIndex) - offset + 1;
  return [Math.max(0, from), Math.min(n - 1, to)];
}

// inkOn reads #rrggbb; marker colours can also come as rgb()/rgba() from scripts.
function toHexColor(color: string) {
  if (/^#[0-9a-f]{6}$/i.test(color)) {
    return color;
  }
  const rgb = /rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(color);
  return rgb ? `#${rgb.slice(1, 4).map((v) => Number(v).toString(16).padStart(2, '0')).join('')}` : '#000000';
}
