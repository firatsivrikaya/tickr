import type { Candle } from '../data/types';
import { ema, macd, rsi, sma } from '../indicators/math';

export type RuleKind = 'rsi' | 'ema' | 'sma' | 'macd';

// RSI: its 14-bar value against `value`. EMA and SMA: the price against the average of `value` bars. MACD: its line
// against its signal line (12, 26, 9).
export interface ScreenRule {
  kind: RuleKind;
  op: 'above' | 'below';
  value: number;
}

export interface RuleResult {
  pass: boolean;
  // What the rule compares, for showing it: the RSI, the average, or the MACD line minus its signal.
  value: number;
}

export const RULE_PRESETS: ScreenRule[] = [
  { kind: 'rsi', op: 'below', value: 30 },
  { kind: 'rsi', op: 'above', value: 70 },
  { kind: 'ema', op: 'above', value: 200 },
  { kind: 'ema', op: 'below', value: 200 },
  { kind: 'sma', op: 'above', value: 50 },
  { kind: 'sma', op: 'below', value: 50 },
  { kind: 'macd', op: 'above', value: 0 },
  { kind: 'macd', op: 'below', value: 0 },
];

export function describeRule(r: ScreenRule) {
  if (r.kind === 'rsi') return `RSI ${r.op} ${r.value}`;
  if (r.kind === 'macd') return `MACD ${r.op} signal`;
  return `Price ${r.op} ${r.kind.toUpperCase()} ${r.value}`;
}

export const sameRule = (a: ScreenRule, b: ScreenRule) => a.kind === b.kind && a.op === b.op && a.value === b.value;

export function isRule(value: unknown): value is ScreenRule {
  const r = value as Partial<ScreenRule> | null;
  return (
    !!r &&
    (r.kind === 'rsi' || r.kind === 'ema' || r.kind === 'sma' || r.kind === 'macd') &&
    (r.op === 'above' || r.op === 'below') &&
    typeof r.value === 'number' &&
    Number.isFinite(r.value) &&
    (r.kind === 'rsi' ? r.value >= 0 && r.value <= 100 : r.kind === 'macd' || (r.value >= 1 && r.value <= 1000))
  );
}

// Enough bars for the rule's value to settle: exponential averages take a few times their length to forget the
// seed, so EMA 200 asks for 1000 bars.
export function barsFor(rules: ScreenRule[]) {
  let need = 120;
  for (const r of rules) {
    if (r.kind === 'ema') need = Math.max(need, r.value * 5);
    else if (r.kind === 'sma') need = Math.max(need, r.value + 20);
    else if (r.kind === 'macd') need = Math.max(need, 200);
  }
  return Math.min(1000, Math.ceil(need));
}

// The rule on the latest bar, the one still forming included, like the screener's prices; null when there are too
// few bars for a value.
export function evaluateRule(r: ScreenRule, candles: Candle[]): RuleResult | null {
  const closes = candles.map((c) => c.close);
  const last = closes.length - 1;
  if (last < 0) return null;
  let value: number;
  let subject: number;
  let against: number;
  if (r.kind === 'rsi') {
    value = rsi(closes, 14)[last];
    [subject, against] = [value, r.value];
  } else if (r.kind === 'macd') {
    const m = macd(closes, 12, 26, 9);
    value = m.line[last] - m.signal[last];
    [subject, against] = [value, 0];
  } else {
    value = (r.kind === 'ema' ? ema : sma)(closes, r.value)[last];
    [subject, against] = [closes[last], value];
  }
  if (!Number.isFinite(subject) || !Number.isFinite(against)) return null;
  return { pass: r.op === 'above' ? subject > against : subject < against, value };
}
