import { FONT_FAMILY } from './fonts';
import { legible, type Theme } from './theme';
import {
  distToSegment,
  FIB_COLORS,
  fibName,
  fibOf,
  fibOneColor,
  fibText,
  fibTool,
  LINE_STATS,
  withAlpha,
  type DashStyle,
  type DrawingView,
  type LineStat,
  type Shape,
  type ShapeKind,
} from './drawings';

type Poly = number[];

interface Level {
  line: Poly;
  color: string;
  text?: string;
  at?: [number, number, CanvasTextAlign, CanvasTextBaseline];
}

export interface Geometry {
  lines: Poly[];
  fills?: Poly[];
  alpha?: number;
  levels?: Level[];
}

interface Pts {
  v: DrawingView;
  d: Shape;
  x: number[];
  y: number[];
  color: string;
}

interface ShapeDef {
  geometry(p: Pts): Geometry;
  decorate?(p: Pts): void;
}

const CURVE_STEPS = 48;

const levelColor = (k: number) => FIB_COLORS[k % FIB_COLORS.length];
export const DASHES: Record<DashStyle, number[]> = { solid: [], dashed: [7, 4], dotted: [1, 4] };
const SPEED = [0, 0.25, 0.382, 0.5, 0.618, 0.75, 1];
const GANN = [8, 4, 3, 2, 1, 1 / 2, 1 / 3, 1 / 4, 1 / 8];
const ratio = (r: number) => (r >= 1 ? `${r}/1` : `1/${Math.round(1 / r)}`);
const PHI = (1 + Math.sqrt(5)) / 2;

export function extend(x1: number, y1: number, x2: number, y2: number, back: boolean, ahead = true) {
  const far = 1e5 / Math.max(1e-9, Math.hypot(x2 - x1, y2 - y1));
  const [dx, dy] = [(x2 - x1) * far, (y2 - y1) * far];
  return [back ? x1 - dx : x1, back ? y1 - dy : y1, ahead ? x2 + dx : x2, ahead ? y2 + dy : y2];
}

export function label(v: DrawingView, text: string[], x: number, y: number, bg: string, align: 'left' | 'center') {
  const { ctx } = v;
  ctx.font = `11px ${FONT_FAMILY}`;
  const w = Math.max(...text.map((t) => ctx.measureText(t).width)) + 12;
  const h = text.length * 15 + 6;
  const left = align === 'center' ? x - w / 2 : x;
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(left, y, w, h, 4);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  text.forEach((t, i) => ctx.fillText(t, left + w / 2, y + 4 + i * 15));
  return { left, top: y, w, h };
}

export function arrowHead(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, color: string, width: number) {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const len = 9 + width * 2;
  ctx.setLineDash([]);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - len * Math.cos(angle - 0.42), y2 - len * Math.sin(angle - 0.42));
  ctx.lineTo(x2 - len * Math.cos(angle + 0.42), y2 - len * Math.sin(angle + 0.42));
  ctx.closePath();
  ctx.fill();
}

const priceChange = (v: DrawingView, from: number, to: number) => `${to >= from ? '+' : ''}${v.price(to - from)}`;
const percentChange = (from: number, to: number) => {
  const pct = from ? ((to - from) / from) * 100 : 0;
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`;
};
const signed = (v: DrawingView, from: number, to: number) => `${priceChange(v, from, to)} (${percentChange(from, to)})`;

const degrees = (x1: number, y1: number, x2: number, y2: number) => (Math.atan2(y1 - y2, x2 - x1) * 180) / Math.PI;

// Clears the bell of an alert on the line, which sits 12 px right of the same point.
const STATS_GAP = 24;

export function lineStats(v: DrawingView, stats: readonly LineStat[], [t1, p1, t2, p2]: readonly number[], color: string) {
  const on = new Set(stats);
  const [x1, y1, x2, y2] = [v.x(t1), v.y(p1), v.x(t2), v.y(p2)];
  const text = [
    on.has('price') && on.has('percent') ? signed(v, p1, p2) : on.has('price') ? priceChange(v, p1, p2) : on.has('percent') ? percentChange(p1, p2) : '',
    on.has('bars') ? v.span(t1, t2) : '',
    on.has('angle') ? `${degrees(x1, y1, x2, y2).toFixed(1)}°` : '',
  ].filter(Boolean);
  if (text.length) {
    const risesRight = (y2 - y1) * (x2 - x1) < 0;
    label(v, text, x2 + STATS_GAP, risesRight ? y2 + 8 : y2 - text.length * 15 - 14, withAlpha(color, 0.85), 'left');
  }
}

function polyline({ x, y }: Pts, from = 0, to = x.length - 1): Poly {
  const out: Poly = [];
  for (let i = from; i <= to; i++) {
    out.push(x[i], y[i]);
  }
  return out;
}

function sample(n: number, at: (t: number) => [number, number]): Poly {
  const out: Poly = [];
  for (let i = 0; i <= n; i++) {
    out.push(...at(i / n));
  }
  return out;
}

function circle(cx: number, cy: number, r: number): Poly {
  return arcAround(cx, cy, r, 0, 2 * Math.PI);
}

function arcAround(cx: number, cy: number, r: number, from: number, sweep: number): Poly {
  return sample(64, (t) => [cx + r * Math.cos(from + sweep * t), cy + r * Math.sin(from + sweep * t)]);
}

function ray(x1: number, y1: number, x2: number, y2: number): Poly {
  return extend(x1, y1, x2, y2, false);
}

function fibLevels({ v, d }: Pts) {
  const fib = fibOf(d);
  const one = fibOneColor(fib, v.theme);
  return fib.shown.map(({ value, color }) => ({ value, color: one ?? color, text: fibText(fib, value) }));
}
type FibLine = ReturnType<typeof fibLevels>[number];

function verticals(v: DrawingView, levels: FibLine[], at: (value: number) => number): Level[] {
  return levels
    .map(({ value, color, text }): Level => ({ line: [at(value), v.top, at(value), v.bottom], color, text, at: [at(value) + 3, v.bottom - 4, 'left', 'bottom'] }))
    .filter((l) => Math.abs(l.line[0]) < 1e5);
}

function rings(cx: number, cy: number, r: number, levels: FibLine[], from: number, sweep: number, angle: number): Level[] {
  return levels.map(({ value, color, text }) => ({
    line: arcAround(cx, cy, r * value, from, sweep),
    color,
    text,
    at: [cx + r * value * Math.cos(angle) + 3, cy + r * value * Math.sin(angle) - 2, 'left', 'bottom'],
  }));
}

function pitchfork(p: Pts, ox: number, oy: number): Geometry {
  const { x, y } = p;
  const [mx, my] = [(x[1] + x[2]) / 2, (y[1] + y[2]) / 2];
  const [, , ex, ey] = extend(ox, oy, mx, my, false);
  const [dx, dy] = [ex - ox, ey - oy];
  return {
    lines: [
      [ox, oy, ex, ey],
      [x[1], y[1], x[1] + dx, y[1] + dy],
      [x[2], y[2], x[2] + dx, y[2] + dy],
      [x[1], y[1], x[2], y[2]],
      [x[0], y[0], ox, oy],
    ],
    fills: [[x[1], y[1], x[1] + dx, y[1] + dy, x[2] + dx, y[2] + dy, x[2], y[2]]],
    alpha: 0.08,
  };
}

function circumcircle(ax: number, ay: number, bx: number, by: number, cx: number, cy: number) {
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(d) < 1e-6) {
    return null;
  }
  const a2 = ax * ax + ay * ay;
  const b2 = bx * bx + by * by;
  const c2 = cx * cx + cy * cy;
  const ux = (a2 * (by - cy) + b2 * (cy - ay) + c2 * (ay - by)) / d;
  const uy = (a2 * (cx - bx) + b2 * (ax - cx) + c2 * (bx - ax)) / d;
  return { ux, uy, r: Math.hypot(ax - ux, ay - uy) };
}

function fatArrow(x1: number, y1: number, x2: number, y2: number, head: number): Poly {
  const len = Math.hypot(x2 - x1, y2 - y1) || 1;
  const [ux, uy] = [(x2 - x1) / len, (y2 - y1) / len];
  const [nx, ny] = [-uy, ux];
  const h = Math.min(head, len);
  const [bx, by] = [x2 - ux * h, y2 - uy * h];
  const [w, s] = [head * 0.55, head * 0.18];
  return [
    x1 + nx * s, y1 + ny * s,
    bx + nx * s, by + ny * s,
    bx + nx * w, by + ny * w,
    x2, y2,
    bx - nx * w, by - ny * w,
    bx - nx * s, by - ny * s,
    x1 - nx * s, y1 - ny * s,
  ];
}

const SHAPES: Record<ShapeKind, ShapeDef> = {
  infoline: {
    geometry: (p) => ({ lines: [polyline(p)] }),
    decorate: ({ v, d, color }) => lineStats(v, LINE_STATS, d.points, color),
  },
  trendangle: {
    geometry: (p) => ({ lines: [polyline(p)] }),
    decorate: ({ v, x, y, color }) => {
      const { ctx } = v;
      const angle = degrees(x[0], y[0], x[1], y[1]);
      const r = Math.min(40, Math.hypot(x[1] - x[0], y[1] - y[0]));
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x[0], y[0]);
      ctx.lineTo(x[0] + Math.max(r + 20, Math.abs(x[1] - x[0])), y[0]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(x[0], y[0], r, 0, (-angle * Math.PI) / 180, angle > 0);
      ctx.stroke();
      ctx.font = `11px ${FONT_FAMILY}`;
      ctx.fillStyle = color;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${angle.toFixed(1)}°`, x[0] + r + 6, y[0] + (angle > 0 ? -8 : 8));
    },
  },
  crossline: {
    geometry: ({ v, x, y }) => ({
      lines: [
        [0, y[0], v.width, y[0]],
        [x[0], v.top, x[0], v.bottom],
      ],
    }),
  },
  flattop: {
    geometry: ({ x, y }) => ({
      lines: [
        [x[0], y[0], x[1], y[1]],
        [x[0], y[2], x[1], y[2]],
      ],
      fills: [[x[0], y[0], x[1], y[1], x[1], y[2], x[0], y[2]]],
      alpha: 0.08,
    }),
  },
  disjoint: {
    geometry: ({ x, y }) => {
      const end = y[2] - (y[1] - y[0]);
      return {
        lines: [
          [x[0], y[0], x[1], y[1]],
          [x[0], y[2], x[1], end],
        ],
        fills: [[x[0], y[0], x[1], y[1], x[1], end, x[0], y[2]]],
        alpha: 0.08,
      };
    },
  },
  schiff: { geometry: (p) => pitchfork(p, p.x[0], (p.y[0] + p.y[1]) / 2) },
  modschiff: { geometry: (p) => pitchfork(p, (p.x[0] + p.x[1]) / 2, (p.y[0] + p.y[1]) / 2) },
  circle: {
    geometry: ({ x, y }) => {
      const ring = circle(x[0], y[0], Math.hypot(x[1] - x[0], y[1] - y[0]));
      return { lines: [ring], fills: [ring] };
    },
  },
  rotrect: {
    geometry: ({ x, y }) => {
      const len = Math.hypot(x[1] - x[0], y[1] - y[0]) || 1;
      const [nx, ny] = [-(y[1] - y[0]) / len, (x[1] - x[0]) / len];
      const w = (x[2] - x[0]) * nx + (y[2] - y[0]) * ny;
      const box = [x[0], y[0], x[1], y[1], x[1] + nx * w, y[1] + ny * w, x[0] + nx * w, y[0] + ny * w, x[0], y[0]];
      return { lines: [box], fills: [box] };
    },
  },
  arc: {
    geometry: (p) => {
      const { x, y } = p;
      const c = circumcircle(x[0], y[0], x[2], y[2], x[1], y[1]);
      if (!c) {
        return { lines: [[x[0], y[0], x[1], y[1]]] };
      }
      const a0 = Math.atan2(y[0] - c.uy, x[0] - c.ux);
      const a1 = Math.atan2(y[1] - c.uy, x[1] - c.ux);
      const am = Math.atan2(y[2] - c.uy, x[2] - c.ux);
      const norm = (a: number) => (((a - a0) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      const sweep = norm(am) <= norm(a1) ? norm(a1) : norm(a1) - 2 * Math.PI;
      const line = sample(CURVE_STEPS, (t) => [c.ux + c.r * Math.cos(a0 + sweep * t), c.uy + c.r * Math.sin(a0 + sweep * t)]);
      return { lines: [line], fills: [line] };
    },
  },
  curve: {
    geometry: ({ x, y }) => ({
      lines: [
        sample(CURVE_STEPS, (t) => {
          const u = 1 - t;
          return [u * u * x[0] + 2 * u * t * x[2] + t * t * x[1], u * u * y[0] + 2 * u * t * y[2] + t * t * y[1]];
        }),
      ],
    }),
  },
  doublecurve: {
    geometry: ({ x, y }) => ({
      lines: [
        sample(CURVE_STEPS, (t) => {
          const u = 1 - t;
          const [a, b, c, e] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
          return [a * x[0] + b * x[2] + c * x[3] + e * x[1], a * y[0] + b * y[2] + c * y[3] + e * y[1]];
        }),
      ],
    }),
  },
  path: {
    geometry: (p) => ({ lines: [polyline(p)] }),
    decorate: ({ v, x, y, color }) => {
      const n = x.length - 1;
      if (n > 0) {
        arrowHead(v.ctx, x[n - 1], y[n - 1], x[n], y[n], color, v.ctx.lineWidth);
      }
    },
  },
  polyline: {
    geometry: (p) => ({ lines: [polyline(p)] }),
  },
  arrowmarker: {
    geometry: ({ x, y }) => {
      const arrow = fatArrow(x[0], y[0], x[1], y[1], 22);
      return { lines: [], fills: [arrow], alpha: 1 };
    },
  },
  arrowup: { geometry: ({ x, y }) => ({ lines: [], fills: [fatArrow(x[0], y[0] + 26, x[0], y[0] + 2, 14)], alpha: 1 }) },
  arrowdown: { geometry: ({ x, y }) => ({ lines: [], fills: [fatArrow(x[0], y[0] - 26, x[0], y[0] - 2, 14)], alpha: 1 }) },
  datepricerange: {
    geometry: ({ x, y }) => {
      const box = [x[0], y[0], x[1], y[0], x[1], y[1], x[0], y[1]];
      const [mx, my] = [(x[0] + x[1]) / 2, (y[0] + y[1]) / 2];
      return {
        lines: [
          [mx, y[0], mx, y[1]],
          [x[0], my, x[1], my],
        ],
        fills: [box],
      };
    },
    decorate: ({ v, d, x, y, color }) => {
      const [mx, my] = [(x[0] + x[1]) / 2, (y[0] + y[1]) / 2];
      arrowHead(v.ctx, mx, y[0], mx, y[1], color, 1);
      arrowHead(v.ctx, x[0], my, x[1], my, color, 1);
      const [t1, p1, t2, p2] = d.points;
      const below = p2 < p1;
      const text = [signed(v, p1, p2), v.span(t1, t2)];
      label(v, text, mx, below ? Math.max(y[0], y[1]) + 6 : Math.min(y[0], y[1]) - 42, color, 'center');
    },
  },
  pricelabel: {
    geometry: ({ v, d, x, y }) => {
      const b = priceLabelBox(v, d, x[0], y[0]);
      return { lines: [], fills: [[b.left, b.top, b.left + b.w, b.top, b.left + b.w, b.top + b.h, b.left, b.top + b.h]], alpha: 0 };
    },
    decorate: ({ v, d, x, y, color }) => {
      const { ctx } = v;
      const b = priceLabelBox(v, d, x[0], y[0]);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(x[0], y[0]);
      ctx.lineTo(b.left + 6, b.top + b.h);
      ctx.lineTo(b.left + 16, b.top + b.h);
      ctx.closePath();
      ctx.fill();
      label(v, [v.price(d.points[1])], b.left, b.top, color, 'left');
    },
  },
  flag: {
    geometry: ({ x, y }) => ({
      lines: [[x[0], y[0], x[0], y[0] - 26]],
      fills: [[x[0], y[0] - 26, x[0] + 16, y[0] - 21, x[0], y[0] - 16]],
      alpha: 1,
    }),
  },
  fibchannel: {
    geometry: (p) => {
      const { x, y } = p;
      const along = x[1] === x[0] ? 0 : (x[2] - x[0]) / (x[1] - x[0]);
      const width = y[2] - (y[0] + (y[1] - y[0]) * along);
      const levels = fibLevels(p).map(({ value: l, color, text }): Level => ({
        line: [x[0], y[0] + width * l, x[1], y[1] + width * l],
        color,
        text,
        at: [Math.min(x[0], x[1]) - 4, (x[0] < x[1] ? y[0] : y[1]) + width * l, 'right', 'middle'],
      }));
      return { lines: [], levels, fills: [[x[0], y[0], x[1], y[1], x[1], y[1] + width, x[0], y[0] + width]], alpha: fibOf(p.d).fill };
    },
  },
  fibtimezone: {
    geometry: (p) => ({ lines: [], levels: verticals(p.v, fibLevels(p), (l) => p.x[0] + l * (p.x[1] - p.x[0])) }),
  },
  fibtime: {
    geometry: (p) => {
      const { v, x, y } = p;
      const levels = verticals(v, fibLevels(p), (l) => x[2] + (x[1] - x[0]) * l);
      if (fibOf(p.d).trend) {
        levels.push({ line: [x[0], y[0], x[1], y[1], x[2], y[2]], color: withAlpha(v.theme.drawing, 0.7) });
      }
      return { lines: [], levels };
    },
  },
  fibfan: {
    geometry: (p) => {
      const { x, y } = p;
      const [dx, dy] = [x[1] - x[0], y[1] - y[0]];
      const levels = fibLevels(p).flatMap(({ value: l, color, text }): Level[] => [
        { line: ray(x[0], y[0], x[1], y[0] + dy * l), color, text, at: [x[1] + 3, y[0] + dy * l, 'left', 'middle'] },
        { line: ray(x[0], y[0], x[0] + dx * l, y[1]), color, text, at: [x[0] + dx * l, y[1] + (dy > 0 ? 3 : -3), 'center', dy > 0 ? 'top' : 'bottom'] },
      ]);
      return { lines: [[x[0], y[0], x[1], y[0], x[1], y[1], x[0], y[1], x[0], y[0]]], levels };
    },
  },
  fibcircles: {
    geometry: (p) => {
      const { x, y } = p;
      const r = Math.hypot(x[1] - x[0], y[1] - y[0]);
      return { lines: fibOf(p.d).trend ? [polyline(p)] : [], levels: rings(x[0], y[0], r, fibLevels(p), 0, 2 * Math.PI, -Math.PI / 4) };
    },
  },
  fibarcs: {
    geometry: (p) => {
      const { x, y } = p;
      const r = Math.hypot(x[1] - x[0], y[1] - y[0]);
      const toward = Math.atan2(y[1] - y[0], x[1] - x[0]);
      return { lines: fibOf(p.d).trend ? [polyline(p)] : [], levels: rings(x[0], y[0], r, fibLevels(p), toward - Math.PI / 2, Math.PI, toward) };
    },
  },
  fibwedge: {
    geometry: (p) => {
      const { x, y } = p;
      const r = Math.hypot(x[1] - x[0], y[1] - y[0]);
      const a = Math.atan2(y[1] - y[0], x[1] - x[0]);
      const b = Math.atan2(y[2] - y[0], x[2] - x[0]);
      const sweep = ((b - a + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
      const edge = [x[0], y[0], x[0] + r * Math.cos(b), y[0] + r * Math.sin(b)];
      return { lines: [[x[0], y[0], x[1], y[1]], edge], levels: rings(x[0], y[0], r, fibLevels(p), a, sweep, a) };
    },
  },
  fibspiral: {
    geometry: ({ x, y }) => {
      const r = Math.hypot(x[1] - x[0], y[1] - y[0]);
      const a = Math.atan2(y[1] - y[0], x[1] - x[0]);
      const spiral = sample(400, (t) => {
        const turn = -6 * Math.PI + 9 * Math.PI * t;
        const radius = r * PHI ** ((2 * turn) / Math.PI);
        return [x[0] + radius * Math.cos(a + turn), y[0] + radius * Math.sin(a + turn)];
      });
      return { lines: [spiral, [x[0], y[0], x[1], y[1]]] };
    },
  },
  pitchfan: {
    geometry: ({ x, y, ...p }) => ({
      lines: [[x[1], y[1], x[2], y[2]]],
      levels: fibLevels({ x, y, ...p }).map(({ value: l, color, text }): Level => {
        const [tx, ty] = [x[1] + (x[2] - x[1]) * l, y[1] + (y[2] - y[1]) * l];
        return { line: ray(x[0], y[0], tx, ty), color, text, at: [tx + 4, ty, 'left', 'middle'] };
      }),
    }),
  },
  gannbox: {
    geometry: ({ x, y }) => {
      const levels: Level[] = [];
      SPEED.forEach((l, k) => {
        const [gx, gy] = [x[0] + (x[1] - x[0]) * l, y[0] + (y[1] - y[0]) * l];
        levels.push(
          { line: [gx, y[0], gx, y[1]], color: levelColor(k), text: fibName(l), at: [gx, Math.min(y[0], y[1]) - 3, 'center', 'bottom'] },
          { line: [x[0], gy, x[1], gy], color: levelColor(k), text: fibName(l), at: [Math.min(x[0], x[1]) - 4, gy, 'right', 'middle'] },
        );
      });
      return { lines: [], levels, fills: [[x[0], y[0], x[1], y[0], x[1], y[1], x[0], y[1]]], alpha: 0.05 };
    },
  },
  gannsquare: {
    geometry: ({ x, y }) => {
      const [w, h] = [x[1] - x[0], y[1] - y[0]];
      const levels: Level[] = [0.25, 0.5, 0.75].flatMap((l, k) => [
        { line: [x[0] + w * l, y[0], x[0] + w * l, y[1]], color: levelColor(k + 2) },
        { line: [x[0], y[0] + h * l, x[1], y[0] + h * l], color: levelColor(k + 2) },
      ]);
      for (const l of [0.25, 0.5, 0.75, 1]) {
        levels.push({ line: sample(32, (t) => [x[0] + w * l * Math.cos((t * Math.PI) / 2), y[0] + h * l * Math.sin((t * Math.PI) / 2)]), color: levelColor(5) });
      }
      const box = [x[0], y[0], x[1], y[0], x[1], y[1], x[0], y[1], x[0], y[0]];
      return { lines: [box, [x[0], y[0], x[1], y[1]], [x[1], y[0], x[0], y[1]]], levels, fills: [box], alpha: 0.05 };
    },
  },
  gannfan: {
    geometry: ({ x, y }) => {
      const [dx, dy] = [x[1] - x[0], y[1] - y[0]];
      return {
        lines: [],
        levels: GANN.map((r, k): Level => {
          const [tx, ty] = r >= 1 ? [x[0] + dx / r, y[1]] : [x[1], y[0] + dy * r];
          return { line: ray(x[0], y[0], tx, ty), color: levelColor(k), text: ratio(r), at: [tx + 3, ty, 'left', 'middle'] };
        }),
      };
    },
  },
  regression: {
    geometry: ({ v, d, x, y, color }) => {
      const r = v.regression(d.points[0], d.points[2]);
      if (!r) {
        return { lines: [polyline({ v, d, x, y, color })] };
      }
      const [x1, x2] = [v.x(r.t1), v.x(r.t2)];
      const band = (k: number) => [x1, v.y(r.p1 + k * r.deviation), x2, v.y(r.p2 + k * r.deviation)];
      const [upper, lower] = [band(2), band(-2)];
      return {
        lines: [upper, lower],
        levels: [{ line: band(0), color: withAlpha(color, 0.7) }],
        fills: [[...upper, lower[2], lower[3], lower[0], lower[1]]],
        alpha: 0.08,
      };
    },
  },
  anchoredvp: { geometry: () => ({ lines: [] }) },
  forecast: {
    geometry: (p) => ({ lines: [polyline(p)] }),
    decorate: ({ v, d, x, y, color }) => {
      const { ctx, theme } = v;
      const [t1, p1, t2, p2] = d.points;
      const up = p2 >= p1;
      const hit = v.outcome({ id: '', kind: up ? 'long' : 'short', start: t1, end: t2, entry: p1, target: p2, stop: up ? -Infinity : Infinity });
      const done = hit ? 'Success' : (v.lastTime ?? 0) >= t2 ? 'Failure' : '';
      for (let i = 0; i < 2; i++) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x[i], y[i], 3.5, 0, Math.PI * 2);
        ctx.fill();
      }
      const bg = done === 'Success' ? theme.up : done === 'Failure' ? theme.down : color;
      const text = [signed(v, p1, p2), v.span(t1, t2), ...(done ? [done] : [])];
      label(v, text, x[1], up ? y[1] - 12 - text.length * 15 : y[1] + 10, bg, 'center');
    },
  },
  sector: {
    geometry: ({ x, y }) => {
      const r = Math.hypot(x[1] - x[0], y[1] - y[0]);
      const a = Math.atan2(y[1] - y[0], x[1] - x[0]);
      const b = Math.atan2(y[2] - y[0], x[2] - x[0]);
      const sweep = ((b - a + 3 * Math.PI) % (2 * Math.PI)) - Math.PI;
      const pie = [x[0], y[0], ...arcAround(x[0], y[0], r, a, sweep), x[0], y[0]];
      return { lines: [pie], fills: [pie] };
    },
  },
  pricenote: {
    geometry: ({ v, d, x, y }) => {
      v.ctx.font = `11px ${FONT_FAMILY}`;
      const w = v.ctx.measureText(v.price(d.points[1])).width + 12;
      const box = [x[1] - w / 2, y[1] - 10.5, x[1] + w / 2, y[1] - 10.5, x[1] + w / 2, y[1] + 10.5, x[1] - w / 2, y[1] + 10.5];
      return { lines: [[x[0], y[0], x[1], y[1]]], fills: [box], alpha: 0 };
    },
    decorate: ({ v, d, x, y, color }) => {
      const { ctx } = v;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x[0], y[0], 3.5, 0, Math.PI * 2);
      ctx.fill();
      label(v, [v.price(d.points[1])], x[1], y[1] - 10.5, color, 'center');
    },
  },
  xabcd: harmonic(false),
  cypher: harmonic(true),
  abcd: {
    geometry: (p) => {
      const { d, x } = p;
      const levels: Level[] = [];
      if (x.length > 2) {
        levels.push(ratioLine(p, 0, 2, leg(d, 1, 2) / leg(d, 0, 1)));
      }
      if (x.length > 3) {
        levels.push(ratioLine(p, 1, 3, leg(d, 2, 3) / leg(d, 1, 2)));
      }
      return { lines: [polyline(p)], levels };
    },
    decorate: (p) => pointLabels(p, ['A', 'B', 'C', 'D']),
  },
  headshoulders: {
    geometry: (p) => {
      const { x, y } = p;
      const n = x.length;
      if (n < 5) {
        return { lines: [polyline(p)] };
      }
      const slope = x[4] === x[2] ? 0 : (y[4] - y[2]) / (x[4] - x[2]);
      const at = (px: number) => y[2] + slope * (px - x[2]);
      const [left, right] = [x[0], x[n - 1]];
      const shape = [...polyline(p), right, at(right), left, at(left)];
      return { lines: [polyline(p), [left, at(left), right, at(right)]], fills: [shape] };
    },
    decorate: (p) => pointLabels(p, ['', 'Left shoulder', '', 'Head', '', 'Right shoulder']),
  },
  trianglepattern: {
    geometry: (p) => {
      const { x, y } = p;
      if (x.length < 4) {
        return { lines: [polyline(p)] };
      }
      const [, , ax, ay] = extend(x[0], y[0], x[2], y[2], false);
      const [, , bx, by] = extend(x[1], y[1], x[3], y[3], false);
      return {
        lines: [polyline(p)],
        levels: [
          { line: [x[0], y[0], ax, ay], color: withAlpha(p.color, 0.6) },
          { line: [x[1], y[1], bx, by], color: withAlpha(p.color, 0.6) },
        ],
        fills: [[x[0], y[0], x[2], y[2], x[3], y[3], x[1], y[1]]],
      };
    },
    decorate: (p) => pointLabels(p, ['A', 'B', 'C', 'D']),
  },
  threedrives: {
    geometry: (p) => {
      const { d, x } = p;
      const levels: Level[] = [];
      for (const i of [2, 4]) {
        if (x.length > i + 1) {
          levels.push(ratioLine(p, i - 1, i + 1, leg(d, i, i + 1) / leg(d, i - 1, i)));
        }
      }
      return { lines: [polyline(p)], levels };
    },
    decorate: (p) => pointLabels(p, ['', 'Drive 1', '', 'Drive 2', '', 'Drive 3']),
  },
  elliottimpulse: waves(['(0)', '(1)', '(2)', '(3)', '(4)', '(5)']),
  elliottcorrection: waves(['(0)', '(A)', '(B)', '(C)']),
  elliotttriangle: waves(['(0)', '(A)', '(B)', '(C)', '(D)', '(E)']),
  elliottdouble: waves(['(0)', '(W)', '(X)', '(Y)']),
  elliotttriple: waves(['(0)', '(W)', '(X)', '(Y)', '(X)', '(Z)']),
  cyclic: {
    geometry: ({ v, x }) => {
      const step = Math.abs(x[1] - x[0]);
      const lines: Poly[] = [];
      for (let k = 0, cx = Math.min(x[0], x[1]); step >= 2 && cx <= v.width && k < 2000; k++, cx += step) {
        lines.push([cx, v.top, cx, v.bottom]);
      }
      return { lines };
    },
  },
  timecycles: {
    geometry: ({ v, x, y }) => {
      const step = Math.abs(x[1] - x[0]);
      const up = y[1] <= y[0];
      const lines: Poly[] = [[0, y[0], v.width, y[0]]];
      for (let k = 0, cx = Math.min(x[0], x[1]); step >= 4 && cx <= v.width && k < 500; k++, cx += step) {
        lines.push(arcAround(cx + step / 2, y[0], step / 2, Math.PI, up ? Math.PI : -Math.PI));
      }
      return { lines };
    },
  },
  sineline: {
    geometry: ({ v, x, y }) => {
      const half = x[1] - x[0] || 1;
      const steps = Math.ceil(v.width / 2);
      const wave = sample(steps, (t) => {
        const px = t * v.width;
        return [px, y[0] + ((y[1] - y[0]) * (1 - Math.cos((Math.PI * (px - x[0])) / half))) / 2];
      });
      return { lines: [wave] };
    },
  },
  gannfixed: {
    geometry: ({ x, y }) => {
      const side = Math.abs(x[1] - x[0]);
      const [sx, sy] = [Math.sign(x[1] - x[0]) || 1, Math.sign(y[1] - y[0]) || -1];
      const at = (i: number, j: number) => [x[0] + (sx * side * i) / 5, y[0] + (sy * side * j) / 5];
      const levels: Level[] = [];
      for (let k = 1; k < 5; k++) {
        levels.push({ line: [...at(k, 0), ...at(k, 5)], color: levelColor(k) }, { line: [...at(0, k), ...at(5, k)], color: levelColor(k) });
      }
      for (let k = 1; k <= 5; k++) {
        levels.push(
          { line: [...at(0, 0), ...at(5, k)], color: levelColor(5) },
          { line: [...at(0, 0), ...at(k, 5)], color: levelColor(5) },
          { line: sample(32, (t) => at(k * Math.cos((t * Math.PI) / 2), k * Math.sin((t * Math.PI) / 2)) as [number, number]), color: levelColor(3) },
        );
      }
      const box = [...at(0, 0), ...at(5, 0), ...at(5, 5), ...at(0, 5), ...at(0, 0)];
      return { lines: [box], levels, fills: [box], alpha: 0.05 };
    },
  },
  ghostfeed: {
    geometry: (p) => ({ lines: [], levels: [{ line: polyline(p), color: withAlpha(p.color, 0.3) }] }),
    decorate: ghostCandles,
  },
  barspattern: {
    geometry: (p) => {
      const b = patternBox(p);
      return { lines: [], fills: [[b.x1, b.top, b.x2, b.top, b.x2, b.bottom, b.x1, b.bottom]], alpha: 0 };
    },
    decorate: patternBars,
  },
  image: {
    geometry: ({ x, y }) => ({ lines: [], fills: [[x[0], y[0], x[1], y[0], x[1], y[1], x[0], y[1]]], alpha: 0 }),
    decorate: ({ v, d, x, y, color }) => {
      const { ctx } = v;
      const [left, top, w, h] = [Math.min(x[0], x[1]), Math.min(y[0], y[1]), Math.abs(x[1] - x[0]), Math.abs(y[1] - y[0])];
      const img = d.src ? loadImage(v, d.src) : null;
      if (img?.complete && img.naturalWidth) {
        ctx.drawImage(img, left, top, w, h);
        return;
      }
      ctx.save();
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = color;
      ctx.strokeRect(left, top, w, h);
      ctx.restore();
    },
  },
};

const IMAGES = new Map<string, HTMLImageElement>();

function loadImage(v: DrawingView, src: string) {
  let img = IMAGES.get(src);
  if (!img) {
    img = new Image();
    img.onload = () => v.repaint();
    img.src = src;
    IMAGES.set(src, img);
  }
  return img;
}

const noise = (n: number) => {
  const s = Math.sin(n * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
};

function ghostCandles({ v, x, y }: Pts) {
  const { ctx, theme, barSpacing: step } = v;
  const body = Math.max(1, step * 0.6);
  let open = y[0];
  let k = 0;
  ctx.save();
  for (let i = 0; i + 1 < x.length; i++) {
    const n = Math.max(1, Math.round(Math.abs(x[i + 1] - x[i]) / step));
    const move = (y[i + 1] - y[i]) / n;
    const amp = Math.max(Math.abs(move), 3);
    for (let j = 1; j <= n; j++, k++) {
      const cx = x[i] + ((x[i + 1] - x[i]) * j) / n;
      const close = j === n ? y[i + 1] : y[i] + move * j + (noise(k) - 0.5) * amp * 1.5;
      const high = Math.min(open, close) - noise(k + 0.5) * amp * 0.8;
      const low = Math.max(open, close) + noise(k + 0.25) * amp * 0.8;
      ctx.fillStyle = withAlpha(close <= open ? theme.up : theme.down, 0.6);
      ctx.fillRect(cx - 0.5, high, 1, low - high);
      ctx.fillRect(cx - body / 2, Math.min(open, close), body, Math.max(1, Math.abs(close - open)));
      open = close;
    }
  }
  ctx.restore();
}

function patternBox({ v, d, x }: Pts) {
  const bars = d.bars ?? [];
  let [hi, lo] = [d.points[1], d.points[1]];
  for (let i = 0; i < bars.length; i += 4) {
    hi = Math.max(hi, d.points[1] + bars[i + 1]);
    lo = Math.min(lo, d.points[1] + bars[i + 2]);
  }
  return { x1: x[0], x2: x[1], top: v.y(hi), bottom: v.y(lo) };
}

function patternBars({ v, d, x, color }: Pts) {
  const { ctx } = v;
  const bars = d.bars ?? [];
  const n = bars.length / 4;
  const base = d.points[1];
  const w = n > 1 ? (x[1] - x[0]) / (n - 1) : 0;
  const tick = n > 1 ? Math.min(4, Math.abs(w) * 0.4) : 4;
  ctx.save();
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.strokeStyle = color;
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const cx = Math.round(x[0] + w * i) + 0.5;
    const [o, h, l, c] = [bars[4 * i], bars[4 * i + 1], bars[4 * i + 2], bars[4 * i + 3]].map((p) => v.y(base + p));
    ctx.moveTo(cx, h);
    ctx.lineTo(cx, l);
    ctx.moveTo(cx - tick, o);
    ctx.lineTo(cx, o);
    ctx.moveTo(cx, c);
    ctx.lineTo(cx + tick, c);
  }
  ctx.stroke();
  ctx.restore();
}

function pointLabels({ v, x, y, color }: Pts, names: string[]) {
  const { ctx } = v;
  ctx.font = `600 12px ${FONT_FAMILY}`;
  ctx.textAlign = 'center';
  ctx.fillStyle = color;
  names.forEach((name, i) => {
    if (!name || i >= x.length) {
      return;
    }
    const neighbour = y[i - 1] ?? y[i + 1] ?? y[i];
    const high = y[i] <= neighbour && y[i] <= (y[i + 1] ?? neighbour);
    ctx.textBaseline = high ? 'bottom' : 'top';
    ctx.fillText(name, x[i], y[i] + (high ? -6 : 6));
  });
}

function ratioLine(p: Pts, a: number, b: number, ratio: number): Level {
  const { x, y, color } = p;
  return {
    line: [x[a], y[a], x[b], y[b]],
    color: withAlpha(color, 0.6),
    text: Number.isFinite(ratio) ? ratio.toFixed(3) : '',
    at: [(x[a] + x[b]) / 2, (y[a] + y[b]) / 2 - 3, 'center', 'bottom'],
  };
}

const leg = (d: Shape, a: number, b: number) => Math.abs(d.points[b * 2 + 1] - d.points[a * 2 + 1]);

function harmonic(cypher: boolean): ShapeDef {
  return {
    geometry: (p) => {
      const { d, x } = p;
      const n = x.length;
      if (n < 3) {
        return { lines: [polyline(p)] };
      }
      const levels = [ratioLine(p, 0, 2, leg(d, 1, 2) / leg(d, 0, 1))];
      if (n > 3) {
        levels.push(cypher ? ratioLine(p, 0, 3, leg(d, 0, 3) / leg(d, 0, 1)) : ratioLine(p, 1, 3, leg(d, 2, 3) / leg(d, 1, 2)));
      }
      if (n > 4) {
        levels.push(cypher ? ratioLine(p, 0, 4, leg(d, 3, 4) / leg(d, 0, 3)) : ratioLine(p, 2, 4, leg(d, 3, 4) / leg(d, 2, 3)));
        if (!cypher) {
          levels.push(ratioLine(p, 0, 4, leg(d, 1, 4) / leg(d, 0, 1)));
        }
      }
      const fills = [polyline(p, 0, 2)];
      if (n > 4) {
        fills.push(polyline(p, 2, 4));
      }
      return { lines: [polyline(p)], fills, levels };
    },
    decorate: (p) => pointLabels(p, ['X', 'A', 'B', 'C', 'D']),
  };
}

function waves(names: string[]): ShapeDef {
  return {
    geometry: (p) => ({ lines: [polyline(p)] }),
    decorate: (p) => pointLabels(p, names),
  };
}

function priceLabelBox(v: DrawingView, d: Shape, x: number, y: number) {
  v.ctx.font = `11px ${FONT_FAMILY}`;
  const w = v.ctx.measureText(v.price(d.points[1])).width + 12;
  return { left: x + 4, top: y - 30, w, h: 21 };
}

function points(v: DrawingView, d: Shape, color: string): Pts {
  const x: number[] = [];
  const y: number[] = [];
  for (let i = 0; i < d.points.length; i += 2) {
    x.push(v.x(d.points[i]));
    y.push(v.y(d.points[i + 1]));
  }
  return { v, d, x, y, color };
}

export function shapeHandles(v: DrawingView, d: Shape): [number, number][] {
  const { x, y } = points(v, d, '');
  return x.map((px, i) => [px, y[i]]);
}

function trace(ctx: CanvasRenderingContext2D, poly: Poly) {
  ctx.moveTo(poly[0], poly[1]);
  for (let i = 2; i < poly.length; i += 2) {
    ctx.lineTo(poly[i], poly[i + 1]);
  }
}

export function renderShape(v: DrawingView, d: Shape, color: string) {
  const { ctx } = v;
  const p = points(v, d, color);
  const def = SHAPES[d.kind];
  const g = def.geometry(p);
  const alpha = g.alpha ?? 0.12;
  if (g.fills && alpha > 0) {
    ctx.save();
    ctx.fillStyle = alpha >= 1 ? color : withAlpha(color, alpha);
    ctx.beginPath();
    for (const f of g.fills) {
      trace(ctx, f);
      ctx.closePath();
    }
    ctx.fill();
    ctx.restore();
  }
  ctx.lineJoin = 'round';
  ctx.beginPath();
  for (const line of g.lines) {
    trace(ctx, line);
  }
  ctx.stroke();
  if (g.levels) {
    renderLevels(ctx, g.levels, v.theme, d);
  }
  def.decorate?.(p);
}

function renderLevels(ctx: CanvasRenderingContext2D, levels: Level[], theme: Theme, d: Shape) {
  const own = fibTool(d.kind) ? d.style : undefined;
  ctx.save();
  ctx.lineWidth = own?.width ?? 1;
  ctx.setLineDash(DASHES[own?.dash ?? 'solid']);
  ctx.font = `${own ? fibOf(d).size : 11}px ${FONT_FAMILY}`;
  for (const l of levels) {
    const color = legible(l.color, theme);
    ctx.strokeStyle = color;
    ctx.beginPath();
    trace(ctx, l.line);
    ctx.stroke();
    if (l.text && l.at) {
      ctx.fillStyle = color;
      ctx.textAlign = l.at[2];
      ctx.textBaseline = l.at[3];
      ctx.fillText(l.text, l.at[0], l.at[1]);
    }
  }
  ctx.restore();
}

function inside(x: number, y: number, poly: Poly) {
  let hit = false;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const [xi, yi, xj, yj] = [poly[i], poly[i + 1], poly[j], poly[j + 1]];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      hit = !hit;
    }
  }
  return hit;
}

export function hitShape(v: DrawingView, d: Shape, x: number, y: number) {
  const g = SHAPES[d.kind].geometry(points(v, d, ''));
  for (const line of [...g.lines, ...(g.levels?.map((l) => l.line) ?? [])]) {
    for (let i = 0; i + 3 < line.length; i += 2) {
      if (distToSegment(x, y, line[i], line[i + 1], line[i + 2], line[i + 3]) < 6) {
        return true;
      }
    }
  }
  return g.fills?.some((f) => inside(x, y, f)) ?? false;
}
