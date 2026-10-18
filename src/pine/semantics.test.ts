import { describe, expect, it } from 'vitest';
import { detectLicence } from './licence.ts';
import { seriesOf } from '../indicators/registry.ts';
import { compile, type PineStudy } from './index.ts';
import { SOURCE_NAMES } from './runtime.ts';
import { closes, ctx, errorsOf, expectStreamingMatches, randomCandles, run, script, series } from './testkit.ts';

const V5 = '//@version=5\nindicator("t")\n';
const V6 = '//@version=6\nindicator("t")\n';
const bars = closes([1, 2, 3, 4, 5, 4, 3, 2, 1, 2]);
const one = (body: string, candles = bars, header = V5) => series(header + body, candles)[0];
const NaN2 = [NaN, NaN];

describe('series semantics', () => {
  it('propagates na and replaces it with nz, fixnan and na()', () => {
    expect(one('plot(close + na)').every(Number.isNaN)).toBe(true);
    expect(one('plot(nz(close[1]))').slice(0, 3)).toEqual([0, 1, 2]);
    expect(one('plot(nz(close[1], -1))').slice(0, 2)).toEqual([-1, 1]);
    expect(one('plot(na(close[2]) ? 1 : 0)').slice(0, 3)).toEqual([1, 1, 0]);
    expect(one('x = close > 3 ? close : na\nplot(fixnan(x))')).toEqual([NaN, NaN, NaN, 4, 5, 4, 4, 4, 4, 4]);
  });

  it('treats comparisons with na as false, both == and !=', () => {
    expect(one('plot(close != close[1] ? 1 : 0)').slice(0, 2)).toEqual([0, 1]);
    expect(one('plot(close == close[1] ? 1 : 0)').slice(0, 2)).toEqual([0, 0]);
    expect(one('plot(close > close[1] ? 1 : 0)').slice(0, 2)).toEqual([0, 1]);
  });

  it('keeps var values across bars and resets the others', () => {
    expect(one('var c = 0\nc += 1\nplot(c)')).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(one('d = 0\nd += 1\nplot(d)')).toEqual(new Array(10).fill(1));
    expect(one('var float hi = na\nif na(hi) or close > hi\n    hi := close\nplot(hi)')).toEqual([1, 2, 3, 4, 5, 5, 5, 5, 5, 5]);
  });

  it('reads history of bars, variables and expressions', () => {
    expect(one('plot(close[2])')).toEqual([...NaN2, 1, 2, 3, 4, 5, 4, 3, 2]);
    expect(one('x = close * 10\nplot(x[1])').slice(0, 3)).toEqual([NaN, 10, 20]);
    expect(one('plot((close + high)[1])').slice(0, 3)).toEqual([NaN, 3, 5]);
    expect(one('n = bar_index % 3\nplot(close[n])').slice(0, 6)).toEqual([1, 1, 1, 4, 4, 4]);
    expect(one('plot(bar_index)')).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(one('plot(barstate.isfirst ? 1 : barstate.islast ? 2 : 0)')).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 2]);
  });

  it('runs if, switch, loops, break and continue', () => {
    expect(one('x = if close > 3\n    1\nelse if close > 1\n    2\nelse\n    3\nplot(x)')).toEqual([3, 2, 2, 1, 1, 1, 2, 2, 3, 2]);
    expect(one('y = switch\n    close >= 5 => 50\n    close >= 3 => 30\n    => 0\nplot(y)').slice(0, 5)).toEqual([0, 0, 30, 30, 50]);
    expect(one('m = switch bar_index % 2\n    0 => "even"\n    => "odd"\nplot(m == "even" ? 1 : 0)').slice(0, 3)).toEqual([1, 0, 1]);
    expect(one('s = 0\nfor i = 0 to 10\n    if i % 2 == 0\n        continue\n    if i > 7\n        break\n    s += i\nplot(s)')[0]).toBe(16);
    expect(one('s = 0\nfor i = 6 to 0 by 2\n    s := s * 10 + i\nplot(s)')[0]).toBe(6420);
    expect(one('n = 0\nk = 1\nwhile k < 100\n    k *= 3\n    n += 1\nplot(n)')[0]).toBe(5);
    expect(one('a = array.from(1, 2, 3)\nt = 0\nfor [i, v] in a\n    t += i * v\nplot(t)')[0]).toBe(8);
  });

  it('gives each call site of a user function its own state', () => {
    const src = `count() =>
    var n = 0
    n += 1
    n
smooth(x) => ta.sma(x, 2)
plot(count())
plot(count() * 10)
plot(smooth(close))
plot(smooth(high))
`;
    const [a, b, c, d] = series(V5 + src, bars);
    expect(a.slice(0, 3)).toEqual([1, 2, 3]);
    expect(b.slice(0, 3)).toEqual([10, 20, 30]);
    expect(c.slice(0, 3)).toEqual([NaN, 1.5, 2.5]);
    expect(d.slice(0, 3)).toEqual([NaN, 2.5, 3.5]);
  });

  it('returns tuples from functions and reads history of parameters', () => {
    const src = 'pair(x) => [x, x[1]]\n[now, before] = pair(close * 2)\nplot(now)\nplot(before)';
    const [now, before] = series(V5 + src, bars);
    expect(now.slice(0, 3)).toEqual([2, 4, 6]);
    expect(before.slice(0, 3)).toEqual([NaN, 2, 4]);
  });

  it('divides constant ints like the declared version', () => {
    expect(one('plot(7 / 2)')[0]).toBe(3);
    expect(one('plot(7 / 2)', bars, V6)[0]).toBe(3.5);
    expect(one('n = input.int(7)\nplot(n / 2)')[0]).toBe(3.5);
    expect(one('plot(7.0 / 2)')[0]).toBe(3.5);
  });

  it('evaluates and/or eagerly before v6 and lazily from v6', () => {
    const src = 'var int calls = 0\nbump() =>\n    calls := calls + 1\n    true\nc = false and bump()\nplot(calls)';
    expect(one(src).at(-1)).toBe(10);
    expect(one(src, bars, V6).at(-1)).toBe(0);
  });

  it('formats strings', () => {
    const src = `t = str.format("{0} at {1,number,#.##}", "close", close / 3) + " / " + str.tostring(bar_index)
plotshape(true, text=t, location=location.abovebar)`;
    const r = run(script(V5 + src).def('t'), bars);
    expect(r.markers[1].text).toBe('close at 0.67 / 1');
    expect(r.markers[1].position).toBe('above');
    expect(r.markers[1].price).toBe(3);
  });

  it('hides plot bars whose colour is na and colours the rest per bar', () => {
    const r = run(script(V5 + 'plot(close, color = close > 3 ? color.green : na)').def('t'), bars);
    expect(r.series[0].values.slice(2, 5)).toEqual([NaN, 4, 5]);
    expect(r.series[0].colors?.[3]).toBe('#26b67f');
  });

  it('supports arrays, including method syntax and rollback of previews', () => {
    const src = `var window = array.new_float()
window.push(close)
if window.size() > 3
    window.shift()
plot(window.avg())
plot(array.max(window))
plot(window.get(0))`;
    const [avg, max, first] = series(V5 + src, bars);
    expect(avg.slice(0, 5)).toEqual([1, 1.5, 2, 3, 4]);
    expect(max.slice(3, 7)).toEqual([4, 5, 5, 5]);
    expect(first.slice(0, 5)).toEqual([1, 1, 1, 2, 3]);
    expectStreamingMatches(script(V5 + src).def('t'), randomCandles(300));
  });
});

describe('ta functions', () => {
  const values = (expr: string) => one(`plot(${expr})`);

  it('match hand-computed values', () => {
    expect(values('ta.highest(close, 3)')).toEqual([...NaN2, 3, 4, 5, 5, 5, 4, 3, 2]);
    expect(values('ta.lowest(3)')).toEqual([...NaN2, 0, 1, 2, 3, 2, 1, 0, 0]);
    expect(values('ta.highestbars(close, 3)')).toEqual([...NaN2, 0, 0, 0, -1, -2, -2, -2, 0]);
    expect(values('ta.change(close)')).toEqual([NaN, 1, 1, 1, 1, -1, -1, -1, -1, 1]);
    expect(values('ta.mom(close, 2)')).toEqual([...NaN2, 2, 2, 2, 0, -2, -2, -2, 0]);
    expect(values('ta.cum(close)')).toEqual([1, 3, 6, 10, 15, 19, 22, 24, 25, 27]);
    expect(values('ta.barssince(close > 4)')).toEqual([NaN, NaN, NaN, NaN, 0, 1, 2, 3, 4, 5]);
    expect(values('ta.valuewhen(ta.change(close) < 0, bar_index, 0)')).toEqual([NaN, NaN, NaN, NaN, NaN, 5, 6, 7, 8, 8]);
    expect(values('ta.wma(close, 3)')[2]).toBeCloseTo((1 + 4 + 9) / 6, 12);
    expect(values('ta.median(close, 3)')).toEqual([...NaN2, 2, 3, 4, 4, 4, 3, 2, 2]);
    expect(values('ta.percentrank(close, 3)').slice(3, 6)).toEqual([100, 100, 200 / 3]);
    expect(values('ta.stdev(close, 2)')[1]).toBe(0.5);
    expect(values('ta.stdev(close, 2, false)')[1]).toBeCloseTo(Math.SQRT1_2, 12);
    expect(values('ta.rising(close, 2) ? 1 : 0')).toEqual([0, 0, 1, 1, 1, 0, 0, 0, 0, 0]);
    expect(values('ta.crossover(close, 3.5) ? 1 : 0')).toEqual([0, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
    expect(values('ta.crossunder(close, 3.5) ? 1 : 0')).toEqual([0, 0, 0, 0, 0, 0, 1, 0, 0, 0]);
    expect(values('ta.range(close, 3)')).toEqual([...NaN2, 2, 2, 2, 1, 2, 2, 2, 1]);
    expect(values('math.sum(close, 3)')).toEqual([...NaN2, 6, 9, 12, 13, 12, 9, 6, 5]);
    expect(values('ta.obv')).toEqual([0, 10, 20, 30, 40, 30, 20, 10, 0, 10]);
    expect(values('ta.tr')).toEqual([NaN, 2, 2, 2, 2, 2, 2, 2, 2, 2]);
    expect(values('ta.tr(true)')[0]).toBe(2);
  });

  it('confirms pivots after the right-hand bars and can draw them back in time', () => {
    const src = 'p = ta.pivothigh(close, 2, 2)\nplot(p)\nplotshape(not na(p), location=location.abovebar, offset=-2)';
    const r = run(script(V5 + src).def('t'), bars);
    expect(r.series[0].values[6]).toBe(5);
    expect(r.series[0].values.filter(Number.isFinite)).toEqual([5]);
    expect(r.markers.map((m) => m.index)).toEqual([4]);
  });

  it('builds the session vwap and its bands', () => {
    const src = '[v, up, lo] = ta.vwap(close, false, 1)\nplot(v)\nplot(up)\nplot(lo)';
    const [v, up, lo] = series(V5 + src, closes([10, 20]));
    expect(v).toEqual([10, 15]);
    expect(up[1]).toBe(20);
    expect(lo[1]).toBe(10);
  });
});

describe('inputs', () => {
  const src = `//@version=5
indicator("Inputs", overlay=true)
len = input.int(3, "Length", minval=1, maxval=50)
useHigh = input.bool(false, "Use high")
src = input.source(close, "Source")
mode = input.string("sum", "Mode", options=["sum", "max"])
tint = input.color(color.red, "Colour")
x = useHigh ? high : src
plot(mode == "sum" ? math.sum(x, len) : ta.highest(x, len), color=tint)
`;

  it('expose numeric params with documented encodings', () => {
    const s = script(src);
    expect(s.inputs.map((i) => [i.key, i.type, i.default])).toEqual([
      ['i0', 'int', 3],
      ['i1', 'bool', false],
      ['i2', 'source', 'close'],
      ['i3', 'string', 'sum'],
      ['i4', 'color', '#ef4f5f'],
    ]);
    const def = s.def('inputs');
    expect(def.inputs).toEqual([
      { key: 'i0', label: 'Length', value: 3, min: 1, max: 50, step: 1 },
      { key: 'i1', label: 'Use high', value: 0, min: 0, max: 1, step: 1, toggle: true },
      { key: 'i2', label: 'Source', value: 0, min: 0, max: 7, step: 1, options: [...SOURCE_NAMES] },
      { key: 'i3', label: 'Mode', value: 0, min: 0, max: 1, step: 1, options: ['sum', 'max'] },
    ]);
    expect(seriesOf(def, {})[0]).toMatchObject({ color: '#ef4f5f' });
    expect(def.label({ i0: 3, i1: 0, i2: 0, i3: 0 })).toBe('Inputs 3');
  });

  it('apply param values', () => {
    const def = script(src).def('inputs');
    const out = (p: Record<string, number>) => run(def, bars, { i0: 3, i1: 0, i2: 0, i3: 0, ...p }).series[0].values[4];
    expect(out({})).toBe(12);
    expect(out({ i0: 2 })).toBe(9);
    expect(out({ i1: 1 })).toBe(15);
    expect(out({ i2: 2 })).toBe(15);
    expect(out({ i3: 1 })).toBe(5);
  });
});

describe('outputs', () => {
  it('collects levels, fills, hidden series and alerts', () => {
    const s = script(`//@version=5
indicator("Out", shorttitle="O")
r = ta.rsi(close, 14)
a = plot(r, "RSI")
b = plot(ta.sma(r, 5), "Smooth", display=display.none)
top = hline(70)
bottom = hline(30)
fill(top, bottom, color=color.new(color.purple, 90))
fill(a, b)
alertcondition(ta.crossover(r, 70), "Overbought", "RSI crossed 70")
`);
    const def = s.def('out');
    expect(s.shortTitle).toBe('O');
    expect(def.levels).toEqual([70, 30]);
    expect(seriesOf(def, {}).map((x) => [x.label, !!x.hidden])).toEqual([
      ['RSI', false],
      ['Smooth', true],
      ['Level', true],
      ['Level 2', true],
      ['Overbought', true],
    ]);
    expect(def.fills).toEqual([
      { a: 2, b: 3, color: '#a78bfa1a' },
      { a: 0, b: 1, color: '#5b8def33' },
    ]);
    expect(def.alerts).toEqual([{ title: 'Overbought', message: 'RSI crossed 70', seriesIndex: 4 }]);
    const r = run(def, randomCandles(200));
    expect(r.series[2].values.every((v) => v === 70)).toBe(true);
    expect(r.series[4].values.every((v) => v === 0 || v === 1)).toBe(true);
  });

  it('paints a fill bar by bar when its colour changes, leaving bars with na unfilled', () => {
    const s = script(`${V5}a = plot(close)\nb = plot(open)\nfill(a, b, color = bar_index % 2 == 0 ? #00ff00 : na)\n`);
    const def = s.def('f');
    expect(s.warnings).toEqual([]);
    expect(def.fills).toEqual([{ a: 0, b: 1, color: '#00ff00', colors: 2 }]);
    expect(seriesOf(def, {})[2]).toMatchObject({ label: 'Fill colour', hidden: true });
    const r = run(def, bars.slice(0, 4));
    expect(r.series[2].colors).toEqual(['#00ff00', undefined, '#00ff00', undefined]);
  });

  it('honours line widths, drawing nothing at zero while fills still use the plot', () => {
    const def = script(`${V5}a = plot(close, linewidth=0)\nb = plot(open, linewidth=3)\nc = plot(high)\nfill(a, b)\n`).def('w');
    expect(seriesOf(def, {}).map((x) => [!!x.hidden, x.width])).toEqual([
      [true, undefined],
      [false, 3],
      [false, undefined],
    ]);
    expect(def.fills).toHaveLength(1);
  });

  it('draws circles placed at a price as dots on it', () => {
    const r = run(script(`${V5}plotshape(bar_index == 2 ? close : na, style=shape.circle, location=location.absolute)\nplotshape(bar_index == 3, style=shape.circle)`).def('d'), bars);
    expect(r.markers.map((m) => [m.index, m.price, !!m.dot])).toEqual([
      [2, 3, true],
      [3, bars[3].high, false],
    ]);
  });

  it('places plotshape, plotchar and plotarrow markers', () => {
    const r = run(
      script(`//@version=5
indicator("M", overlay=true)
plotshape(bar_index == 1, style=shape.triangledown, location=location.abovebar, color=color.red)
plotchar(bar_index == 2, char="x", location=location.belowbar)
plotarrow(bar_index == 3 ? 1 : bar_index == 4 ? -1 : 0)
`).def('m'),
      bars,
    );
    expect(r.markers).toEqual([
      { index: 1, price: 3, position: 'above', color: '#ef4f5f' },
      { index: 2, price: 2, position: 'below', color: '#5b8def', text: 'x' },
      { index: 3, price: 3, position: 'below', color: '#26b67f' },
      { index: 4, price: 6, position: 'above', color: '#ef4f5f' },
    ]);
  });
});

describe('older scripts', () => {
  it('run v4 syntax with unprefixed built-ins', () => {
    const v = series(
      `//@version=4
study("Old", overlay=true)
len = input(3, title="Length", type=input.integer)
s = sma(close, len)
plot(iff(s > 3, s, na), transp=50, color=color.blue)
plot(max(close, 3))
`,
      bars,
    );
    expect(v[0].slice(2, 6)).toEqual([NaN, NaN, 4, 13 / 3]);
    expect(v[1].slice(0, 5)).toEqual([3, 3, 3, 4, 5]);
  });
});

describe('errors', () => {
  const at = (source: string) => errorsOf(source).map((e) => [e.line, e.column, e.message]);

  it('point at unsupported features', () => {
    expect(at(`${V5}x = request.security("AAPL", "D", close)`)[0]).toEqual([3, 5, expect.stringContaining('other symbols')]);
    expect(at('//@version=5\nstrategy("s")')[0]).toEqual([2, 1, expect.stringContaining('Strategies')]);
    expect(at(`${V5}m = matrix.new<float>(2, 2)`)[0]).toEqual([3, 5, 'matrix.* isn’t supported']);
    expect(at(`${V5}x = security(syminfo.tickerid, "D", close)`)[0]).toEqual([3, 5, expect.stringContaining('other symbols')]);
    expect(at(`${V5}if close > 0\n    plot(close)`)[0]).toEqual([4, 5, 'plot() can only be called in the global scope']);
  });

  it('report every undeclared name with its position', () => {
    expect(at(`${V5}a = foo + 1\nb := 2\nc = bar(1)`)).toEqual([
      [3, 5, "Undeclared identifier 'foo'"],
      [4, 1, "Undeclared identifier 'b'"],
      [5, 5, "Unknown function 'bar'"],
    ]);
  });

  it('check arguments of built-ins', () => {
    expect(at(`${V5}plot(ta.sma(close))`)[0]).toEqual([3, 6, "Missing argument 'length' for ta.sma()"]);
    expect(at(`${V5}plot(ta.sma(close, 1, 2))`)[0]).toEqual([3, 6, 'ta.sma() takes at most 2 arguments']);
  });

  it('warn about calls that draw nothing yet', () => {
    const r = compile(`${V5}line.new(bar_index, close, bar_index + 1, close)\nbgcolor(color.red)\nplot(close)`);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.script.warnings.map((w) => w.line)).toEqual([3, 4]);
  });

  it('stop a study that fails while running and say where', () => {
    const def = script(`${V5}a = array.new_float(2)\nplot(array.get(a, bar_index))`).def('e');
    const study = def.create({}, ctx) as PineStudy;
    const values = bars.map((c) => study.step(c, true).values[0]);
    expect(values.slice(0, 4)).toEqual([NaN, NaN, NaN, NaN]);
    expect(study.error).toEqual({ line: 4, column: 6, message: 'Index 2 is out of bounds; array size is 2' });
  });

  it('stop a script that does too much work on one bar, however its loops are nested', () => {
    const errorOn = (body: string) => {
      const study = script(V5 + body).def('w').create({}, ctx) as PineStudy;
      for (const c of bars.slice(0, 2)) study.step(c, true);
      return study.error?.message;
    };
    expect(errorOn('s = 0\nfor i = 1 to 999\n    for j = 1 to 1000\n        s += 1\nplot(s)')).toBeUndefined();
    expect(errorOn('s = 0\nfor i = 1 to 1001\n    for j = 1 to 1000\n        s += 1\nplot(s)')).toMatch(/too much work/);
    expect(errorOn('i = 0\nwhile true\n    i += 1\nplot(i)')).toMatch(/too much work/);
    expect(errorOn('a = array.new_float(100001)\nplot(0)')).toBe('Arrays hold at most 100,000 elements');
    expect(errorOn('var a = array.new_float()\nfor i = 1 to 60000\n    array.push(a, i)\nplot(0)')).toMatch(
      /at most 100,000/,
    );
    expect(errorOn('for i = 1 to 20\n    a = array.new_float(99999)\nplot(0)')).toMatch(/too much work/);
  });
});

describe('previews', () => {
  it('leave no trace in var state, arrays, random numbers or function call sites', () => {
    const src = `${V5}var total = 0.0
total += close
var seen = array.new_float()
seen.unshift(close)
step() =>
    var n = 0
    n += 1
    n
plot(total)
plot(seen.size())
plot(math.random(0, 1))
plot(step())
plot(ta.cum(volume))
`;
    expectStreamingMatches(script(src).def('p'), randomCandles(200, 5), 120);
  });
});

describe('licence detection', () => {
  it('recognises common open licences', () => {
    const header = (text: string) => detectLicence([` ${text}`]);
    expect(header('This source code is subject to the terms of the Mozilla Public License 2.0 at https://mozilla.org/MPL/2.0/')).toBe('MPL-2.0');
    expect(header('SPDX-License-Identifier: MIT')).toBe('MIT');
    expect(header('Licensed under the Apache License, Version 2.0')).toBe('Apache-2.0');
    expect(header('Released under the GNU General Public License v3')).toBe('GPL-3.0');
    expect(header('License: CC BY-NC-SA 4.0')).toBe('CC-BY-NC-SA-4.0');
    expect(header('© someone, all rights reserved')).toBeNull();
  });

  it('is reported on the compiled script', () => {
    const r = compile('// This work is licensed under the MIT License\n//@version=5\nindicator("x")\nplot(close)');
    expect(r.ok && r.script.licence).toBe('MIT');
  });
});
