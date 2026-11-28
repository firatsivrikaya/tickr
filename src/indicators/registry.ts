import type { Calendar, Interval } from '../data/intervals.ts';
import type { Candle, DerivativeKind, DerivativePoint, ExchangeZone, FundamentalPoint } from '../data/types.ts';
import { repeatHue } from './hue.ts';
import type { Kernel } from './kernels.ts';
import type { PatternGroup } from './patterns.ts';
import type { SwingPoint } from './zigzag.ts';
import { symbolSeries } from './intrabars.ts';

import * as K from './studyLib.ts';

export type Params = Record<string, number>;
// A script's text inputs (sessions, symbols, notes) by key, kept apart from the numbers every indicator computes with.
export type Texts = Record<string, string>;

export interface Input {
  key: string;
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  // An on/off switch, stored as 1 or 0.
  toggle?: boolean;
  // Labels of a choice, stored as the index of the one picked.
  options?: string[];
  legacyKey?: string;
  // A text input's default; its value is kept in the indicator's texts, not its params.
  text?: string;
  // A colour, stored as the number 0xRRGGBBAA, or -1 for none.
  color?: boolean;
  // Switches one of the indicator's drawings on or off, so the settings list it under Style.
  style?: boolean;
  // A script's layout of its settings: the section it is listed under, the row it shares with others of the same id
  // in that section, and its help text.
  group?: string;
  inline?: string;
  tooltip?: string;
}

export interface SeriesStyle {
  label: string;
  color: string;
  style?: 'line' | 'histogram' | 'dots' | 'area' | 'candles';
  // For candles: the (hidden) series holding each bar's open; this one holds its close.
  open?: number;
  // Where histograms and areas start from (Pine's histbase); 0 when not set.
  base?: number;
  stepped?: boolean;
  offset?: number;
  hidden?: boolean;
  width?: number;
}

export interface Fill {
  a: number;
  b: number;
  color: string;
  colorBelow?: string;
  // A hidden series whose per-bar colours paint the fill bar by bar; a bar without one isn't filled.
  colors?: number;
  // Two hidden series, each a price and a colour per bar: the fill shades from the first to the second.
  gradient?: [number, number];
}

export interface BarMarker {
  back?: number;
  price: number;
  position: 'above' | 'below';
  color: string;
  text?: string;
  dot?: boolean;
  // A triangle pointing away from the bar, as Williams Fractals draws them.
  away?: boolean;
}

export interface Marker extends Omit<BarMarker, 'back'> {
  index: number;
}

export interface Ray {
  index: number;
  price: number;
  color: string;
}

export interface StudyBar {
  values: number[];
  colors?: (string | undefined)[];
  markers?: BarMarker[];
}

export interface Study {
  step(c: Candle, commit: boolean): StudyBar;
  rays?(): Ray[];
  drawings?(): ScriptDrawings;
  strategy?(): StrategyReport;
  intrabars?(): string[];
}

export interface StrategyTrade {
  entryId: string;
  entryComment: string;
  direction: 1 | -1;
  qty: number;
  entryBar: number;
  entryTime: number;
  entryPrice: number;
  commission: number;
  exitId?: string;
  exitComment?: string;
  exitBar?: number;
  exitTime?: number;
  exitPrice?: number;
  profit?: number;
}

export interface StrategyMetrics {
  initialCapital: number;
  netProfit: number;
  netProfitPct: number;
  openProfit: number;
  grossProfit: number;
  grossLoss: number;
  profitFactor: number;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  avgTrade: number;
  avgWin: number;
  avgLoss: number;
  largestWin: number;
  largestLoss: number;
  maxDrawdown: number;
  maxDrawdownPct: number;
  commission: number;
  avgBarsInTrade: number;
  buyHoldPct: number;
  // Percent a year, from strategy(risk_free_rate).
  riskFreeRate: number;
}

export interface StrategyReport {
  trades: readonly StrategyTrade[];
  open: readonly StrategyTrade[];
  equity: readonly { time: number; equity: number }[];
  metrics: StrategyMetrics;
}

// Objects drawn by scripts (Pine's line.new, label.new, box.new). x is a bar index, or a time with xloc 'time'.
export interface ScriptLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  xloc: 'bar' | 'time';
  extend: 'none' | 'left' | 'right' | 'both';
  color: string | null;
  style: 'solid' | 'dashed' | 'dotted' | 'arrow_left' | 'arrow_right' | 'arrow_both';
  width: number;
}

export interface ScriptLabel {
  x: number;
  y: number;
  xloc: 'bar' | 'time';
  yloc: 'price' | 'abovebar' | 'belowbar';
  text: string;
  color: string | null;
  style: string;
  textColor: string | null;
  size: 'auto' | 'tiny' | 'small' | 'normal' | 'large' | 'huge';
  align: 'left' | 'center' | 'right';
}

export interface ScriptBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  xloc: 'bar' | 'time';
  extend: 'none' | 'left' | 'right' | 'both';
  borderColor: string | null;
  borderWidth: number;
  borderStyle: ScriptLine['style'];
  bgColor: string | null;
  text: string;
  textSize: ScriptLabel['size'];
  textColor: string | null;
  halign: 'left' | 'center' | 'right';
  valign: 'top' | 'center' | 'bottom';
}

export interface ScriptCell {
  text: string;
  textColor: string | null;
  bgColor: string | null;
  size: ScriptLabel['size'];
  halign: 'left' | 'center' | 'right';
  valign: 'top' | 'center' | 'bottom';
}

export interface ScriptTable {
  position: `${'top' | 'middle' | 'bottom'}_${'left' | 'center' | 'right'}`;
  columns: number;
  rows: number;
  bgColor: string | null;
  frameColor: string | null;
  frameWidth: number;
  borderColor: string | null;
  borderWidth: number;
  // Row-major: cell (c, r) is at r * columns + c.
  cells: (ScriptCell | null)[];
  merges: { c0: number; r0: number; c1: number; r1: number }[];
}

export interface ScriptDrawings {
  lines: readonly { shape: ScriptLine }[];
  labels: readonly { shape: ScriptLabel }[];
  boxes: readonly { shape: ScriptBox }[];
  tables: readonly { shape: ScriptTable }[];
}

export interface ComputeContext {
  intervalMs: number;
  sessionOf: (time: number) => number;
  // The chart's last bar as the runner knows it, for Pine's last_bar_index and last_bar_time on every bar.
  lastBar?: { index: number; time: number };
  // Oldest first.
  derivatives?: (kind: DerivativeKind) => readonly DerivativePoint[] | null;
  // Oldest first.
  fundamentals?: () => readonly FundamentalPoint[] | null;
  calendar?: Calendar;
  // The market's time zone, which sessionOf follows, for a script run in a worker where functions can't go.
  zone?: ExchangeZone;
  // The bars leave out extended hours, so a session runs only through the regular one.
  regularHours?: boolean;
  // Bars of a longer interval from before the chart's first bar, to warm up indicators computed on that interval.
  history?: (interval: Interval) => readonly Candle[] | null;
  // Bars of a shorter Pine timeframe ("1", "5", "1S"…) inside the chart's, oldest first, the last of them maybe still
  // forming, for scripts that request them.
  intrabars?: (timeframe: string) => readonly Candle[] | null;
}

export type IndicatorGroup =
  | 'Moving averages'
  | 'Trend & bands'
  | 'Momentum'
  | 'Volume'
  | 'Volatility'
  | 'Levels & signals'
  | 'Derivatives'
  | 'Fundamentals'
  | 'Strategies'
  | 'Scripts';

export interface IndicatorAlert {
  title: string;
  message: string;
  seriesIndex: number;
}

export interface IndicatorDef {
  id: string;
  name: string;
  group: IndicatorGroup;
  author?: string;
  about?: string;
  overlay: boolean;
  inputs: Input[];
  label(p: Params, texts?: Texts): string;
  series: SeriesStyle[] | ((p: Params) => SeriesStyle[]);
  range?: [number, number];
  levels?: number[];
  // Each level's colour where TradingView gives one; the theme's otherwise.
  levelColors?: string[];
  // A middle level drawn fainter than the others, as TradingView draws 50 on RSI.
  midline?: number;
  // Shading between the outer two levels, in TradingView's colours for the indicator.
  zone?: Zone;
  fills?: Fill[] | ((p: Params) => Fill[]);
  // Hidden series whose per-bar colours recolour the price bars, or shade the pane behind the indicator.
  barColors?: number;
  backgrounds?: number[];
  autoscale?: boolean;
  profile?: boolean;
  // A profile per trading session rather than one over the visible bars.
  sessions?: boolean;
  alerts?: IndicatorAlert[];
  // Changes when a definition is replaced under the same id (an edited script), so charts rebuild it.
  revision?: number;
  // A Pine script's source, so it can run in a worker.
  source?: string;
  // The server has no futures data, so these can't back a server-side alert.
  derivative?: DerivativeKind;
  // Reads the company's filings, which the chart fetches for it; the server has none to back an alert either.
  fundamental?: boolean;
  // Reads another symbol's bars at the chart's interval, which the chart fetches for it.
  otherSymbol?: boolean;
  // Shorter Pine timeframes a script requests bars of, which the chart fetches for it.
  intrabars?: string[];
  // Reads only the close, so any price (an index into SOURCES, its default) can stand in for it.
  priceSource?: number;
  // Offers a moving average of its first line, as TradingView's oscillators do.
  smoothing?: boolean;
  // The smoothing type shown at first (an index into the moving average types); none unless TradingView shows one.
  smoothingDefault?: number;
  create(p: Params, ctx: ComputeContext, texts?: Texts): Study;
}

// Pine's color.green and color.red, and TradingView's light blue fill inside bands and channels.
const PINE_GREEN = '#4caf50';
const PINE_RED = '#f23645';
const LIGHT_BLUE_FILL = 'rgba(33, 150, 243, 0.05)';

// TradingView's band fills between overbought and oversold.
const PURPLE_BAND = 'rgba(126, 87, 194, 0.1)';
const BLUE_BAND = 'rgba(33, 150, 243, 0.1)';

const UP = '#26b67f';
const DOWN = '#ef4f5f';
const DAY_MS = 86_400_000;
const NEUTRAL = '#8b93a7';
// Zig Zag keeps its latest swings on the chart, as scripts keep their latest lines.
const SWINGS_DRAWN = 300;
const ZIGZAG = '#2962ff';
// TradingView's Auto Fib Retracement levels: value, colour and whether it shows by default.
const FIB_LEVELS: [number, string, boolean][] = [
  [-0.65, '#009688', false],
  [-0.618, '#009688', false],
  [-0.382, '#81c784', false],
  [-0.236, '#f44336', false],
  [0, '#787b86', true],
  [0.236, '#f44336', true],
  [0.382, '#81c784', true],
  [0.5, '#4caf50', true],
  [0.618, '#009688', true],
  [0.65, '#009688', false],
  [0.786, '#64b5f6', true],
  [1, '#787b86', true],
  [1.272, '#81c784', false],
  [1.414, '#f44336', false],
  [1.618, '#2962ff', true],
  [1.65, '#2962ff', false],
  [2.618, '#f44336', true],
  [2.65, '#f44336', false],
  [3.618, '#9c27b0', true],
  [3.65, '#9c27b0', false],
  [4.236, '#e91e63', true],
  [4.618, '#81c784', false],
];
const priceText = (v: number) => v.toLocaleString('en-US', { maximumSignificantDigits: 6 });
const volumeText = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });
const swingLine = (a: SwingPoint, b: SwingPoint, style: ScriptLine['style']): ScriptLine => ({
  x1: a.index, y1: a.price, x2: b.index, y2: b.price, xloc: 'bar', extend: 'none', color: ZIGZAG, style, width: 2,
});
// As TradingView labels a swing: its price, the change from the swing before and the volume traded on the way.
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
const fibKey = (level: number) => `fib${String(level).replace('-', 'm').replace('.', '_')}`;
const PATTERN_GROUPS: [PatternGroup, string][] = [
  ['doji', 'Doji'],
  ['engulfing', 'Engulfing'],
  ['harami', 'Harami'],
  ['hammer', 'Hammer and hanging man'],
  ['inverted', 'Inverted hammer and shooting star'],
  ['stars', 'Morning and evening star'],
  ['piercing', 'Piercing and dark cloud'],
];

const EMPTY_LEVELS: StudyBar = { values: new Array<number>(11).fill(NaN) };

const hl2 = (c: Candle) => (c.high + c.low) / 2;
const hlc3 = (c: Candle) => (c.high + c.low + c.close) / 3;

const len = (value: number, label = 'Length'): Input => ({ key: 'length', label, value, min: 1, max: 1000, step: 1 });
const num = (key: string, label: string, value: number, step = 1, min = step): Input => ({ key, label, value, min, step });
const toggle = (key: string, label: string, on: boolean): Input => ({ key, label, value: on ? 1 : 0, min: 0, max: 1, step: 1, toggle: true });

export const seriesOf = (def: IndicatorDef, p: Params) => (typeof def.series === 'function' ? def.series(p) : def.series);
const NO_FILLS: Fill[] = [];
export const fillsOf = (def: IndicatorDef, p: Params) => (typeof def.fills === 'function' ? def.fills(p) : (def.fills ?? NO_FILLS));
export const defaultParams = (def: IndicatorDef): Params => Object.fromEntries(def.inputs.map((i) => [i.key, i.value]));

export function paramsOf(def: IndicatorDef, saved: Params): Params {
  const p = { ...defaultParams(def), ...saved };
  for (const i of def.inputs) {
    if (i.legacyKey !== undefined && saved[i.key] === undefined && saved[i.legacyKey] !== undefined) {
      p[i.key] = saved[i.legacyKey];
    }
  }
  return p;
}

const closeStudy = (k: Kernel): Study => ({ step: (c, commit) => ({ values: [k.step(c.close, commit)] }) });

function movingAverage(
  id: string,
  name: string,
  short: string,
  color: string,
  length: number,
  make: (p: Params) => Kernel,
  extra: Partial<IndicatorDef> = {},
): IndicatorDef {
  return {
    id,
    name,
    group: 'Moving averages',
    overlay: true,
    inputs: [len(length)],
    label: (p) => `${short} ${p.length}`,
    series: [{ label: short, color }],
    create: (p) => closeStudy(make(p)),
    priceSource: 0,
    ...extra,
  };
}

function slopeColored(k: Kernel): Study {
  const prev = new K.Prev();
  return {
    step(c, commit) {
      const v = k.step(c.close, commit);
      const before = prev.step(v, commit);
      return { values: [v], colors: [v >= before ? UP : DOWN] };
    },
  };
}

function flipMarkers(prevDir: number, dir: number, price: number): BarMarker[] | undefined {
  if (prevDir === -1 && dir === 1) {
    return [{ price, position: 'below', color: UP, text: 'Buy' }];
  }
  if (prevDir === 1 && dir === -1) {
    return [{ price, position: 'above', color: DOWN, text: 'Sell' }];
  }
  return undefined;
}

const PIVOT_TYPES = ['Traditional', 'Fibonacci', 'Woodie', 'Classic', 'DM', 'Camarilla'];
const PIVOT_TIMEFRAMES = ['Auto', 'Daily', 'Weekly', 'Monthly', 'Quarterly', 'Yearly', 'Biyearly', 'Triyearly', 'Quinquennially', 'Decennially'];

// The period each bar's pivots come from. Auto is TradingView's: daily up to 15-minute charts, weekly on longer
// intraday ones, monthly on daily charts and yearly above.
function pivotPeriod(ctx: ComputeContext, choice: number): (t: number) => number {
  const ms = ctx.intervalMs;
  const pick = choice !== 0 ? choice : ms <= 15 * 60_000 ? 1 : ms < DAY_MS ? 2 : ms < 7 * DAY_MS ? 3 : 5;
  const day = ctx.sessionOf;
  const month = (t: number) => {
    const d = new Date(day(t) * DAY_MS);
    return d.getUTCFullYear() * 12 + d.getUTCMonth();
  };
  if (pick === 1) {
    return day;
  }
  if (pick === 2) {
    return (t) => Math.floor((day(t) + 3) / 7);
  }
  if (pick === 3) {
    return month;
  }
  if (pick === 4) {
    return (t) => Math.floor(month(t) / 3);
  }
  const years = [1, 2, 3, 5, 10][pick - 5];
  return (t) => Math.floor(Math.floor(month(t) / 12) / years);
}

// TradingView labels the levels of the latest 15 periods.
const PIVOT_PERIODS_LABELLED = 15;
const pivotLabel = (x: number, y: number, text: string): ScriptLabel => ({
  x, y, xloc: 'bar', yloc: 'price', text, color: null, style: 'label_right', textColor: '#fb8c00', size: 'normal',
  align: 'right',
});

// The levels each pivot type has, in the order P, R1, S1 … R5, S5.
const PIVOT_LEVELS = ['P', 'R1', 'S1', 'R2', 'S2', 'R3', 'S3', 'R4', 'S4', 'R5', 'S5'];
const PIVOT_DEPTH = [11, 7, 9, 9, 3, 11];

// The moving averages TradingView's built-ins let you pick, with their place in MA_TYPES.
const MA_KINDS = ['SMA', 'EMA', 'SMMA (RMA)', 'WMA', 'VWMA'];
const MA_KIND_TYPES = [1, 3, 4, 5, 6];
const RIBBON: [number, string][] = [
  [20, '#f6c309'],
  [50, '#fb9800'],
  [100, '#fb6500'],
  [200, '#f60c0c'],
];

const MOVING_AVERAGES: IndicatorDef[] = [
  movingAverage('sma', 'Simple Moving Average', 'SMA', '#2196f3', 9, (p) => new K.Sma(p.length)),
  movingAverage('ema', 'Exponential Moving Average', 'EMA', '#2196f3', 9, (p) => new K.Ema(p.length)),
  movingAverage('wma', 'Weighted Moving Average', 'WMA', '#2196f3', 9, (p) => new K.Wma(p.length)),
  movingAverage('hma', 'Hull Moving Average', 'HMA', UP, 9, (p) => new K.Hma(p.length), {
    create: (p) => slopeColored(new K.Hma(p.length)),
  }),
  movingAverage('dema', 'Double EMA (DEMA)', 'DEMA', '#43a047', 9, (p) => new K.Dema(p.length)),
  movingAverage('tema', 'Triple EMA (TEMA)', 'TEMA', '#2962ff', 9, (p) => new K.Tema(p.length)),
  movingAverage('rma', 'Smoothed Moving Average (RMA / SMMA)', 'RMA', '#673ab7', 7, (p) => new K.Rma(p.length)),
  movingAverage('zlema', 'Zero-Lag EMA', 'ZLEMA', '#c56cf0', 20, (p) => new K.Zlema(p.length)),
  movingAverage('lsma', 'Least Squares Moving Average (LSMA)', 'LSMA', '#2962ff', 25, (p) => new K.Linreg(p.length)),
  movingAverage('mcginley', 'McGinley Dynamic', 'McGinley', '#2962ff', 14, (p) => new K.McGinley(p.length)),
  {
    id: 'vwma',
    priceSource: 0,
    name: 'Volume-Weighted Moving Average',
    group: 'Moving averages',
    overlay: true,
    inputs: [len(20)],
    label: (p) => `VWMA ${p.length}`,
    series: [{ label: 'VWMA', color: '#2962ff' }],
    create: (p) => {
      const pv = new K.Sum(p.length);
      const v = new K.Sum(p.length);
      return { step: (c, commit) => ({ values: [pv.step(c.close * c.volume, commit) / v.step(c.volume, commit)] }) };
    },
  },
  {
    id: 'kama',
    priceSource: 0,
    name: 'Kaufman Adaptive Moving Average (KAMA)',
    group: 'Moving averages',
    overlay: true,
    inputs: [len(10, 'Efficiency length'), num('fast', 'Fast length', 2), num('slow', 'Slow length', 30)],
    label: (p) => `KAMA ${p.length} ${p.fast} ${p.slow}`,
    series: [{ label: 'KAMA', color: '#2962ff' }],
    create: (p) => closeStudy(new K.Kama(p.length, p.fast, p.slow)),
  },
  {
    id: 'alma',
    priceSource: 0,
    name: 'Arnaud Legoux Moving Average (ALMA)',
    group: 'Moving averages',
    overlay: true,
    inputs: [len(9), num('offset', 'Offset', 0.85, 0.01, 0), num('sigma', 'Sigma', 6, 0.1)],
    label: (p) => `ALMA ${p.length} ${p.offset} ${p.sigma}`,
    series: [{ label: 'ALMA', color: '#2962ff' }],
    create: (p) => closeStudy(new K.Alma(p.length, p.offset, p.sigma)),
  },
  {
    id: 'macross',
    priceSource: 0,
    name: 'MA Cross',
    group: 'Moving averages',
    overlay: true,
    inputs: [num('fast', 'Short MA length', 9), num('slow', 'Long MA length', 21)],
    label: (p) => `MA Cross ${p.fast} ${p.slow}`,
    series: [
      { label: 'Short MA', color: '#ff6d00' },
      { label: 'Long MA', color: '#43a047' },
      { label: 'Cross', color: '#2962ff', style: 'dots', width: 4 },
    ],
    create: (p) => {
      const fast = new K.Sma(p.fast);
      const slow = new K.Sma(p.slow);
      const cross = new K.Cross();
      return {
        step(c, commit) {
          const f = fast.step(c.close, commit);
          const s = slow.step(c.close, commit);
          return { values: [f, s, cross.step(f, s, commit) === 0 ? NaN : f] };
        },
      };
    },
  },
  {
    id: 'ribbon',
    name: 'MA Ribbon',
    group: 'Moving averages',
    overlay: true,
    inputs: RIBBON.flatMap(([length], k) => [
      toggle(`show${k + 1}`, `MA #${k + 1}`, true),
      { key: `type${k + 1}`, label: `MA #${k + 1} type`, value: 0, options: [...MA_KINDS] },
      num(`length${k + 1}`, `MA #${k + 1} length`, length),
    ]),
    label: () => 'MA Ribbon',
    series: (p) => RIBBON.map(([, color], k) => ({ label: `MA #${k + 1}`, color, hidden: !p[`show${k + 1}`] })),
    create: (p) => {
      const mas = RIBBON.map((_, k) => averageOf(MA_KIND_TYPES[p[`type${k + 1}`]] ?? 1, p[`length${k + 1}`]));
      return {
        step: (c, commit) => ({ values: mas.map((ma, k) => (p[`show${k + 1}`] ? ma(c.close, c.volume, commit) : NaN)) }),
      };
    },
  },
];

// TradingView's VWAP bands: the first on by default, each with its multiplier.
const VWAP_BANDS: [number, string, string, boolean][] = [
  [1, PINE_GREEN, 'rgba(76, 175, 80, 0.05)', true],
  [2, '#808000', 'rgba(128, 128, 0, 0.05)', false],
  [3, '#089981', 'rgba(8, 153, 129, 0.05)', false],
];

const TREND_AND_BANDS: IndicatorDef[] = [
  {
    id: 'supertrend',
    name: 'SuperTrend',
    group: 'Trend & bands',
    overlay: true,
    inputs: [num('atr', 'ATR length', 10), num('mult', 'Multiplier', 3, 0.1), toggle('labels', 'Buy and sell labels', false)],
    label: (p) => `SuperTrend ${p.atr} ${p.mult}`,
    series: [
      { label: 'Up', color: PINE_GREEN },
      { label: 'Down', color: PINE_RED },
      { label: 'Body middle', color: PINE_GREEN, hidden: true },
    ],
    fills: [
      { a: 2, b: 0, color: 'rgba(76, 175, 80, 0.1)' },
      { a: 2, b: 1, color: 'rgba(242, 54, 69, 0.1)' },
    ],
    create: (p) => {
      const st = new K.SuperTrend(p.atr, p.mult);
      const prevDir = new K.Prev();
      let first = true;
      return {
        step(c, commit) {
          const { line, dir } = st.step(c, commit);
          const before = prevDir.step(dir, commit);
          const middle = first ? NaN : (c.open + c.close) / 2;
          if (commit) {
            first = false;
          }
          return {
            values: [dir === 1 ? line : NaN, dir === -1 ? line : NaN, middle],
            markers: p.labels ? flipMarkers(before, dir, line) : undefined,
          };
        },
      };
    },
  },
  {
    id: 'psar',
    name: 'Parabolic SAR',
    group: 'Trend & bands',
    overlay: true,
    inputs: [num('start', 'Start', 0.02, 0.01), num('inc', 'Increment', 0.02, 0.01), num('max', 'Maximum', 0.2, 0.01)],
    label: (p) => `SAR ${p.start} ${p.inc} ${p.max}`,
    series: [{ label: 'SAR', color: '#2962ff', style: 'dots' }],
    create: (p) => {
      const sar = new K.Psar(p.start, p.inc, p.max);
      return {
        step(c, commit) {
          const value = sar.step(c, commit);
          return { values: [value], colors: [sar.isBelow ? UP : DOWN] };
        },
      };
    },
  },
  {
    id: 'ichimoku',
    name: 'Ichimoku Cloud',
    group: 'Trend & bands',
    overlay: true,
    inputs: [
      num('conversion', 'Conversion line', 9),
      num('base', 'Base line', 26),
      num('spanB', 'Leading span B', 52),
      num('shift', 'Displacement', 26),
      { key: 'lines', label: 'Conversion, base and lagging lines', value: 1, min: 0, max: 1, step: 1, toggle: true },
    ],
    label: (p) => `Ichimoku ${p.conversion} ${p.base} ${p.spanB} ${p.shift}`,
    // With the lines off only the cloud shows, as Tunç Şatıroğlu reads it.
    series: (p) => [
      { label: 'Conversion', color: '#2962ff', hidden: !p.lines },
      { label: 'Base', color: '#b71c1c', hidden: !p.lines },
      { label: 'Lagging', color: '#43a047', offset: -(p.shift - 1), hidden: !p.lines },
      { label: 'Span A', color: '#a5d6a7', offset: p.shift - 1 },
      { label: 'Span B', color: '#ef9a9a', offset: p.shift - 1 },
    ],
    fills: [{ a: 3, b: 4, color: 'rgba(67, 160, 71, 0.1)', colorBelow: 'rgba(244, 67, 54, 0.1)' }],
    create: (p) => {
      const mid = (n: number) => {
        const hh = new K.Highest(n);
        const ll = new K.Lowest(n);
        return (c: Candle, commit: boolean) => (hh.step(c.high, commit) + ll.step(c.low, commit)) / 2;
      };
      const conversion = mid(p.conversion);
      const base = mid(p.base);
      const spanB = mid(p.spanB);
      return {
        step(c, commit) {
          const conv = conversion(c, commit);
          const b = base(c, commit);
          return { values: [conv, b, c.close, (conv + b) / 2, spanB(c, commit)] };
        },
      };
    },
  },
  {
    id: 'alligator',
    name: 'Williams Alligator',
    group: 'Trend & bands',
    overlay: true,
    inputs: [
      num('jaw', 'Jaw length', 13),
      num('teeth', 'Teeth length', 8),
      num('lips', 'Lips length', 5),
      num('jawOffset', 'Jaw offset', 8, 1, 0),
      num('teethOffset', 'Teeth offset', 5, 1, 0),
      num('lipsOffset', 'Lips offset', 3, 1, 0),
    ],
    label: (p) => `Alligator ${p.jaw} ${p.teeth} ${p.lips}`,
    series: (p) => [
      { label: 'Jaw', color: '#2962ff', offset: p.jawOffset },
      { label: 'Teeth', color: '#e91e63', offset: p.teethOffset },
      { label: 'Lips', color: '#66bb6a', offset: p.lipsOffset },
    ],
    create: (p) => {
      const lines = [p.jaw, p.teeth, p.lips].map((n) => new K.Rma(n));
      return {
        step: (c, commit) => ({ values: [lines[0].step(hl2(c), commit), lines[1].step(hl2(c), commit), lines[2].step(hl2(c), commit)] }),
      };
    },
  },
  {
    id: 'chandelier',
    name: 'Chandelier Exit',
    group: 'Trend & bands',
    overlay: true,
    inputs: [len(22), num('atr', 'ATR length', 22), num('mult', 'ATR multiplier', 3, 0.01)],
    label: (p) => `Chandelier ${p.length} ${p.atr} ${p.mult}`,
    series: [
      { label: 'Long exit', color: '#2962ff' },
      { label: 'Short exit', color: '#ff6d00' },
    ],
    create: (p) => {
      const atr = new K.Atr(p.atr);
      const hh = new K.Highest(p.length);
      const ll = new K.Lowest(p.length);
      return {
        step(c, commit) {
          const a = p.mult * atr.step(c, commit);
          return { values: [hh.step(c.high, commit) - a, ll.step(c.low, commit) + a] };
        },
      };
    },
  },
  {
    id: 'bb',
    priceSource: 0,
    name: 'Bollinger Bands',
    group: 'Trend & bands',
    overlay: true,
    inputs: [len(20), num('mult', 'StdDev', 2, 0.1), { key: 'basis', label: 'Basis MA type', value: 0, options: [...MA_KINDS] }],
    label: (p) => `BB ${p.length} ${p.mult}`,
    series: [
      { label: 'Upper', color: '#f23645' },
      { label: 'Basis', color: '#2962ff' },
      { label: 'Lower', color: '#089981' },
    ],
    fills: [{ a: 0, b: 2, color: LIGHT_BLUE_FILL }],
    create: (p) => {
      const mid = averageOf(MA_KIND_TYPES[p.basis] ?? 1, p.length);
      const sd = new K.Stdev(p.length);
      return {
        step(c, commit) {
          const m = mid(c.close, c.volume, commit);
          const d = p.mult * sd.step(c.close, commit);
          return { values: [m + d, m, m - d] };
        },
      };
    },
  },
  {
    id: 'keltner',
    name: 'Keltner Channels',
    group: 'Trend & bands',
    overlay: true,
    inputs: [len(20), num('atr', 'ATR length', 10), num('mult', 'Multiplier', 2, 0.1)],
    label: (p) => `KC ${p.length} ${p.atr} ${p.mult}`,
    series: [
      { label: 'Upper', color: '#2962ff' },
      { label: 'Basis', color: '#2962ff' },
      { label: 'Lower', color: '#2962ff' },
    ],
    fills: [{ a: 0, b: 2, color: LIGHT_BLUE_FILL }],
    create: (p) => {
      const mid = new K.Ema(p.length);
      const atr = new K.Atr(p.atr);
      return {
        step(c, commit) {
          const m = mid.step(c.close, commit);
          const d = p.mult * atr.step(c, commit);
          return { values: [m + d, m, m - d] };
        },
      };
    },
  },
  {
    id: 'donchian',
    name: 'Donchian Channels',
    group: 'Trend & bands',
    overlay: true,
    inputs: [len(20)],
    label: (p) => `DC ${p.length}`,
    series: [
      { label: 'Upper', color: '#2962ff' },
      { label: 'Basis', color: '#ff6d00' },
      { label: 'Lower', color: '#2962ff' },
    ],
    fills: [{ a: 0, b: 2, color: LIGHT_BLUE_FILL }],
    create: (p) => {
      const hh = new K.Highest(p.length);
      const ll = new K.Lowest(p.length);
      return {
        step(c, commit) {
          const u = hh.step(c.high, commit);
          const l = ll.step(c.low, commit);
          return { values: [u, (u + l) / 2, l] };
        },
      };
    },
  },
  {
    id: 'vwap',
    name: 'VWAP (session)',
    group: 'Trend & bands',
    overlay: true,
    inputs: [
      { key: 'mode', label: 'Bands calculation mode', value: 0, options: ['Standard deviation', 'Percentage'] },
      ...VWAP_BANDS.flatMap(([n, , , on]) => [toggle(`band${n}`, `Bands #${n}`, on), num(`mult${n}`, `Bands multiplier #${n}`, n, 0.5, 0)]),
    ],
    label: () => 'VWAP',
    series: (p) => [
      { label: 'VWAP', color: '#2962ff' },
      ...VWAP_BANDS.flatMap(([n, color]) => [
        { label: `Upper band #${n}`, color, hidden: !p[`band${n}`] },
        { label: `Lower band #${n}`, color, hidden: !p[`band${n}`] },
      ]),
    ],
    fills: VWAP_BANDS.map(([, , color], k) => ({ a: 2 * k + 1, b: 2 * k + 2, color })),
    create: (p, ctx) => {
      let session = NaN;
      let pv = 0;
      let pv2 = 0;
      let vol = 0;
      return {
        step(c, commit) {
          const s = ctx.sessionOf(c.time);
          const fresh = s !== session;
          const tp = hlc3(c);
          const nextPv = (fresh ? 0 : pv) + tp * c.volume;
          const nextPv2 = (fresh ? 0 : pv2) + tp * tp * c.volume;
          const nextVol = (fresh ? 0 : vol) + c.volume;
          if (commit) {
            [session, pv, pv2, vol] = [s, nextPv, nextPv2, nextVol];
          }
          const vwap = nextVol > 0 ? nextPv / nextVol : tp;
          const stdev = nextVol > 0 ? Math.sqrt(Math.max(nextPv2 / nextVol - vwap * vwap, 0)) : 0;
          const basis = p.mode === 1 ? vwap * 0.01 : stdev;
          const values = [vwap];
          for (const [n] of VWAP_BANDS) {
            const width = p[`band${n}`] ? p[`mult${n}`] * basis : NaN;
            values.push(vwap + width, vwap - width);
          }
          return { values };
        },
      };
    },
  },
];

function oscillator(
  id: string,
  name: string,
  inputs: Input[],
  label: (p: Params) => string,
  series: SeriesStyle[],
  create: (p: Params, ctx: ComputeContext) => Study,
  extra: Partial<IndicatorDef> = {},
): IndicatorDef {
  return { id, name, group: 'Momentum', overlay: false, inputs, label, series, create, ...extra };
}

const MACD_INPUTS: Input[] = [
  num('fast', 'Fast length', 12),
  num('slow', 'Slow length', 26),
  num('signal', 'Signal length', 9),
  { key: 'oscType', label: 'Oscillator MA type', value: 0, options: ['EMA', 'SMA'] },
  { key: 'signalType', label: 'Signal line MA type', value: 0, options: ['EMA', 'SMA'] },
];

// MACD on any value: the gap between a fast and a slow average, as a percentage of the slow one if asked (PVO).
function macdStudy(p: Params, value: (c: Candle) => number, percent: boolean): Study {
  const fast = p.oscType ? new K.Sma(p.fast) : new K.Ema(p.fast);
  const slow = p.oscType ? new K.Sma(p.slow) : new K.Ema(p.slow);
  const signal = p.signalType ? new K.Sma(p.signal) : new K.Ema(p.signal);
  const prevHist = new K.Prev();
  return {
    step(c, commit) {
      const x = value(c);
      const f = fast.step(x, commit);
      const s = slow.step(x, commit);
      const line = percent ? (100 * (f - s)) / s : f - s;
      const sig = signal.step(line, commit);
      const hist = line - sig;
      const before = prevHist.step(hist, commit);
      const rising = hist >= before;
      const color = hist >= 0 ? (rising ? '#26a69a' : '#b2dfdb') : rising ? '#ffcdd2' : '#ff5252';
      return { values: [hist, line, sig], colors: [color] };
    },
  };
}

const MOMENTUM: IndicatorDef[] = [
  oscillator(
    'rsi',
    'Relative Strength Index (RSI)',
    [len(14)],
    (p) => `RSI ${p.length}`,
    [{ label: 'RSI', color: '#7e57c2' }],
    (p) => closeStudy(new K.Rsi(p.length)),
    { priceSource: 0, smoothing: true, smoothingDefault: 1, range: [0, 100], levels: [30, 70], midline: 50, zone: { band: PURPLE_BAND, gradient: true } },
  ),
  oscillator(
    'macd',
    'MACD',
    MACD_INPUTS,
    (p) => `MACD ${p.fast} ${p.slow} ${p.signal}`,
    [
      { label: 'Hist', color: '#888', style: 'histogram' },
      { label: 'MACD', color: '#2962ff' },
      { label: 'Signal', color: '#ff6d00' },
    ],
    (p) => macdStudy(p, (c) => c.close, false),
    { priceSource: 0, levels: [], midline: 0 },
  ),
  oscillator(
    'stoch',
    'Stochastic',
    [len(14, '%K length'), num('smoothK', '%K smoothing', 1), num('smoothD', '%D smoothing', 3)],
    (p) => `Stoch ${p.length} ${p.smoothK} ${p.smoothD}`,
    [
      { label: '%K', color: '#2962ff' },
      { label: '%D', color: '#ff6d00' },
    ],
    (p) => {
      const st = new K.Stoch(p.length);
      const k = new K.Sma(p.smoothK);
      const d = new K.Sma(p.smoothD);
      return {
        step(c, commit) {
          const kv = k.step(st.stepBar(c.close, c.high, c.low, commit), commit);
          return { values: [kv, d.step(kv, commit)] };
        },
      };
    },
    { range: [0, 100], levels: [20, 80], midline: 50, zone: { band: BLUE_BAND } },
  ),
  oscillator(
    'stochrsi',
    'Stochastic RSI',
    [num('rsi', 'RSI length', 14), num('stoch', 'Stochastic length', 14), num('smoothK', 'K', 3), num('smoothD', 'D', 3)],
    (p) => `Stoch RSI ${p.rsi} ${p.stoch} ${p.smoothK} ${p.smoothD}`,
    [
      { label: 'K', color: '#2962ff' },
      { label: 'D', color: '#ff6d00' },
    ],
    (p) => {
      const rsi = new K.Rsi(p.rsi);
      const st = new K.Stoch(p.stoch);
      const k = new K.Sma(p.smoothK);
      const d = new K.Sma(p.smoothD);
      return {
        step(c, commit) {
          const kv = k.step(st.step(rsi.step(c.close, commit), commit), commit);
          return { values: [kv, d.step(kv, commit)] };
        },
      };
    },
    { priceSource: 0, range: [0, 100], levels: [20, 80], midline: 50, zone: { band: BLUE_BAND } },
  ),
  oscillator(
    'cci',
    'Commodity Channel Index (CCI)',
    [len(20)],
    (p) => `CCI ${p.length}`,
    [{ label: 'CCI', color: '#2962ff' }],
    (p) => {
      const mean = new K.Sma(p.length);
      const dev = new K.MeanDev(p.length);
      return {
        step(c, commit) {
          const tp = c.close;
          const m = mean.step(tp, commit);
          const d = dev.step(tp, commit);
          return { values: [d === 0 ? 0 : (tp - m) / (0.015 * d)] };
        },
      };
    },
    { priceSource: 5, smoothing: true, smoothingDefault: 1, levels: [-100, 100], midline: 0, zone: { band: BLUE_BAND } },
  ),
  oscillator(
    'willr',
    'Williams %R',
    [len(14)],
    (p) => `%R ${p.length}`,
    [{ label: '%R', color: '#7e57c2' }],
    (p) => {
      const st = new K.Stoch(p.length);
      return { step: (c, commit) => ({ values: [st.stepBar(c.close, c.high, c.low, commit) - 100] }) };
    },
    { range: [-100, 0], levels: [-80, -20], midline: -50, zone: { band: PURPLE_BAND } },
  ),
  oscillator(
    'ao',
    'Awesome Oscillator',
    [],
    () => 'AO',
    [{ label: 'AO', color: '#009688', style: 'histogram' }],
    () => {
      const fast = new K.Sma(5);
      const slow = new K.Sma(34);
      const prev = new K.Prev();
      return {
        step(c, commit) {
          const v = fast.step(hl2(c), commit) - slow.step(hl2(c), commit);
          return { values: [v], colors: [v >= prev.step(v, commit) ? '#009688' : '#f44336'] };
        },
      };
    },
  ),
  oscillator(
    'mom',
    'Momentum',
    [len(10)],
    (p) => `Mom ${p.length}`,
    [{ label: 'Mom', color: '#2962ff' }],
    (p) => {
      const lag = new K.Lag(p.length);
      return { step: (c, commit) => ({ values: [c.close - lag.step(c.close, commit)] }) };
    },
    { priceSource: 0, smoothing: true },
  ),
  oscillator(
    'roc',
    'Rate of Change',
    [len(9)],
    (p) => `ROC ${p.length}`,
    [{ label: 'ROC', color: '#2962ff' }],
    (p) => {
      const lag = new K.Lag(p.length);
      return {
        step(c, commit) {
          const before = lag.step(c.close, commit);
          return { values: [(100 * (c.close - before)) / before] };
        },
      };
    },
    { priceSource: 0, smoothing: true, levels: [0] },
  ),
  oscillator(
    'trix',
    'TRIX',
    [len(18)],
    (p) => `TRIX ${p.length}`,
    [{ label: 'TRIX', color: '#f44336' }],
    (p) => {
      const [e1, e2, e3] = [1, 2, 3].map(() => new K.Ema(p.length));
      const prev = new K.Prev();
      return {
        step(c, commit) {
          const v = e3.step(e2.step(e1.step(Math.log(c.close), commit), commit), commit);
          return { values: [10_000 * (v - prev.step(v, commit))] };
        },
      };
    },
    { priceSource: 0, levels: [0] },
  ),
  oscillator(
    'cmo',
    'Chande Momentum Oscillator',
    [len(9)],
    (p) => `CMO ${p.length}`,
    [{ label: 'CMO', color: '#2962ff' }],
    (p) => {
      const prev = new K.Prev();
      const ups = new K.Sum(p.length);
      const downs = new K.Sum(p.length);
      return {
        step(c, commit) {
          const d = c.close - prev.step(c.close, commit);
          const u = ups.step(Number.isNaN(d) ? NaN : Math.max(d, 0), commit);
          const dn = downs.step(Number.isNaN(d) ? NaN : Math.max(-d, 0), commit);
          return { values: [u + dn === 0 ? 0 : (100 * (u - dn)) / (u + dn)] };
        },
      };
    },
    { priceSource: 0, smoothing: true, range: [-100, 100], levels: [0] },
  ),
  oscillator(
    'uo',
    'Ultimate Oscillator',
    [num('fast', 'Fast', 7), num('mid', 'Middle', 14), num('slow', 'Slow', 28)],
    (p) => `UO ${p.fast} ${p.mid} ${p.slow}`,
    [{ label: 'UO', color: '#f44336' }],
    (p) => {
      const prev = new K.Prev();
      const [bp1, bp2, bp3, tr1, tr2, tr3] = [p.fast, p.mid, p.slow, p.fast, p.mid, p.slow].map((n) => new K.Sum(n));
      return {
        step(c, commit) {
          const pc = prev.step(c.close, commit);
          const low = Math.min(c.low, pc);
          const range = Math.max(c.high, pc) - low;
          const bp = c.close - low;
          const a1 = bp1.step(bp, commit) / tr1.step(range, commit);
          const a2 = bp2.step(bp, commit) / tr2.step(range, commit);
          const a3 = bp3.step(bp, commit) / tr3.step(range, commit);
          return { values: [(100 * (4 * a1 + 2 * a2 + a3)) / 7] };
        },
      };
    },
    { range: [0, 100] },
  ),
  oscillator(
    'fisher',
    'Fisher Transform',
    [len(9)],
    (p) => `Fisher ${p.length}`,
    [
      { label: 'Fisher', color: '#2962ff' },
      { label: 'Trigger', color: '#ff6d00' },
    ],
    (p) => {
      const hh = new K.Highest(p.length);
      const ll = new K.Lowest(p.length);
      let value = 0;
      let fish = NaN;
      return {
        step(c, commit) {
          const h = hh.step(hl2(c), commit);
          const l = ll.step(hl2(c), commit);
          if (Number.isNaN(h)) {
            return { values: [NaN, NaN] };
          }
          const pos = h === l ? 0 : (hl2(c) - l) / (h - l) - 0.5;
          const raw = 0.66 * pos + 0.67 * value;
          const v = raw > 0.99 ? 0.999 : raw < -0.99 ? -0.999 : raw;
          const f = 0.5 * Math.log((1 + v) / (1 - v)) + 0.5 * (Number.isNaN(fish) ? 0 : fish);
          const trigger = fish;
          if (commit) {
            [value, fish] = [v, f];
          }
          return { values: [f, trigger] };
        },
      };
    },
    { levels: [-1.5, -0.75, 0, 0.75, 1.5], levelColors: ['#e91e63', '#787b86', '#e91e63', '#787b86', '#e91e63'] },
  ),
  oscillator(
    'squeeze',
    'Squeeze Momentum (BB inside KC)',
    [num('bb', 'BB length', 20), num('bbMult', 'BB mult', 2, 0.1), num('kc', 'KC length', 20), num('kcMult', 'KC mult', 1.5, 0.1)],
    (p) => `Squeeze ${p.bb} ${p.bbMult} ${p.kc} ${p.kcMult}`,
    [
      { label: 'Momentum', color: UP, style: 'histogram' },
      { label: 'Squeeze', color: '#6b7383', style: 'dots' },
    ],
    (p) => {
      const bbMid = new K.Sma(p.bb);
      const bbDev = new K.Stdev(p.bb);
      const kcMid = new K.Sma(p.kc);
      const kcRange = new K.Sma(p.kc);
      const tr = new K.TrueRange();
      const hh = new K.Highest(p.kc);
      const ll = new K.Lowest(p.kc);
      const mid = new K.Sma(p.kc);
      const reg = new K.Linreg(p.kc);
      const prev = new K.Prev();
      return {
        step(c, commit) {
          const bm = bbMid.step(c.close, commit);
          const bd = p.bbMult * bbDev.step(c.close, commit);
          const km = kcMid.step(c.close, commit);
          const kr = p.kcMult * kcRange.step(tr.step(c, commit), commit);
          const on = bm - bd > km - kr && bm + bd < km + kr;
          const off = bm - bd < km - kr && bm + bd > km + kr;
          const center = ((hh.step(c.high, commit) + ll.step(c.low, commit)) / 2 + mid.step(c.close, commit)) / 2;
          const v = reg.step(c.close - center, commit);
          const before = prev.step(v, commit);
          const color = v > 0 ? (v > before ? UP : '#1e7a56') : v < before ? DOWN : '#8a2f39';
          const dot = Number.isNaN(kr) ? undefined : on ? '#f0b429' : off ? '#6b7383' : '#5b8def';
          return { values: [v, Number.isNaN(kr) ? NaN : 0], colors: [color, dot] };
        },
      };
    },
    { levels: [0] },
  ),
  oscillator(
    'wavetrend',
    'WaveTrend Oscillator',
    [num('channel', 'Channel length', 10), num('average', 'Average length', 21)],
    (p) => `WaveTrend ${p.channel} ${p.average}`,
    [
      { label: 'Diff', color: 'rgba(91, 141, 239, 0.45)', style: 'histogram' },
      { label: 'WT1', color: UP },
      { label: 'WT2', color: DOWN },
    ],
    (p) => {
      const esa = new K.Ema(p.channel);
      const dev = new K.Ema(p.channel);
      const tci = new K.Ema(p.average);
      const signal = new K.Sma(4);
      return {
        step(c, commit) {
          const ap = hlc3(c);
          const e = esa.step(ap, commit);
          const d = dev.step(Math.abs(ap - e), commit);
          const wt1 = tci.step(d === 0 ? 0 : (ap - e) / (0.015 * d), commit);
          const wt2 = signal.step(wt1, commit);
          return { values: [wt1 - wt2, wt1, wt2] };
        },
      };
    },
    { levels: [-60, -53, 0, 53, 60] },
  ),
  oscillator(
    'dmi',
    'ADX / DMI',
    [len(14)],
    (p) => `DMI ${p.length}`,
    [
      { label: 'ADX', color: '#f50057' },
      { label: '+DI', color: '#2962ff' },
      { label: '−DI', color: '#ff6d00' },
    ],
    (p) => {
      const dmi = new K.Dmi(p.length);
      return {
        step(c, commit) {
          const r = dmi.step(c, commit);
          return { values: [r.adx, r.plus, r.minus] };
        },
      };
    },
    {},
  ),
  oscillator(
    'aroon',
    'Aroon',
    [len(14)],
    (p) => `Aroon ${p.length}`,
    [
      { label: 'Up', color: '#fb8c00' },
      { label: 'Down', color: '#2962ff' },
    ],
    (p) => {
      const sinceHigh = new K.BarsSinceExtreme(p.length + 1, 1);
      const sinceLow = new K.BarsSinceExtreme(p.length + 1, -1);
      return {
        step(c, commit) {
          const up = (100 * (p.length - sinceHigh.step(c.high, commit))) / p.length;
          const down = (100 * (p.length - sinceLow.step(c.low, commit))) / p.length;
          return { values: [up, down] };
        },
      };
    },
    { range: [0, 100] },
  ),
  oscillator(
    'vortex',
    'Vortex Indicator',
    [len(14)],
    (p) => `VI ${p.length}`,
    [
      { label: 'VI+', color: '#2962ff' },
      { label: 'VI−', color: '#e91e63' },
    ],
    (p) => {
      const prevHigh = new K.Prev();
      const prevLow = new K.Prev();
      const tr = new K.TrueRange('nan');
      const plus = new K.Sum(p.length);
      const minus = new K.Sum(p.length);
      const range = new K.Sum(p.length);
      return {
        step(c, commit) {
          const ph = prevHigh.step(c.high, commit);
          const pl = prevLow.step(c.low, commit);
          const r = range.step(tr.step(c, commit), commit);
          return {
            values: [plus.step(Math.abs(c.high - pl), commit) / r, minus.step(Math.abs(c.low - ph), commit) / r],
          };
        },
      };
    },
    {},
  ),
  oscillator(
    'coppock',
    'Coppock Curve',
    [num('wma', 'WMA length', 10), num('longRoc', 'Long ROC', 14), num('shortRoc', 'Short ROC', 11)],
    (p) => `Coppock ${p.wma} ${p.longRoc} ${p.shortRoc}`,
    [{ label: 'Coppock', color: '#2962ff' }],
    (p) => {
      const long = new K.Lag(p.longRoc);
      const short = new K.Lag(p.shortRoc);
      const wma = new K.Wma(p.wma);
      return {
        step(c, commit) {
          const l = long.step(c.close, commit);
          const s = short.step(c.close, commit);
          return { values: [wma.step((100 * (c.close - l)) / l + (100 * (c.close - s)) / s, commit)] };
        },
      };
    },
    { priceSource: 0 },
  ),
  oscillator(
    'kst',
    'Know Sure Thing',
    [
      ...[10, 15, 20, 30].map((n, k) => num(`roc${k + 1}`, `ROC length #${k + 1}`, n)),
      ...[10, 10, 10, 15].map((n, k) => num(`sma${k + 1}`, `SMA length #${k + 1}`, n)),
      num('signal', 'Signal line length', 9),
    ],
    (p) => `KST ${p.roc1} ${p.roc2} ${p.roc3} ${p.roc4} ${p.sma1} ${p.sma2} ${p.sma3} ${p.sma4} ${p.signal}`,
    [
      { label: 'KST', color: '#009688' },
      { label: 'Signal', color: '#f44336' },
    ],
    (p) => {
      const legs = [1, 2, 3, 4].map((k) => ({ lag: new K.Lag(p[`roc${k}`]), sma: new K.Sma(p[`sma${k}`]) }));
      const signal = new K.Sma(p.signal);
      return {
        step(c, commit) {
          let kst = 0;
          for (let k = 0; k < 4; k++) {
            const before = legs[k].lag.step(c.close, commit);
            kst += (k + 1) * legs[k].sma.step((100 * (c.close - before)) / before, commit);
          }
          return { values: [kst, signal.step(kst, commit)] };
        },
      };
    },
    { priceSource: 0, levels: [0] },
  ),
];

const VOLUME: IndicatorDef[] = [
  {
    id: 'obv',
    smoothing: true,
    name: 'On-Balance Volume',
    group: 'Volume',
    overlay: false,
    inputs: [],
    label: () => 'OBV',
    series: [{ label: 'OBV', color: '#2962ff' }],
    create: () => {
      const prev = new K.Prev();
      const cum = new K.Cum();
      return {
        step(c, commit) {
          const pc = prev.step(c.close, commit);
          return { values: [cum.step(Number.isNaN(pc) ? 0 : Math.sign(c.close - pc) * c.volume, commit)] };
        },
      };
    },
  },
  {
    id: 'cvd',
    smoothing: true,
    name: 'Cumulative Volume Delta',
    group: 'Volume',
    overlay: false,
    inputs: [
      { key: 'reset', label: 'Reset', value: 0, options: ['Each session', 'Never'] },
      { key: 'style', label: 'Style', value: 0, options: ['Candles', 'Line'] },
    ],
    label: () => 'CVD',
    about: 'Volume bought at the ask minus volume sold at the bid, added up bar by bar. It needs each bar’s buy and sell split, which crypto pairs have; other markets show nothing.',
    // As candles, each bar runs from the total before it to the total after it.
    series: (p) =>
      p.style
        ? [{ label: 'CVD', color: '#00bcd4' }]
        : [
            { label: 'CVD', color: '#00bcd4', style: 'candles', open: 1 },
            { label: 'CVD open', color: '#00bcd4', hidden: true },
          ],
    create: (p, ctx) => {
      let session = NaN;
      let total = 0;
      return {
        step(c, commit) {
          const s = p.reset ? 0 : ctx.sessionOf(c.time);
          const base = s === session ? total : 0;
          const next = c.buyVolume === undefined ? base : base + 2 * c.buyVolume - c.volume;
          if (commit) {
            [session, total] = [s, next];
          }
          const known = c.buyVolume !== undefined;
          return { values: p.style ? [known ? next : NaN] : [known ? next : NaN, known ? base : NaN] };
        },
      };
    },
  },
  {
    id: 'mfi',
    smoothing: true,
    name: 'Money Flow Index',
    group: 'Volume',
    overlay: false,
    inputs: [len(14)],
    label: (p) => `MFI ${p.length}`,
    series: [{ label: 'MFI', color: '#7e57c2' }],
    range: [0, 100],
    levels: [20, 80],
    midline: 50,
    zone: { band: PURPLE_BAND },
    create: (p) => {
      const prev = new K.Prev();
      const pos = new K.Sum(p.length);
      const neg = new K.Sum(p.length);
      return {
        step(c, commit) {
          const tp = hlc3(c);
          const d = tp - prev.step(tp, commit);
          const flow = tp * c.volume;
          const up = pos.step(Number.isNaN(d) ? NaN : d > 0 ? flow : 0, commit);
          const down = neg.step(Number.isNaN(d) ? NaN : d < 0 ? flow : 0, commit);
          return { values: [down === 0 ? 100 : 100 - 100 / (1 + up / down)] };
        },
      };
    },
  },
  {
    id: 'cmf',
    name: 'Chaikin Money Flow',
    group: 'Volume',
    overlay: false,
    inputs: [len(20)],
    label: (p) => `CMF ${p.length}`,
    series: [{ label: 'CMF', color: '#43a047' }],
    levels: [0],
    create: (p) => {
      const mfv = new K.Sum(p.length);
      const vol = new K.Sum(p.length);
      return {
        step(c, commit) {
          const mfm = c.high === c.low ? 0 : (c.close - c.low - (c.high - c.close)) / (c.high - c.low);
          return { values: [mfv.step(mfm * c.volume, commit) / vol.step(c.volume, commit)] };
        },
      };
    },
  },
  {
    id: 'ad',
    name: 'Accumulation / Distribution',
    group: 'Volume',
    overlay: false,
    inputs: [],
    label: () => 'A/D',
    series: [{ label: 'A/D', color: '#999915' }],
    create: () => {
      const cum = new K.Cum();
      return {
        step(c, commit) {
          const mfm = c.high === c.low ? 0 : (c.close - c.low - (c.high - c.close)) / (c.high - c.low);
          return { values: [cum.step(mfm * c.volume, commit)] };
        },
      };
    },
  },
  {
    id: 'pvo',
    name: 'Percentage Volume Oscillator (PVO)',
    group: 'Volume',
    overlay: false,
    inputs: MACD_INPUTS,
    label: (p) => `PVO ${p.fast} ${p.slow} ${p.signal}`,
    series: [
      { label: 'Histogram', color: '#888', style: 'histogram' },
      { label: 'PVO', color: '#2962ff' },
      { label: 'Signal line', color: '#ff6d00' },
    ],
    levels: [],
    midline: 0,
    create: (p) => macdStudy(p, (c) => c.volume, true),
  },
  {
    id: 'klinger',
    name: 'Klinger Oscillator',
    group: 'Volume',
    overlay: false,
    inputs: [],
    label: () => 'Klinger',
    series: [
      { label: 'Klinger', color: '#2962ff' },
      { label: 'Signal', color: '#43a047' },
    ],
    create: () => {
      const prev = new K.Prev();
      const fast = new K.Ema(34);
      const slow = new K.Ema(55);
      const signal = new K.Ema(13);
      return {
        step(c, commit) {
          const tp = hlc3(c);
          const sv = tp - prev.step(tp, commit) >= 0 ? c.volume : -c.volume;
          const kvo = fast.step(sv, commit) - slow.step(sv, commit);
          return { values: [kvo, signal.step(kvo, commit)] };
        },
      };
    },
  },
];

const PROFILES: IndicatorDef[] = [
  {
    id: 'vrvp',
    name: 'Volume Profile (visible range)',
    group: 'Volume',
    overlay: true,
    inputs: [num('rows', 'Rows', 24), num('valueArea', 'Value area %', 70), num('width', 'Width %', 30)],
    label: (p) => `VRVP ${p.rows} ${p.valueArea}`,
    series: [],
    autoscale: false,
    profile: true,
    create: () => ({ step: () => ({ values: [] }) }),
  },
  {
    id: 'svp',
    name: 'Session Volume Profile',
    group: 'Volume',
    overlay: true,
    about: "Volume at each price for every trading session, drawn from the session's start; intraday charts only.",
    inputs: [num('rows', 'Rows', 24), num('valueArea', 'Value area %', 70), num('width', 'Width %', 30)],
    label: (p) => `SVP ${p.rows} ${p.valueArea}`,
    series: [],
    autoscale: false,
    profile: true,
    sessions: true,
    create: () => ({ step: () => ({ values: [] }) }),
  },
];

const VOLATILITY: IndicatorDef[] = [
  {
    id: 'atr',
    name: 'Average True Range (ATR)',
    group: 'Volatility',
    overlay: false,
    inputs: [len(14)],
    label: (p) => `ATR ${p.length}`,
    series: [{ label: 'ATR', color: '#b71c1c' }],
    create: (p) => {
      const atr = new K.Atr(p.length);
      return { step: (c, commit) => ({ values: [atr.step(c, commit)] }) };
    },
  },
  {
    id: 'bbpct',
    priceSource: 0,
    name: 'Bollinger Bands %B',
    group: 'Volatility',
    overlay: false,
    inputs: [len(20), num('mult', 'StdDev', 2, 0.1)],
    label: (p) => `%B ${p.length} ${p.mult}`,
    series: [{ label: '%B', color: '#2962ff' }],
    levels: [0, 1],
    midline: 0.5,
    zone: { band: BLUE_BAND },
    create: (p) => {
      const mid = new K.Sma(p.length);
      const sd = new K.Stdev(p.length);
      return {
        step(c, commit) {
          const m = mid.step(c.close, commit);
          const d = p.mult * sd.step(c.close, commit);
          return { values: [d === 0 ? 0.5 : (c.close - (m - d)) / (2 * d)] };
        },
      };
    },
  },
  {
    id: 'bbw',
    priceSource: 0,
    name: 'Bollinger BandWidth',
    group: 'Volatility',
    overlay: false,
    inputs: [
      len(20),
      num('mult', 'StdDev', 2, 0.1),
      num('expansion', 'Highest expansion length', 125),
      num('contraction', 'Lowest contraction length', 125),
    ],
    label: (p) => `BBW ${p.length} ${p.mult}`,
    series: [
      { label: 'BBW', color: '#2962ff' },
      { label: 'Highest expansion', color: 'rgba(242, 54, 69, 0.5)' },
      { label: 'Lowest contraction', color: 'rgba(8, 153, 129, 0.5)' },
    ],
    create: (p) => {
      const mid = new K.Sma(p.length);
      const sd = new K.Stdev(p.length);
      const highest = new K.Highest(p.expansion);
      const lowest = new K.Lowest(p.contraction);
      return {
        step(c, commit) {
          const m = mid.step(c.close, commit);
          const bbw = (100 * 2 * p.mult * sd.step(c.close, commit)) / m;
          return { values: [bbw, highest.step(bbw, commit), lowest.step(bbw, commit)] };
        },
      };
    },
  },
  {
    id: 'hv',
    priceSource: 0,
    name: 'Historical Volatility (annualized %)',
    group: 'Volatility',
    overlay: false,
    inputs: [len(10)],
    label: (p) => `HV ${p.length}`,
    series: [{ label: 'HV', color: '#2962ff' }],
    create: (p, ctx) => {
      const prev = new K.Prev();
      const sd = new K.Stdev(p.length);
      // As TradingView's: each bar counts as a day on intraday and daily charts, and as a week on longer ones.
      const scale = 100 * Math.sqrt(365 / (ctx.intervalMs <= DAY_MS ? 1 : 7));
      return { step: (c, commit) => ({ values: [scale * sd.step(Math.log(c.close / prev.step(c.close, commit)), commit)] }) };
    },
  },
  {
    id: 'correlation',
    priceSource: 0,
    name: 'Correlation coefficient',
    group: 'Volatility',
    overlay: false,
    inputs: [{ key: 'symbol', label: 'Symbol', value: 0, text: 'SPY' }, len(20)],
    label: (p, texts) => `CC ${texts?.symbol?.trim() || 'SPY'} ${p.length}`,
    series: [{ label: 'Correlation', color: '#2962ff' }],
    otherSymbol: true,
    range: [-1, 1],
    levels: [],
    midline: 0,
    create: (p, ctx, texts) => correlationStudy(p.length, symbolSeries(texts?.symbol?.trim() || 'SPY', ''), ctx),
  },
];

// Each bar is paired with the other symbol's bar that started with it or last before it.
function correlationStudy(length: number, key: string, ctx: ComputeContext): Study {
  const k = new K.Correlation(length);
  let next = 0;
  return {
    intrabars: () => [key],
    step(c, commit) {
      const other = ctx.intrabars?.(key) ?? [];
      let i = next;
      while (i < other.length && other[i].time <= c.time) {
        i++;
      }
      if (commit) {
        next = i;
      }
      return { values: [i > 0 ? k.step(c.close, other[i - 1].close, commit) : NaN] };
    },
  };
}

const LEVELS: IndicatorDef[] = [
  {
    id: 'swings',
    name: 'Swing Pivots → Support/Resistance',
    group: 'Levels & signals',
    overlay: true,
    inputs: [num('left', 'Left bars', 10), num('right', 'Right bars', 10), num('keep', 'Levels kept', 3)],
    label: (p) => `Pivots HL ${p.left} ${p.right}`,
    series: [],
    autoscale: false,
    create: (p) => {
      const highs = new K.Pivot(p.left, p.right, 'high');
      const lows = new K.Pivot(p.left, p.right, 'low');
      const resistance: Ray[] = [];
      const support: Ray[] = [];
      let index = 0;
      return {
        step(c, commit) {
          if (!commit) {
            return { values: [] };
          }
          const h = highs.step(c.high, true);
          const l = lows.step(c.low, true);
          if (Number.isNaN(h) && Number.isNaN(l)) {
            index++;
            return { values: [] };
          }
          const markers: BarMarker[] = [];
          if (!Number.isNaN(h)) {
            markers.push({ back: p.right, price: h, position: 'above', color: DOWN });
            resistance.push({ index: index - p.right, price: h, color: 'rgba(239, 79, 95, 0.55)' });
          }
          if (!Number.isNaN(l)) {
            markers.push({ back: p.right, price: l, position: 'below', color: UP });
            support.push({ index: index - p.right, price: l, color: 'rgba(38, 182, 127, 0.55)' });
          }
          index++;
          return { values: [], markers };
        },
        rays: () => [...resistance.slice(-p.keep), ...support.slice(-p.keep)],
      };
    },
  },
  {
    id: 'fractals',
    name: 'Williams Fractals',
    group: 'Levels & signals',
    overlay: true,
    inputs: [num('periods', 'Periods', 2, 1, 2)],
    label: (p) => `Fractals ${p.periods}`,
    series: [],
    autoscale: false,
    create: (p) => {
      const highs = new K.Fractal(p.periods, 'high');
      const lows = new K.Fractal(p.periods, 'low');
      return {
        step(c, commit) {
          const h = highs.step(c.high, commit);
          const l = lows.step(c.low, commit);
          if (Number.isNaN(h) && Number.isNaN(l)) {
            return { values: [] };
          }
          const markers: BarMarker[] = [];
          if (!Number.isNaN(h)) {
            markers.push({ back: p.periods, price: h, position: 'above', color: '#009688', away: true });
          }
          if (!Number.isNaN(l)) {
            markers.push({ back: p.periods, price: l, position: 'below', color: '#f44336', away: true });
          }
          return { values: [], markers };
        },
      };
    },
  },
  {
    id: 'patterns',
    name: 'Candlestick Patterns',
    group: 'Levels & signals',
    about: 'Classic candlestick patterns, as TA-Lib defines them: bullish ones labelled below the bar, bearish ones above.',
    overlay: true,
    // Dojis are common and say little on their own, so they start hidden.
    inputs: PATTERN_GROUPS.map(([key, label]) => ({ key, label, value: key === 'doji' ? 0 : 1, min: 0, max: 1, step: 1, toggle: true })),
    label: () => 'Patterns',
    series: [],
    autoscale: false,
    create: (p) => {
      const patterns = new K.CandlePatterns(PATTERN_GROUPS.flatMap(([key]) => (p[key] ? [key] : [])));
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
  },
  {
    id: 'zigzag',
    name: 'Zig Zag',
    group: 'Levels & signals',
    about: 'Joins swing highs and lows that are at least the deviation apart, labelling each with its price, move and volume.',
    overlay: true,
    inputs: [
      num('deviation', 'Price deviation for reversals (%)', 5, 0.5, 0.00001),
      num('depth', 'Pivot legs', 10, 1, 2),
      toggle('extend', 'Calculate projected pivots', true),
      toggle('labels', 'Reversal price, change and volume', true),
    ],
    label: (p) => `Zig Zag ${p.deviation} ${p.depth}`,
    series: [],
    autoscale: false,
    create: (p) => {
      const zz = new K.ZigZag(p.depth, p.deviation);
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
  },
  {
    id: 'autofib',
    name: 'Auto Fib Retracement',
    group: 'Levels & signals',
    about: 'Fibonacci retracement of the latest Zig Zag swing, redrawn as new swings form.',
    overlay: true,
    inputs: [
      num('deviation', 'Deviation', 3, 0.1, 0),
      num('depth', 'Depth', 10, 1, 2),
      toggle('reverse', 'Reverse', false),
      toggle('extendLeft', 'Extend left', false),
      toggle('extendRight', 'Extend right', true),
      ...FIB_LEVELS.map(([level, , on]) => toggle(fibKey(level), `Level ${level}`, on)),
    ],
    label: (p) => `Auto Fib ${p.deviation} ${p.depth}`,
    series: [],
    autoscale: false,
    create: (p) => {
      const zz = new K.ZigZag(p.depth, 0);
      const atr = new K.Atr(10);
      return {
        step(c, commit) {
          // TradingView's threshold: the deviation times the ATR as a percentage of the close, none until the ATR exists.
          zz.step(c, commit, (atr.step(c, commit) / c.close) * 100 * p.deviation);
          return { values: [] };
        },
        drawings: () => {
          const points = zz.points();
          if (points.length < 2) {
            return { lines: [], labels: [], boxes: [], tables: [] };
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
  },
  {
    id: 'floor',
    name: 'Pivot Points Standard',
    group: 'Levels & signals',
    overlay: true,
    inputs: [
      { key: 'type', label: 'Type', value: 0, options: PIVOT_TYPES },
      { key: 'timeframe', label: 'Pivots timeframe', value: 0, options: PIVOT_TIMEFRAMES },
    ],
    label: (p) => `Pivots ${PIVOT_TYPES[p.type] ?? ''}`,
    series: (p) =>
      PIVOT_LEVELS.map((label, k) => ({ label, color: '#fb8c00', stepped: true, hidden: k >= (PIVOT_DEPTH[p.type] ?? 11) })),
    autoscale: false,
    create: (p, ctx) => {
      const pivots = new K.PeriodPivots(pivotPeriod(ctx, p.timeframe), p.type);
      // Where each of the latest periods starts and its levels, labelled there as TradingView does.
      const periods: { index: number; levels: number[] }[] = [];
      let index = 0;
      return {
        step(c, commit) {
          const ready = pivots.step(c, commit);
          if (commit) {
            if (ready && pivots.opened) {
              periods.push({ index, levels: [...pivots.levels] });
              if (periods.length > PIVOT_PERIODS_LABELLED) {
                periods.shift();
              }
            }
            index++;
          }
          return ready ? { values: [...pivots.levels] } : EMPTY_LEVELS;
        },
        drawings: () => ({
          lines: [],
          labels: periods.flatMap(({ index: x, levels }) =>
            levels.flatMap((y, k) =>
              Number.isNaN(y)
                ? []
                : [{ shape: pivotLabel(x, y, `${PIVOT_LEVELS[k]} (${priceText(y)})`) }],
            ),
          ),
          boxes: [],
          tables: [],
        }),
      };
    },
  },
];

// Plots data fetched from elsewhere rather than computed from the bars, so it can't back an alert or a screen.
export const fromOutside = (def: IndicatorDef) => !!def.derivative || !!def.fundamental || !!def.otherSymbol;

// Each bar shows the latest point published by its close; the forming bar previews the newest one without moving on.
function derivativeStudy(kind: DerivativeKind, ctx: ComputeContext, bar: (v: number) => StudyBar): Study {
  const points = ctx.derivatives?.(kind) ?? [];
  let next = 0;
  let last = NaN;
  return {
    step(c, commit) {
      const close = c.time + ctx.intervalMs;
      let i = next;
      let v = last;
      while (i < points.length && points[i].time <= close) {
        v = points[i++].value;
      }
      if (commit) {
        next = i;
        last = v;
      }
      return bar(v);
    },
  };
}

const derivative = (
  kind: DerivativeKind,
  name: string,
  short: string,
  series: SeriesStyle[],
  bar: (v: number) => StudyBar,
  extra: Partial<IndicatorDef> = {},
): IndicatorDef => ({
  id: kind,
  name,
  group: 'Derivatives',
  overlay: false,
  inputs: [],
  label: () => short,
  series,
  derivative: kind,
  create: (_p, ctx) => derivativeStudy(kind, ctx, bar),
  ...extra,
});

const DERIVATIVES: IndicatorDef[] = [
  derivative(
    'funding',
    'Funding rate (perpetual)',
    'Funding %',
    [{ label: 'Funding', color: UP, style: 'histogram' }],
    (v) => ({ values: [v], colors: [v < 0 ? DOWN : UP] }),
    { levels: [0] },
  ),
  derivative('openInterest', 'Open interest (perpetual)', 'Open interest', [{ label: 'OI', color: '#f0b429' }], (v) => ({
    values: [v],
  })),
  derivative(
    'longShort',
    'Long/short account ratio',
    'Long/short',
    [{ label: 'Ratio', color: '#5b8def' }],
    (v) => ({ values: [v] }),
    { levels: [1] },
  ),
];

// Each bar is measured by the filings published by its close.
function fundamentalStudy(ctx: ComputeContext, value: (f: FundamentalPoint, close: number) => number | null): Study {
  const points = ctx.fundamentals?.() ?? [];
  let next = 0;
  return {
    step(c, commit) {
      const close = c.time + ctx.intervalMs;
      let i = next;
      while (i < points.length && points[i].time <= close) {
        i++;
      }
      if (commit) {
        next = i;
      }
      const v = i > 0 ? value(points[i - 1], c.close) : null;
      return { values: [v === null || !Number.isFinite(v) ? NaN : v] };
    },
  };
}

const ratio = (a: number | null, b: number | null) => (a !== null && b !== null && b > 0 ? a / b : null);

const fundamental = (
  id: string,
  name: string,
  short: string,
  color: string,
  value: (f: FundamentalPoint, close: number) => number | null,
): IndicatorDef => ({
  id,
  name,
  group: 'Fundamentals',
  overlay: false,
  inputs: [],
  label: () => short,
  series: [{ label: short, color }],
  fundamental: true,
  create: (_p, ctx) => fundamentalStudy(ctx, value),
});

const cap = (f: FundamentalPoint, close: number) => (f.shares !== null ? close * f.shares : null);

const FUNDAMENTALS: IndicatorDef[] = [
  fundamental('pe', 'Price to earnings (P/E, TTM)', 'P/E', '#2962ff', (f, close) => ratio(close, f.eps)),
  fundamental('ps', 'Price to sales (P/S, TTM)', 'P/S', '#7e57c2', (f, close) => ratio(cap(f, close), f.revenue)),
  fundamental('pb', 'Price to book (P/B)', 'P/B', '#00897b', (f, close) => ratio(cap(f, close), f.equity)),
  fundamental('marketcap', 'Market cap (billions)', 'Market cap B', '#f57c00', (f, close) => {
    const v = cap(f, close);
    return v === null ? null : v / 1e9;
  }),
  fundamental('eps', 'Earnings per share (EPS, TTM)', 'EPS', '#43a047', (f) => f.eps),
  fundamental('revenue', 'Revenue (TTM, billions)', 'Revenue B', '#1e88e5', (f) => (f.revenue === null ? null : f.revenue / 1e9)),
  fundamental('netmargin', 'Net margin (TTM, %)', 'Net margin %', '#e91e63', (f) => {
    const v = ratio(f.netIncome, f.revenue);
    return v === null ? null : v * 100;
  }),
];

export const SOURCES: [label: string, pick: (c: Candle) => number][] = [
  ['Close', (c) => c.close],
  ['Open', (c) => c.open],
  ['High', (c) => c.high],
  ['Low', (c) => c.low],
  ['HL2', hl2],
  ['HLC3', hlc3],
  ['OHLC4', (c) => (c.open + c.high + c.low + c.close) / 4],
  ['HLCC4', (c) => (c.high + c.low + 2 * c.close) / 4],
];
const MA_TYPES = ['None', 'SMA', 'SMA + Bollinger Bands', 'EMA', 'SMMA (RMA)', 'WMA', 'VWMA'];
// TradingView's colours for an oscillator's moving average and the Bollinger Bands around it.
const SMOOTHING = '#fdd835';
const SMOOTHING_BANDS = '#4caf50';

function averageOf(type: number, length: number): (x: number, volume: number, commit: boolean) => number {
  if (type === 6) {
    const pv = new K.Sum(length);
    const v = new K.Sum(length);
    return (x, volume, commit) => pv.step(x * volume, commit) / v.step(volume, commit);
  }
  const k = type === 3 ? new K.Ema(length) : type === 4 ? new K.Rma(length) : type === 5 ? new K.Wma(length) : new K.Sma(length);
  return (x, _volume, commit) => k.step(x, commit);
}

// The settings TradingView's built-ins share: source, smoothing (with optional Bollinger Bands) and offset.
function withCommonInputs(def: IndicatorDef): IndicatorDef {
  const plots = seriesOf(def, defaultParams(def)).length > 0 && !def.profile;
  if (def.priceSource === undefined && !def.smoothing && !plots) {
    return def;
  }
  const inputs: Input[] = [...def.inputs];
  if (def.priceSource !== undefined) {
    inputs.push({ key: 'source', label: 'Source', value: def.priceSource, options: SOURCES.map(([l]) => l) });
  }
  if (def.smoothing) {
    inputs.push(
      { key: 'maType', label: 'Smoothing', value: def.smoothingDefault ?? 0, options: MA_TYPES },
      { ...len(14, 'Smoothing length'), key: 'maLength' },
      num('maMult', 'Smoothing BB StdDev', 2, 0.1),
    );
  }
  if (plots) {
    inputs.push({ key: 'shift', label: 'Offset', value: 0, min: -500, max: 500, step: 1 });
  }
  return {
    ...def,
    inputs,
    label: (p, texts) => def.label(p, texts) + (def.priceSource !== undefined && p.source !== def.priceSource ? ` ${SOURCES[p.source]?.[0] ?? ''}` : ''),
    series: (p) => {
      let out = seriesOf(def, p);
      if (def.smoothing && p.maType) {
        out = [...out, { label: 'Smoothing', color: SMOOTHING }];
        if (p.maType === 2) {
          out.push({ label: 'Upper band', color: SMOOTHING_BANDS }, { label: 'Lower band', color: SMOOTHING_BANDS });
        }
      }
      return p.shift ? out.map((s) => ({ ...s, offset: (s.offset ?? 0) + p.shift })) : out;
    },
    create: (p, ctx, texts) => {
      const inner = def.create(p, ctx, texts);
      const pick = def.priceSource !== undefined && p.source !== 0 ? SOURCES[p.source]?.[1] : undefined;
      const average = def.smoothing && p.maType ? averageOf(p.maType, p.maLength) : null;
      const deviation = def.smoothing && p.maType === 2 ? new K.Stdev(p.maLength) : null;
      if (!pick && !average) {
        return inner;
      }
      const scratch: Candle = { time: 0, open: 0, high: 0, low: 0, close: 0, volume: 0 };
      const step = (c: Candle, commit: boolean): StudyBar => {
        if (pick) {
          Object.assign(scratch, c);
          scratch.close = pick(c);
        }
        const bar = inner.step(pick ? scratch : c, commit);
        if (!average) {
          return bar;
        }
        const v = bar.values[0];
        const m = average(v, c.volume, commit);
        const d = deviation ? p.maMult * deviation.step(v, commit) : NaN;
        const extra = deviation ? [m, m + d, m - d] : [m];
        return { ...bar, values: [...bar.values, ...extra] };
      };
      return { step, rays: inner.rays?.bind(inner), drawings: inner.drawings?.bind(inner), strategy: inner.strategy?.bind(inner) };
    },
  };
}

export const INDICATORS: IndicatorDef[] = [
  ...MOVING_AVERAGES,
  ...TREND_AND_BANDS,
  ...MOMENTUM,
  ...VOLUME,
  ...PROFILES,
  ...VOLATILITY,
  ...LEVELS,
  ...DERIVATIVES,
  ...FUNDAMENTALS,
].map(withCommonInputs);

// Compiled Pine scripts, the user's and the bundled ones, registered at run time.
const registered = new Map<string, IndicatorDef>();
export const registerIndicator = (def: IndicatorDef) => void registered.set(def.id, def);
export const unregisterIndicator = (id: string) => void registered.delete(id);
export const registeredIndicators = () => [...registered.values()];

export const indicatorById = (id: string) => registered.get(id) ?? INDICATORS.find((d) => d.id === id);

export const POPULAR = ['ema', 'sma', 'vwap', 'bb', 'supertrend', 'rsi', 'macd', 'atr'];

export interface SeriesOverride {
  color?: string;
  width?: number;
  hidden?: boolean;
}

// `gradient` fills the line's swings past the band green and red, strongest at the extremes.
export interface Zone {
  band: string;
  gradient?: boolean;
}

export interface LevelOverride {
  value?: number;
  color?: string;
  hidden?: boolean;
}

export interface FillOverrides {
  band?: { color?: string; hidden?: boolean };
  gradientHidden?: boolean;
}

export interface Guide {
  value: number;
  color: string | null;
  hidden: boolean;
  mid: boolean;
}

// A null colour means the theme's.
export function guidesOf(def: IndicatorDef, inst?: IndicatorInstance): Guide[] {
  const base = [...(def.levels ?? []).map((value) => ({ value, mid: false })), ...(def.midline === undefined ? [] : [{ value: def.midline, mid: true }])];
  return base.map((g, k) => {
    const o = inst?.levels?.[k];
    return { value: o?.value ?? g.value, color: o?.color ?? def.levelColors?.[k] ?? null, hidden: !!o?.hidden, mid: g.mid };
  });
}

export interface IndicatorInstance {
  uid: string;
  id: string;
  params: Params;
  hidden?: boolean;
  styles?: SeriesOverride[];
  // Overrides of the indicator's level lines, in the order guidesOf lists them.
  levels?: LevelOverride[];
  fills?: FillOverrides;
  // Set on a repeat copy of an indicator: its colours are turned this far around the colour wheel.
  hue?: number;
  // Computed on this longer timeframe instead of the chart's.
  timeframe?: Interval;
  texts?: Texts;
  // Its pane's height as a share of the chart's, once dragged to a size.
  size?: number;
}

export function withInstance(list: IndicatorInstance[], inst: IndicatorInstance): IndicatorInstance[] {
  const { hue: _, ...fresh } = inst;
  const hue = repeatHue(list.filter((i) => i.id === inst.id).map((i) => i.hue));
  return [...list, hue === undefined ? fresh : { ...fresh, hue }];
}
