import { expect } from 'vitest';
import type { Candle } from '../data/types';
import { utcDay } from '../data/sessions';
import { defaultParams, type ComputeContext, type IndicatorDef, type Params } from '../indicators/registry.ts';
import { StudyRunner } from '../indicators/runner.ts';
import { BUNDLED_SCRIPTS } from './bundled.ts';
import { compile, type CompiledScript, type PineError } from './index.ts';

export const ctx: ComputeContext = { intervalMs: 3_600_000, sessionOf: utcDay };

export function script(source: string): CompiledScript {
  const r = compile(source);
  if (!r.ok) {
    throw new Error(r.errors.map((e) => `${e.line}:${e.column} ${e.message}`).join('\n'));
  }
  return r.script;
}

export function errorsOf(source: string): PineError[] {
  const r = compile(source);
  return r.ok ? [] : r.errors;
}

export function run(def: IndicatorDef, candles: Candle[], params: Params = defaultParams(def), context = ctx) {
  const runner = new StudyRunner(def, params, context);
  runner.reset(candles);
  return runner;
}

export function series(source: string, candles: Candle[], params?: Params) {
  return run(script(source).def('test'), candles, params).series.map((s) => s.values);
}

export function randomCandles(n: number, seed = 1): Candle[] {
  let s = seed;
  const rand = () => (s = (s * 16807) % 2147483647) / 2147483647;
  let price = 100;
  return Array.from({ length: n }, (_, i) => {
    const open = price;
    price = Math.max(1, price + (rand() - 0.5) * 4);
    const high = Math.max(open, price) + rand() * 2;
    const low = Math.min(open, price) - rand() * 2;
    return { time: i * 3_600_000, open, high, low, close: price, volume: 100 + rand() * 900 };
  });
}

export const closes = (xs: number[]): Candle[] =>
  xs.map((close, i) => ({ time: i * 3_600_000, open: close, high: close + 1, low: close - 1, close, volume: 10 }));

function ticksFor(c: Candle): Candle[] {
  const mid = (c.high + c.low) / 2;
  return [
    { ...c, high: c.open, low: c.open, close: c.open, volume: c.volume * 0.1 },
    { ...c, high: Math.max(c.open, mid), low: Math.min(c.open, mid), close: mid, volume: c.volume * 0.5 },
    c,
  ];
}

// Streams the tail of `candles` bar by bar with preview ticks, and checks it ends up identical to one full pass.
export function expectStreamingMatches(def: IndicatorDef, candles: Candle[], start = Math.floor(candles.length * 0.6)) {
  const params = defaultParams(def);
  const full = run(def, candles, params);
  const live = new StudyRunner(def, params, ctx);
  live.reset(candles.slice(0, start));
  for (let i = start; i < candles.length; i++) {
    live.commit(candles[i - 1]);
    for (const t of ticksFor(candles[i])) {
      live.tip(t);
    }
  }
  full.series.forEach((s, k) => {
    expect(live.series[k].values, s.label).toEqual(s.values);
    expect(live.series[k].colors, s.label).toEqual(s.colors);
  });
  expect(live.markers).toEqual(full.markers);
  expect(live.tipMarkers).toEqual(full.tipMarkers);
}

// The community scripts tickr ships, compiled under the ids the app gives them.
export const bundledDefs = (): IndicatorDef[] => BUNDLED_SCRIPTS.map((b) => script(b.source).def(`script:${b.id}`));
