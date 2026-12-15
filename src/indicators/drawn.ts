import type { Candle } from '../data/types.ts';
import { ChartPatterns, type FoundPattern, type PatternKind } from './chartPatterns.ts';
import { Atr } from './kernels.ts';
import { CandlePatterns } from './patterns.ts';
import {
  DOWN,
  FIB_LEVELS,
  fibKey,
  NEUTRAL,
  PATTERN_GROUPS,
  PINE_GREEN,
  PINE_RED,
  priceText,
  UP,
  type BarMarker,
  type Params,
  type ScriptBox,
  type ScriptDrawings,
  type ScriptLabel,
  type ScriptLine,
  type Study,
} from './registry.ts';
import { ZigZag, type SwingPoint } from './zigzag.ts';

const SWINGS_DRAWN = 300;
const ZIGZAG = '#2962ff';
const NECK = '#7e57c2';
const volumeText = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });
const swingLine = (a: SwingPoint, b: SwingPoint, style: ScriptLine['style']): ScriptLine => ({
  x1: a.index, y1: a.price, x2: b.index, y2: b.price, xloc: 'bar', extend: 'none', color: ZIGZAG, style, width: 2,
});
function swingLabel(b: SwingPoint, before: SwingPoint | null): ScriptLabel {
  const diff = before ? b.price - before.price : 0;
  const change = before ? ` (${diff > 0 ? '+' : ''}${priceText(diff)})` : '';
  const volume = before && b.volume > before.volume ? `\n${volumeText.format(b.volume - before.volume)}` : '';
  return {
    x: b.index, y: b.price, xloc: 'bar', yloc: b.high ? 'abovebar' : 'belowbar', text: priceText(b.price) + change + volume,
    color: null, style: 'none', textColor: b.high ? PINE_GREEN : PINE_RED, size: 'normal', align: 'center',
  };
}
const fibLine = (from: number, to: number, price: number, color: string, extend: ScriptLine['extend']): ScriptLine => ({
  x1: from, y1: price, x2: to, y2: price, xloc: 'bar', extend, color, style: 'solid', width: 1,
});
const fibLabel = (from: number, level: number, price: number, color: string): ScriptLabel => ({
  x: from, y: price, xloc: 'bar', yloc: 'price', text: `${level}(${priceText(price)})`, color: null,
  style: 'label_right', textColor: color, size: 'normal', align: 'right',
});
const fibFill = (from: number, to: number, a: number, b: number, color: string, extend: ScriptBox['extend']): ScriptBox => ({
  left: from, right: to, top: Math.max(a, b), bottom: Math.min(a, b), xloc: 'bar', extend, borderColor: null,
  borderWidth: 0, borderStyle: 'solid', bgColor: withAlpha(color, 0.15), text: '', textSize: 'normal', textColor: null,
  halign: 'center', valign: 'center',
});
const withAlpha = (hex: string, alpha: number) =>
  `rgba(${parseInt(hex.slice(1, 3), 16)}, ${parseInt(hex.slice(3, 5), 16)}, ${parseInt(hex.slice(5, 7), 16)}, ${alpha})`;

const NOTHING: ScriptDrawings = { lines: [], labels: [], boxes: [], tables: [] };

const NAMES: Record<PatternKind, [upright: string, flipped: string]> = {
  headShoulders: ['Head and shoulders', 'Inverse head and shoulders'],
  double: ['Double top', 'Double bottom'],
  triple: ['Triple top', 'Triple bottom'],
  triangle: ['Triangle', 'Triangle'],
  wedge: ['Rising wedge', 'Falling wedge'],
  flag: ['Bullish flag', 'Bearish flag'],
  pennant: ['Bullish pennant', 'Bearish pennant'],
  rectangle: ['Rectangle', 'Rectangle'],
};
const STATUS_COLORS: Record<FoundPattern['status'], string> = { Awaiting: ZIGZAG, Reached: PINE_GREEN, Failed: PINE_RED, Indefinable: '#787b86' };
// Which statuses each choice of the Patterns and Price targets inputs keeps.
const SHOWN: FoundPattern['status'][][] = [['Awaiting', 'Reached', 'Failed', 'Indefinable'], ['Awaiting', 'Reached'], ['Awaiting'], []];

function drawPattern(p: FoundPattern, at: number, targets: boolean): Pick<ScriptDrawings, 'lines' | 'labels'> {
  const lines: { shape: ScriptLine }[] = [];
  const labels: { shape: ScriptLabel }[] = [];
  const { points, upper, lower, flip, brokenAt } = p;
  const line = (x1: number, y1: number, x2: number, y2: number, color: string, style: ScriptLine['style'], width: number) =>
    lines.push({ shape: { x1, y1: y1 * flip, x2, y2: y2 * flip, xloc: 'bar', extend: 'none', color, style, width } });
  points.slice(1).forEach((b, k) => {
    const a = points[k];
    line(a.x, a.y, b.x, b.y, ZIGZAG, p.tentative && k >= points.length - 2 ? 'dashed' : 'solid', 2);
  });
  const [from, top] = points;
  const end = points[points.length - 1];
  const to = brokenAt ?? (p.status === 'Failed' ? p.endedAt! : end.x);
  if (lower && !upper) {
    // The neckline runs from where the price came up through it to where it fell back.
    const [a, b] = [from.y - lower(from.x), top.y - lower(top.x)];
    line(from.x + ((top.x - from.x) * a) / (a - b), lower(from.x + ((top.x - from.x) * a) / (a - b)), to, lower(to), NECK, 'solid', 1);
    if (brokenAt !== null) {
      line(end.x, end.y, brokenAt, lower(brokenAt), ZIGZAG, 'solid', 2);
    }
  } else if (lower && upper) {
    const start = points[p.kind === 'flag' || p.kind === 'pennant' ? 1 : 0].x;
    line(start, upper(start), to, upper(to), NECK, 'solid', 1);
    line(start, lower(start), to, lower(to), NECK, 'solid', 1);
  }
  const color = STATUS_COLORS[p.status];
  const target = (x: number, y: number) => {
    const until = Math.max(x + 1, p.endedAt ?? at);
    line(x, y, until, y, color, 'dotted', 1);
    labels.push({
      shape: {
        x: until, y: y * flip, xloc: 'bar', yloc: 'price', text: `Target ${priceText(y * flip)} · ${p.status}`, color, style: 'label_left',
        textColor: '#ffffff', size: 'small', align: 'center',
      },
    });
  };
  if (targets && brokenAt !== null) {
    target(brokenAt, p.target);
  } else if (targets && p.endedAt === null) {
    if (upper && p.ways !== 'down') {
      target(end.x, upper(at) + p.reach);
    }
    if (lower && p.ways !== 'up') {
      target(end.x, lower(at) - p.reach);
    }
  }
  const peak = points.reduce((best, q) => (q.y > best.y ? q : best));
  labels.push({
    shape: {
      x: peak.x, y: peak.y * flip, xloc: 'bar', yloc: 'price', text: NAMES[p.kind][flip === 1 ? 0 : 1] + (targets ? '' : ` · ${p.status}`), color: NECK,
      style: flip === 1 ? 'label_down' : 'label_up', textColor: '#ffffff', size: 'small', align: 'center',
    },
  });
  return { lines, labels };
}

function chartPatternStudy(p: Params): Study {
  const patterns = new ChartPatterns(new Set((Object.keys(NAMES) as PatternKind[]).filter((k) => p[k])));
  let at = 0;
  let drawings: ScriptDrawings | null = null;
  return {
    step(c: Candle, commit: boolean) {
      patterns.step(c, commit, at);
      at += commit ? 1 : 0;
      drawings = null;
      return { values: [] };
    },
    drawings: () => {
      if (!drawings) {
        let shown = patterns.patterns(!!p.emerging).filter((f) => SHOWN[Math.min(p.show, 2)].includes(f.status));
        if (p.show === 3) {
          shown = shown.slice(-1);
        }
        const each = shown.map((f) => drawPattern(f, patterns.lastBar, SHOWN[p.targets].includes(f.status)));
        drawings = { lines: each.flatMap((d) => d.lines), labels: each.flatMap((d) => d.labels), boxes: [], tables: [] };
      }
      return drawings;
    },
  };
}

export const DRAWN = {
  patterns: (p) => {
    const patterns = new CandlePatterns(PATTERN_GROUPS.flatMap(([key]) => (p[key] ? [key] : [])));
    return {
      step(c, commit) {
        const hits = patterns.step(c, commit);
        if (!hits.length) {
          return { values: [] };
        }
        const bull = hits.filter((h) => h.side === 1).map((h) => h.name);
        const other = hits.filter((h) => h.side !== 1);
        const markers: BarMarker[] = [];
        if (bull.length) {
          markers.push({ price: c.low, position: 'below', color: UP, text: bull.join(' · ') });
        }
        if (other.length) {
          const color = other.some((h) => h.side === -1) ? DOWN : NEUTRAL;
          markers.push({ price: c.high, position: 'above', color, text: other.map((h) => h.name).join(' · ') });
        }
        return { values: [], markers };
      },
    };
  },
  zigzag: (p) => {
    const zz = new ZigZag(p.depth, p.deviation);
    return {
      step(c, commit) {
        zz.step(c, commit);
        return { values: [] };
      },
      drawings: () => {
        const points = zz.points().slice(-SWINGS_DRAWN);
        if (p.extend && zz.tip) {
          points.push(zz.tip);
        }
        const lines = points.slice(1).map((b, k) => ({ shape: swingLine(points[k], b, 'solid') }));
        const labels = p.labels ? points.map((b, k) => ({ shape: swingLabel(b, k > 0 ? points[k - 1] : null) })) : [];
        return { lines, labels, boxes: [], tables: [] };
      },
    };
  },
  autofib: (p) => {
    const zz = new ZigZag(p.depth, 0);
    const atr = new Atr(10);
    return {
      step(c, commit) {
        zz.step(c, commit, (atr.step(c, commit) / c.close) * 100 * p.deviation);
        return { values: [] };
      },
      drawings: () => {
        const points = zz.points();
        if (points.length < 2) {
          return NOTHING;
        }
        const [from, to] = points.slice(-2);
        const [zero, one] = p.reverse ? [from.price, to.price] : [to.price, from.price];
        const extend = p.extendLeft ? (p.extendRight ? 'both' : 'left') : p.extendRight ? 'right' : 'none';
        const levels = FIB_LEVELS.filter(([level]) => p[fibKey(level)]).map(([level, color]) => ({
          level,
          color,
          price: zero + (one - zero) * level,
        }));
        const swing: ScriptLine = { ...swingLine(from, to, 'dashed'), color: '#787b86', width: 1 };
        return {
          lines: [
            { shape: swing },
            ...levels.map(({ price, color }) => ({ shape: fibLine(from.index, to.index, price, color, extend) })),
          ],
          labels: levels.map(({ level, price, color }) => ({ shape: fibLabel(from.index, level, price, color) })),
          boxes: levels
            .slice(1)
            .map((l, k) => ({ shape: fibFill(from.index, to.index, levels[k].price, l.price, l.color, extend) })),
          tables: [],
        };
      },
    };
  },
  chartpatterns: chartPatternStudy,
} satisfies Record<string, (p: Params) => Study>;
