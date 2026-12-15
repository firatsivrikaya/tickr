import type { Candle } from '../data/types.ts';
import {
  defaultParams,
  fromOutside,
  INDICATORS,
  indicatorById,
  registeredIndicators,
  seriesOf,
  type ComputeContext,
  type IndicatorDef,
  type Params,
  type Study,
} from './registry.ts';

export type RuleOp = 'above' | 'below' | 'crosses-above' | 'crosses-below';
export type Operand = { kind: 'price' } | { kind: 'plot'; plot: number } | { kind: 'value'; value: number };

// Both plot operands refer to outputs of the one indicator `id`.
export interface ScreenRule {
  id: string;
  params: Params;
  left: Operand;
  op: RuleOp;
  right: Operand;
}

export interface RuleResult {
  pass: boolean;
  value: number;
}

export const OPS: [RuleOp, string][] = [
  ['above', 'above'],
  ['below', 'below'],
  ['crosses-above', 'crosses above'],
  ['crosses-below', 'crosses below'],
];

const DAY = 86_400_000;
const price: Operand = { kind: 'price' };
const plot = (n: number): Operand => ({ kind: 'plot', plot: n });
const value = (v: number): Operand => ({ kind: 'value', value: v });

export function ruleFor(id: string, params: Partial<Params>, left: Operand, op: RuleOp, right: Operand): ScreenRule {
  const def = indicatorById(id)!;
  return { id, params: { ...defaultParams(def), ...params } as Params, left, op, right };
}

export const ruleIndicators = (): IndicatorDef[] => INDICATORS.filter((d) => !d.profile && !fromOutside(d) && !d.author && plotsOf(d, defaultParams(d)).length > 0);

// Scripts the screener can run on a symbol's own bars: not strategies, as on TradingView, nor those that ask for
// another symbol's or a lower timeframe's.
export const ruleScripts = (): IndicatorDef[] =>
  registeredIndicators().filter((d) => d.source && !d.strategy && !d.intrabars && plotsOf(d, defaultParams(d)).length + signalsOf(d).length > 0);

export const isScriptRule = (r: ScreenRule) => r.id.startsWith('script:');

// What a script's alertcondition() calls watch: each is a hidden output that is 1 on the bars it fires on.
export const signalsOf = (def: IndicatorDef) => (def.alerts ?? []).map((a) => ({ index: a.seriesIndex, label: a.title }));

export const signalRule = (id: string, params: Params, signal: number): ScreenRule => ({
  id,
  params,
  left: plot(signal),
  op: 'above',
  right: value(0),
});

export function signalOf(r: ScreenRule) {
  const { left } = r;
  const def = left.kind === 'plot' && isScriptRule(r) ? indicatorById(r.id) : undefined;
  return def && signalsOf(def).find((s) => s.index === (left as { plot: number }).plot);
}

export const plotsOf = (def: IndicatorDef, params: Params) =>
  seriesOf(def, params).flatMap((s, i) => (s.hidden ? [] : [{ index: i, label: s.label }]));

export const RULE_PRESETS: ScreenRule[] = [
  ruleFor('rsi', {}, plot(0), 'below', value(30)),
  ruleFor('rsi', {}, plot(0), 'above', value(70)),
  ruleFor('ema', { length: 200 }, price, 'above', plot(0)),
  ruleFor('ema', { length: 200 }, price, 'below', plot(0)),
  ruleFor('sma', { length: 50 }, price, 'above', plot(0)),
  ruleFor('sma', { length: 50 }, price, 'crosses-above', plot(0)),
  ruleFor('macd', {}, plot(1), 'above', plot(2)),
  ruleFor('macd', {}, plot(1), 'crosses-above', plot(2)),
  ruleFor('dmi', {}, plot(0), 'above', value(25)),
  ruleFor('stoch', {}, plot(0), 'below', value(20)),
  ruleFor('bb', {}, price, 'above', plot(0)),
  ruleFor('bb', {}, price, 'below', plot(2)),
  ruleFor('supertrend', {}, price, 'above', plot(0)),
  ruleFor('mfi', {}, plot(0), 'below', value(20)),
];

function operandName(r: ScreenRule, o: Operand) {
  if (o.kind === 'price') {
    return 'Price';
  }
  if (o.kind === 'value') {
    return String(o.value);
  }
  const def = indicatorById(r.id);
  if (!def) {
    return '?';
  }
  const plots = plotsOf(def, r.params);
  const label = def.label(r.params);
  const series = plots.find((p) => p.index === o.plot)?.label ?? '?';
  return plots.length === 1 || label.startsWith(`${series} `) ? label : `${label} ${series}`;
}

export function describeRule(r: ScreenRule) {
  const signal = signalOf(r);
  return signal
    ? `${indicatorById(r.id)!.name}: ${signal.label}`
    : `${operandName(r, r.left)} ${OPS.find(([op]) => op === r.op)![1]} ${operandName(r, r.right)}`;
}

const shownPlot = (r: ScreenRule) => (r.left.kind === 'plot' ? r.left : r.right.kind === 'plot' ? r.right : null);

export function shownLabel(r: ScreenRule) {
  const signal = signalOf(r);
  if (signal) {
    return signal.label;
  }
  const shown = shownPlot(r);
  const def = indicatorById(r.id);
  if (!shown || !def) {
    return '';
  }
  return plotsOf(def, r.params).find((p) => p.index === shown.plot)?.label ?? '';
}

export const sameRule = (a: ScreenRule, b: ScreenRule) => JSON.stringify(a) === JSON.stringify(b);

function isOperand(o: unknown, plots: number): o is Operand {
  const x = o as { kind?: string; plot?: unknown; value?: unknown } | null;
  if (!x) {
    return false;
  }
  if (x.kind === 'price') {
    return true;
  }
  if (x.kind === 'value') {
    return typeof x.value === 'number' && Number.isFinite(x.value);
  }
  return x.kind === 'plot' && Number.isInteger(x.plot) && (x.plot as number) >= 0 && (x.plot as number) < plots;
}

// Rules saved before any indicator could be used: { kind: 'rsi' | 'ema' | 'sma' | 'macd', op, value }.
function fromLegacy(r: { kind?: unknown; op?: unknown; value?: unknown }): ScreenRule | null {
  const op = r.op === 'above' || r.op === 'below' ? r.op : null;
  if (!op || typeof r.value !== 'number' || !Number.isFinite(r.value)) {
    return null;
  }
  if (r.kind === 'rsi') {
    return ruleFor('rsi', {}, plot(0), op, value(r.value));
  }
  if (r.kind === 'ema' || r.kind === 'sma') {
    return ruleFor(r.kind, { length: r.value }, price, op, plot(0));
  }
  if (r.kind === 'macd') {
    return ruleFor('macd', {}, plot(1), op, plot(2));
  }
  return null;
}

export function readRule(saved: unknown, defs = ruleIndicators()): ScreenRule | null {
  const r = saved as Partial<ScreenRule> & { kind?: unknown; value?: unknown };
  if (!r || typeof r !== 'object') {
    return null;
  }
  if (r.kind !== undefined) {
    return fromLegacy(r);
  }
  const def = typeof r.id === 'string' ? defs.find((d) => d.id === r.id) : undefined;
  if (!def || !r.params || typeof r.params !== 'object' || !OPS.some(([op]) => op === r.op)) {
    return null;
  }
  const params = { ...defaultParams(def) } as Params;
  for (const i of def.inputs) {
    const v = (r.params as Record<string, unknown>)[i.key];
    if (typeof v === 'number' && Number.isFinite(v)) {
      params[i.key] = Math.min(i.max ?? Infinity, Math.max(i.min ?? -Infinity, v));
    }
  }
  const plots = seriesOf(def, params).length;
  if (!isOperand(r.left, plots) || !isOperand(r.right, plots) || r.left.kind === 'value') {
    return null;
  }
  return { id: def.id, params, left: r.left, op: r.op!, right: r.right };
}

// Enough bars for the slowest input to settle: exponential averages take a few times their length to forget their
// seed, so EMA 200 asks for 1000 bars.
const SCRIPT_BARS = 500;

export function barsFor(rules: ScreenRule[]) {
  let need = rules.some(isScriptRule) ? SCRIPT_BARS : 120;
  for (const r of rules) {
    const def = indicatorById(r.id);
    for (const i of def?.inputs ?? []) {
      if (i.toggle || i.options || i.color || (i.step ?? 1) < 1) {
        continue;
      }
      need = Math.max(need, (r.params[i.key] ?? i.value) * 5);
    }
  }
  return Math.min(1000, Math.ceil(need));
}

export const ruleContext = (intervalMs: number): ComputeContext => ({ intervalMs, sessionOf: (t) => Math.floor(t / DAY) });

export function lastOutputs(rules: ScreenRule[], candles: Candle[], ctx: ComputeContext, onStudy?: (study: Study) => void) {
  const out = new Map<string, { prev: number[]; cur: number[] } | null>();
  const last = candles.length - 1;
  for (const r of rules) {
    const key = `${r.id}|${JSON.stringify(r.params)}`;
    if (out.has(key)) {
      continue;
    }
    const def = indicatorById(r.id);
    if (!def || last < 1) {
      out.set(key, null);
      continue;
    }
    const study = def.create(r.params, ctx);
    onStudy?.(study);
    let prev: number[] = [];
    let cur: number[] = [];
    for (let i = 0; i <= last; i++) {
      const bar = study.step(candles[i], i < last);
      if (i >= last - 1) {
        [prev, cur] = [cur, [...bar.values]];
      }
    }
    out.set(key, { prev, cur });
  }
  return out;
}

export function evaluateRule(r: ScreenRule, candles: Candle[], outputs = lastOutputs([r], candles, ruleContext(DAY))): RuleResult | null {
  const values = outputs.get(`${r.id}|${JSON.stringify(r.params)}`);
  if (!values) {
    return null;
  }
  const last = candles.length - 1;
  const at = (o: Operand, bar: 'prev' | 'cur') =>
    o.kind === 'price' ? candles[bar === 'cur' ? last : last - 1].close : o.kind === 'value' ? o.value : values[bar][o.plot];
  const [a, b] = [at(r.left, 'cur'), at(r.right, 'cur')];
  if (!Number.isFinite(a) || !Number.isFinite(b)) {
    return null;
  }
  const shown = shownPlot(r);
  const result = (pass: boolean): RuleResult => ({ pass, value: shown ? values.cur[shown.plot] : a });
  if (r.op === 'above') {
    return result(a > b);
  }
  if (r.op === 'below') {
    return result(a < b);
  }
  const [pa, pb] = [at(r.left, 'prev'), at(r.right, 'prev')];
  if (!Number.isFinite(pa) || !Number.isFinite(pb)) {
    return null;
  }
  return result(r.op === 'crosses-above' ? pa <= pb && a > b : pa >= pb && a < b);
}
