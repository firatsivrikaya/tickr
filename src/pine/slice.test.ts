import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Candle } from '../data/types';
import { utcDay } from '../data/sessions';
import { defaultParams } from '../indicators/registry.ts';
import { BUNDLED_SCRIPTS } from './bundled.ts';
import { parse } from './parser.ts';
import { securedStatements } from './slice.ts';
import { parseTimeframe } from './timeframes.ts';
import { randomCandles, run, script } from './testkit.ts';

const whole = vi.hoisted(() => ({ script: false }));
vi.mock('./slice.ts', async (original) => {
  const real = await original<typeof import('./slice.ts')>();
  return { securedStatements: (s: Parameters<typeof real.securedStatements>[0]) => (whole.script ? null : real.securedStatements(s)) };
});

const HOUR = 3_600_000;
const END = 20_000 * 24 * HOUR;
const V6 = '//@version=6\nindicator("t")\n';
const V4_NAMED_LIKE_A_FUNCTION = '//@version=4\nstudy("t")\nrsi = rsi(close, 14)\nheavy = sma(close, 50)\nplot(security(syminfo.tickerid, "D", rsi))\nplot(heavy)';

const barsTo = (n: number, ms: number, seed: number): Candle[] => randomCandles(n, seed).map((c, i) => ({ ...c, time: END - (n - i) * ms }));

function outputs(source: string, wholeScript: boolean) {
  whole.script = wholeScript;
  const held = new Map<string, Candle[]>();
  const intrabars = (key: string) => {
    let list = held.get(key);
    if (!list) {
      const ms = parseTimeframe(key.split('|').pop()!)?.ms ?? HOUR;
      list = barsTo(Math.min(2000, Math.ceil((300 * HOUR) / ms) + 60), ms, held.size + 5);
      held.set(key, list);
    }
    return list;
  };
  const def = script(source).def('t');
  const chart = barsTo(300, HOUR, 3);
  const runner = run(def, chart.slice(0, -1), defaultParams(def), { intervalMs: HOUR, sessionOf: utcDay, intrabars });
  runner.tip(chart[299]);
  return { series: runner.series.map((s) => [s.values, s.colors]), markers: runner.markers };
}

const count = (body: string) => securedStatements(parse(V6 + body))?.size;

afterEach(() => {
  whole.script = false;
});

const CASES = {
  'a chain of variables': 'n = 3\na = ta.ema(close, n)\nb = a + 1\nunused = ta.sma(b, 9)\nplot(request.security("SPY", "D", b))\nplot(unused)',
  'a variable built up over several statements': 'var float t = 0\nt := t + close\nif close > open\n    t += 2\nplot(request.security("SPY", "240", t))',
  'a function that reads a global': 'k = close * 2\nf(x) =>\n    x + k[1]\ng() => f(open)\nplot(request.security("", "240", g()))',
  'a request inside a function': 'm = 4\nf(tf) => request.security("SPY", tf, ta.sma(close, m))\nplot(f("D"))\nplot(f("240"))',
  'a request in a branch': 'x = 0.0\nif bar_index % 2 == 0\n    x := request.security("SPY", "D", high)\nplot(x)',
  'an array changed through another name': 'var a = array.new<float>()\nb = a\nb.push(close)\nplot(request.security("SPY", "D", a.size()))',
  'an object changed by a function': 'type P\n    float v = 0\nvar p = P.new()\nbump(P q) =>\n    q.v += close\n    0\nbump(p)\nplot(request.security("SPY", "D", p.v))',
  'random numbers': 'a = math.random()\nb = math.random()\nplot(request.security("SPY", "D", b))\nplot(a)',
  'intrabars': 'v = request.security_lower_tf("", "15", close)\nheavy = ta.sma(close, 50)\nplot(v.sum())\nplot(heavy)',
  'intrabars changed through another name': 'v = request.security_lower_tf("", "15", close)\nw = v\nw.push(1)\nplot(request.security("SPY", "D", v.size()))',
};

describe('running only what a request needs', () => {
  it.each(Object.entries(CASES))('gives what running the whole script gives: %s', (_, body) => {
    expect(outputs(V6 + body, false)).toEqual(outputs(V6 + body, true));
  });

  it.each(BUNDLED_SCRIPTS.filter((b) => /\b(request\.)?security\(/.test(b.source)).map((b) => [b.id, b.source]))('gives what running the whole script gives: %s', (_, source) => {
    expect(outputs(source, false)).toEqual(outputs(source, true));
  });

  it('gives what running the whole script gives: a variable named like a built-in function', () => {
    expect(outputs(V4_NAMED_LIKE_A_FUNCTION, false)).toEqual(outputs(V4_NAMED_LIKE_A_FUNCTION, true));
  });

  it('leaves out what no request needs', () => {
    expect(count(CASES['a chain of variables'])).toBe(4);
    expect(count(CASES['a request inside a function'])).toBe(3);
    expect(count(CASES.intrabars)).toBe(1);
    expect(securedStatements(parse(V4_NAMED_LIKE_A_FUNCTION))?.size).toBe(2);
    const liquidity = BUNDLED_SCRIPTS.find((b) => b.id === 'global-liquidity')!;
    expect([...securedStatements(parse(liquidity.source))!].some((s) => s.kind === 'expr')).toBe(false);
  });

  it('runs everything when the request reaches state that other statements could change', () => {
    for (const name of ['an array changed through another name', 'an object changed by a function', 'random numbers', 'intrabars changed through another name'] as const) {
      expect(count(CASES[name]), name).toBeUndefined();
    }
  });
});
