import type { Candle } from '../data/types';
import { newYorkDay, utcDay } from '../data/sessions';
import { registerIndicator, type ComputeContext, type Study } from '../indicators/registry';
import { evaluateRule, lastOutputs, type RuleResult, type ScreenRule } from '../indicators/rules';
import { compile, type PineStudy } from './index';

export interface RuleRequest {
  key: number;
  rules: ScreenRule[];
  sources: Record<string, string>;
  // Six numbers a bar, as scripts' bars travel.
  bars: Float64Array;
  intervalMs: number;
  newYork: boolean;
}

export interface RuleAnswer {
  key: number;
  results: (RuleResult | null)[];
  error: string | null;
}

const compiled = new Map<string, string>();

function prepare(id: string, source: string) {
  if (compiled.get(id) === source) {
    return;
  }
  const result = compile(source);
  if (!result.ok) {
    throw new Error(result.errors[0].message);
  }
  registerIndicator(result.script.def(id));
  compiled.set(id, source);
}

export function answerRules({ key, rules, sources, bars, intervalMs, newYork }: RuleRequest): RuleAnswer {
  const candles: Candle[] = [];
  for (let i = 0; i < bars.length; i += 6) {
    candles.push({ time: bars[i], open: bars[i + 1], high: bars[i + 2], low: bars[i + 3], close: bars[i + 4], volume: bars[i + 5] });
  }
  const zone = newYork ? 'new-york' : 'utc';
  const ctx: ComputeContext = { intervalMs, sessionOf: newYork ? newYorkDay : utcDay, zone, regularHours: true };
  try {
    for (const [id, source] of Object.entries(sources)) {
      prepare(id, source);
    }
    const studies: Study[] = [];
    const outputs = lastOutputs(rules, candles, ctx, (study) => studies.push(study));
    const error = studies.map((s) => (s as PineStudy).error?.message).find(Boolean) ?? null;
    return { key, results: error ? rules.map(() => null) : rules.map((r) => evaluateRule(r, candles, outputs)), error };
  } catch (e) {
    return { key, results: rules.map(() => null), error: e instanceof Error ? e.message : String(e) };
  }
}
