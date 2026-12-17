import { describe, expect, it } from 'vitest';
import { detectLicence } from './licence.ts';
import { defaultParams, paramsOf, seriesOf } from '../indicators/registry.ts';
import { StudyRunner } from '../indicators/runner.ts';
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

  it('runs several statements on one line separated by commas, as older scripts do', () => {
    expect(one('a = close * 2, b = a + 1\nplot(b)').slice(0, 2)).toEqual([3, 5]);
    expect(one('f(x) =>\n    y = x * 2,\n    z = y + 1\n    z\nplot(f(close))')[0]).toBe(3);
  });

  it('lets type, enum and method be ordinary names outside declarations', () => {
    expect(one('f(x, type) =>\n    type == "double" ? x * 2 : x\nplot(f(close, "double"))').slice(0, 2)).toEqual([2, 4]);
    expect(one('method = 3\nenum = method + 1\nplot(enum)')[0]).toBe(4);
    expect(errorsOf(`${V5}type Point\n    float x\nplot(close)`)).toEqual([]);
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
    expect(one('n = 0\nv = switch close > 1\n    true => close\n    => n := 7, -1\nplot(v + n)').slice(0, 2)).toEqual([6, 2]);
    expect(one('v = switch\n    close < 9 => 1\n    => runtime.error(\n        "never"\n    ), na\nplot(v)')[0]).toBe(1);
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

  it('calls a built-in function even with a variable of the same name in scope', () => {
    expect(one('max = 0.0\nmax := math.max(max, close)\nplot(max(max, 3))', bars)[0]).toBe(3);
  });

  it('names functions apart from variables', () => {
    expect(one('ma(x, n) => ta.sma(x, n)\nma = ma(close, 2)\nplot(ma)', bars, V6).slice(0, 3)).toEqual([NaN, 1.5, 2.5]);
    const method = 'type S\n    float c\nmethod close(S s) => s.c\ns = S.new(7)\nplot(close + s.close())';
    expect(one(method, bars, V6).slice(0, 2)).toEqual([8, 9]);
  });

  it('keeps maps across bars, with methods and for…in over their entries', () => {
    const src = `var m = map.new<string, float>()
m.put(bar_index % 2 == 0 ? "even" : "odd", close)
map<string, float> copy = m.copy()
copy.remove("odd")
total = 0.0
for [k, v] in m
    total += k == "even" ? v : -v
plot(m.size())
plot(nz(m.get("odd")))
plot(total)
plot(copy.size() + (m.contains("even") ? 10 : 0))
plot(m.keys().size() + m.values().size())`;
    const [size, odd, total, copied, both] = series(V6 + src, bars);
    expect(size.slice(0, 3)).toEqual([1, 2, 2]);
    expect(odd.slice(0, 3)).toEqual([0, 2, 2]);
    expect(total.slice(0, 3)).toEqual([1, -1, 1]);
    expect(copied[2]).toBe(11);
    expect(both[2]).toBe(4);
  });

  it('rolls a map back after previewing the forming bar', () => {
    const def = script(`${V6}var m = map.new<int, float>()\nm.put(bar_index, close)\nplot(m.size())`).def('m');
    expectStreamingMatches(def, closes([1, 2, 3, 4, 5, 6]));
  });

  it('lets a variable be named like a qualifier', () => {
    expect(one('f(float input) =>\n    input <= 2 ? 1.0 : 0.0\nplot(f(close))', bars, V6).slice(0, 3)).toEqual([1, 1, 0]);
  });

  it('makes an empty array for a size of na', () => {
    expect(one('a = array.new<float>(int(na), 0)\nplot(a.size())', bars, V6)[0]).toBe(0);
  });

  it('casts na to a drawing type', () => {
    expect(one('var l = label(na)\nvar b = box(na)\nplot(na(l) and na(b) and na(line(na)) ? 1 : 0)', bars, V6)[0]).toBe(1);
  });

  it('gives na to every name of a tuple a request has no data for', () => {
    const src = '[o, c] = request.security("NASDAQ:AAPL", "", [open, close])\nplot(na(o) and na(c) ? 1 : 0)';
    expect(one(src, bars, V6).slice(0, 2)).toEqual([1, 1]);
  });

  it('takes namespaced types as type arguments', () => {
    const src = 'pts = array.new<chart.point>()\npts.push(chart.point.from_index(bar_index, close))\narray<chart.point> more = array.new<chart.point>(1)\nplot(pts.size() + more.size())';
    expect(one(src, bars, V6).slice(0, 2)).toEqual([2, 2]);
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

  it('fits an overlay declared on its own scale to its own range', () => {
    const def = (scale: string) => script(`//@version=5\nindicator("s", overlay = true${scale})\nplot(close)`).def('s');
    expect(def(', scale = scale.left').priceScale).toBe('left');
    expect(def(', scale = scale.none').priceScale).toBe('none');
    expect(def('').priceScale).toBeUndefined();
  });

  it('formats strings', () => {
    const src = `t = str.format("{0} at {1,number,#.##}", "close", close / 3) + " / " + str.tostring(bar_index) + " / " + str.tostring(-close / 800, '#.#%')
plotshape(true, text=t, location=location.abovebar)`;
    const r = run(script(V5 + src).def('t'), bars);
    expect(r.markers[1].text).toBe('close at 0.67 / 1 / -0.3%');
    expect(r.markers[1].position).toBe('above');
    expect(r.markers[1].price).toBe(3);
  });

  it('hides plot bars whose colour is na and colours the rest per bar', () => {
    const r = run(script(V5 + 'plot(close, color = close > 3 ? color.green : na)').def('t'), bars);
    expect(r.series[0].values.slice(2, 5)).toEqual([NaN, 4, 5]);
    expect(r.series[0].colors?.[3]).toBe('#4caf50');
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

  it('skips na in array statistics and ranks with nth', () => {
    const src = `xs = array.from(3.0, na, 1.0, 2.0)
empty = array.new_float()
plot(xs.min())
plot(xs.max())
plot(xs.min(1))
plot(xs.max(2))
plot(xs.sum())
plot(xs.avg())
plot(empty.min())
plot(empty.sum())
plot(empty.avg())`;
    expect(series(V5 + src, bars).map((s) => s[0])).toEqual([1, 3, 2, 1, 6, 2, NaN, 0, NaN]);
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
    expect(values('ta.percentile_nearest_rank(close, 4, 50)').slice(2, 6)).toEqual([NaN, 2, 3, 4]);
    expect(values('ta.percentile_nearest_rank(close, 4, 100)')[3]).toBe(4);
    expect(values('ta.percentile_nearest_rank(close, 4, 0)')[3]).toBe(1);
    // Rank p/100 × 4 − ½ of the sorted window, between neighbours: 1.5 of 1 2 3 4 is 2.5.
    expect(values('ta.percentile_linear_interpolation(close, 4, 50)').slice(2, 6)).toEqual([NaN, 2.5, 3.5, 4]);
    expect([25, 75, 10, 100].map((p) => values(`ta.percentile_linear_interpolation(close, 4, ${p})`)[3])).toEqual([1.5, 3.5, 1, 4]);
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

  it('offer text inputs as text, kept apart from the numbers, on every run of the script', () => {
    const def = script(`${V5}name = input.string("ab", "Name")
sess = input.session("0930-1600", "Session")
plot(str.length(name) + str.length(sess) / 100)
plot(request.security(syminfo.tickerid, "D", str.length(name)))`).def('text');
    expect(def.inputs).toEqual([
      { key: 'Name', legacyKey: 'i0', label: 'Name', value: 0, text: 'ab' },
      { key: 'Session', legacyKey: 'i1', label: 'Session', value: 0, text: '0930-1600' },
    ]);
    const daily = randomCandles(60).map((c, i) => ({ ...c, time: i * 3_600_000 }));
    const values = (texts?: Record<string, string>) => {
      const runner = new StudyRunner(def, {}, { ...ctx, intervalMs: 3_600_000 }, texts);
      runner.reset(daily);
      return runner.series.map((s) => s.values.at(-1));
    };
    expect(values()).toEqual([2.09, 2]);
    expect(values({ Name: 'abcd', Session: '0800-1700' })).toEqual([4.09, 4]);
    expect(values({ i0: 'abc' })).toEqual([3.09, 3]);
  });

  it('take a var that is never reassigned as a constant default, and keep counting one that is', () => {
    const def = script(`${V5}var both = "Long & Short"
var count = 0
count += 1
mode = input.string(both, "Mode", options=[both, "Long"])
plot(mode == both ? count : -count)`).def('var');
    expect(def.inputs[0]).toMatchObject({ label: 'Mode', value: 0, options: ['Long & Short', 'Long'] });
    expect(run(def, bars).series[0].values.slice(0, 3)).toEqual([1, 2, 3]);
    expect(run(def, bars, { [def.inputs[0].key]: 1 }).series[0].values[2]).toBe(-3);
  });

  it('offer a timeframe as a menu of timeframes, with the default in it', () => {
    const def = script(`${V5}tf = input.timeframe("1D", "Limit")\nplot(timeframe.in_seconds(tf))`).def('tf');
    const input = def.inputs[0];
    expect(input.options).toEqual(['Chart', '1m', '3m', '5m', '15m', '30m', '45m', '1h', '2h', '3h', '4h', '1D', '1W', '1M']);
    expect(input.value).toBe(11);
    expect(run(def, bars).series[0].values[0]).toBe(86_400);
    expect(run(def, bars, { [input.key]: 7 }).series[0].values[0]).toBe(3_600);
    expect(run(def, bars, { [input.key]: 0 }).series[0].values[0]).toBe(3_600);
  });

  it('expose numeric params with documented encodings', () => {
    const s = script(src);
    expect(s.inputs.map((i) => [i.key, i.type, i.default])).toEqual([
      ['Length', 'int', 3],
      ['Use_high', 'bool', false],
      ['Source', 'source', 'close'],
      ['Mode', 'string', 'sum'],
      ['Colour', 'color', '#f23645'],
    ]);
    const def = s.def('inputs');
    expect(def.inputs).toEqual([
      { key: 'Length', legacyKey: 'i0', label: 'Length', value: 3, min: 1, max: 50, step: 1 },
      { key: 'Use_high', legacyKey: 'i1', label: 'Use high', value: 0, min: 0, max: 1, step: 1, toggle: true },
      { key: 'Source', legacyKey: 'i2', label: 'Source', value: 0, min: 0, max: 7, step: 1, options: [...SOURCE_NAMES], source: true },
      { key: 'Mode', legacyKey: 'i3', label: 'Mode', value: 0, min: 0, max: 1, step: 1, options: ['sum', 'max'] },
      { key: 'Colour', legacyKey: 'i4', label: 'Colour', value: 0xf23645ff, color: true },
    ]);
    expect(seriesOf(def, {})[0]).toMatchObject({ color: '#f23645' });
    expect(def.label({ Length: 3, Use_high: 0, Source: 0, Mode: 0 })).toBe('Inputs 3');
  });

  it('carry the group, inline row and tooltip the script lays its settings out with', () => {
    const def = script(`${V5}var string tip = "Bars to average"
g = "Average"
n = input.int(3, "Length", group = g, inline = "a", tooltip = tip)
m = input.float(1.5, "Factor", group = g, inline = "a", tooltip = tip + "\\n\\n" + "Band width")
c = input(#ff0000, "", group = g, inline = "a")
k = input.int(1, "Loose")
plot(close * n * m * k, color = c)`).def('layout');
    expect(def.inputs.map((i) => [i.label, i.group, i.inline, i.tooltip])).toEqual([
      ['Length', 'Average', 'a', 'Bars to average'],
      ['Factor', 'Average', 'a', 'Bars to average\n\nBand width'],
      ['', 'Average', 'a', undefined],
      ['Loose', undefined, undefined, undefined],
    ]);
  });

  it('take a colour as 0xRRGGBBAA, which restyles plots and fills and reaches colours worked out per bar', () => {
    const def = script(`${V5}GREEN = #089981
up = input.color(color.new(color.lime, 0), "Up")
down = input(GREEN, "Down")
none = input.color(na, "None")
a = plot(close, "Line", color = up, linewidth = 2)
b = plot(open, "Open", color = none)
fill(a, b, color = color.new(up, 80))
plot(high, "Mixed", color = close > close[1] ? up : down)`).def('colours');
    expect(def.inputs.map((i) => [i.key, i.color, i.value])).toEqual([
      ['Up', true, 0x00e676ff],
      ['Down', true, 0x089981ff],
      ['None', true, -1],
    ]);
    const defaults = defaultParams(def);
    expect(seriesOf(def, defaults)[0]).toMatchObject({ color: '#00e676ff', width: 2 });
    expect(seriesOf(def, defaults)[1].hidden).toBe(true);
    expect(run(def, bars).fills).toEqual([{ a: 0, b: 1, color: '#00e67633' }]);

    const picked = { ...defaults, Up: 0x2962ff80, Down: 0xff000040, None: 0x000000ff };
    expect(seriesOf(def, picked)[0]).toMatchObject({ color: '#2962ff80', width: 2 });
    expect(seriesOf(def, picked)[1]).toMatchObject({ color: '#000000ff' });
    expect(seriesOf(def, picked)[1].hidden).toBeUndefined();
    const r = run(def, bars, picked);
    expect(r.fills).toEqual([{ a: 0, b: 1, color: '#2962ff33' }]);
    expect(r.series[2].colors?.slice(4, 6)).toEqual(['#2962ff80', '#ff000040']);
    expect(seriesOf(def, defaults)[0].color).toBe('#00e676ff');
    expect(seriesOf(def, {})[0].color).toBe('#00e676ff');
  });

  it('list each shape plot as a switch under Style, which stops it drawing', () => {
    const def = script(`${V5}plotshape(close > close[1], "Up bar", shape.triangleup, location.belowbar)
plotshape(close < close[1], "Down bar", shape.triangledown)
plotchar(close < close[1])
plot(close)`).def('shapes');
    expect(def.inputs.map((i) => [i.key, i.label, i.value, i.style])).toEqual([
      ['_s_Up_bar', 'Up bar', 1, true],
      ['_s_Down_bar', 'Down bar', 1, true],
      ['_s_Chars', 'Chars', 1, true],
    ]);
    const all = run(def, bars).markers;
    const without = run(def, bars, { ...defaultParams(def), _s_Down_bar: 0, _s_Chars: 0 }).markers;
    expect(all.filter((m) => m.position === 'below').length).toBeGreaterThan(0);
    expect(all.length).toBeGreaterThan(without.length);
    expect(without).toEqual(all.filter((m) => m.position === 'below'));
  });

  it('keep saved settings on their inputs when an update adds or reorders some, and read older ones by position', () => {
    const before = script(`${V5}a = input.int(2, "Fast")\nb = input.int(5, "Slow")\nplot(a * 10 + b)`).def('u');
    const after = script(`${V5}m = input.int(1, "Mult")\nb = input.int(5, "Slow")\na = input.int(2, "Fast")\nplot((a * 10 + b) * m)`).def('u');
    const saved = { Fast: 3, Slow: 7 };
    expect(run(before, bars, saved).series[0].values[0]).toBe(37);
    expect(run(after, bars, paramsOf(after, saved)).series[0].values[0]).toBe(37);
    expect(run(before, bars, paramsOf(before, { i0: 4, i1: 1 })).series[0].values[0]).toBe(41);
    const twice = script(`${V5}x = input.bool(true, "On")\ny = input.bool(true, "On")\nz = input.int(1, "Volatility-adjusted bands (σ)")\nplot(close)`).def('t');
    expect(twice.inputs.map((i) => i.key)).toEqual(['On', 'On_2', 'Volatility_adjusted_band']);
  });

  it('name an untitled input after its variable, as TradingView does', () => {
    const s = script(`${V5}Length = input.int(21)\nfast = input(2) * 2\nplot(close * Length * fast)`);
    expect(s.inputs.map((i) => i.label)).toEqual(['Length', 'Input 2']);
  });

  it('work out plot offsets that depend on inputs for the chosen settings', () => {
    const def = script(`${V5}right = input.int(3)\nplot(close, offset = -right)\nplot(close, offset = -(right + 1))\nplot(close)`).def('o');
    expect(seriesOf(def, defaultParams(def)).map((x) => x.offset)).toEqual([-3, -4, undefined]);
    expect(seriesOf(def, { right: 5 }).map((x) => x.offset)).toEqual([-5, -6, undefined]);
  });

  it('show at most four input values in the legend', () => {
    const many = script(`${V5}${[1, 2, 3, 4, 5, 6].map((n) => `a${n} = input.int(${n})`).join('\n')}\nplot(close)`).def('m');
    expect(many.label(defaultParams(many))).toBe('t 1 2 3 4 …');
  });

  it('apply param values', () => {
    const def = script(src).def('inputs');
    const out = (p: Record<string, number>) => run(def, bars, { Length: 3, Use_high: 0, Source: 0, Mode: 0, ...p }).series[0].values[4];
    expect(out({})).toBe(12);
    expect(out({ Length: 2 })).toBe(9);
    expect(out({ Use_high: 1 })).toBe(15);
    expect(out({ Source: 2 })).toBe(15);
    expect(out({ Mode: 1 })).toBe(5);
  });
});

describe('scripts before v4', () => {
  it('read bare colour, plot style, input type and chart names, unless the script declares its own', () => {
    const src = `study("old")
len = input(3, type=integer)
useTr = input(true, type=bool)
col = close > open ? lime : red
plot(sma(close, len), color=col, style=histogram)
line = 2
plot(security(tickerid, period, close) * line)`;
    const s = script(src);
    expect(s.version).toBe(1);
    const def = s.def('old');
    expect(def.inputs.map((i) => [i.key, !!i.toggle])).toEqual([
      ['len', false],
      ['useTr', true],
    ]);
    expect(seriesOf(def, {})[0]).toMatchObject({ style: 'histogram' });
    const r = run(def, bars);
    expect(r.series[1].values).toEqual(bars.map((b) => b.close * 2));
    expect(errorsOf(`${V5}plot(close, color=lime)`)[0].message).toContain("'lime'");
  });

  it('let a declaration read its own past, up to v2', () => {
    const src = `study("old")
f(x) =>
    m = na(m[1]) ? x : m[1] + x
    m
s = nz(s[1]) + close
plot(s)
plot(f(close))`;
    const [sum, inner] = series(src, bars);
    expect(sum.slice(0, 4)).toEqual([1, 3, 6, 10]);
    expect(inner.slice(0, 4)).toEqual([1, 3, 6, 10]);
    expect(errorsOf(`${V5}s = nz(s[1]) + close\nplot(s)`)[0].message).toContain("'s'");
  });
});

describe('user-defined types', () => {
  it("reads a field's history through its variable, even on a line that didn't run on that bar", () => {
    const src = `type bar
    float h = high
bar b = bar.new()
float x = na
if close > 3
    x := b.h[1]
plot(x)`;
    expect(one(src)).toEqual([NaN, NaN, NaN, 4, 5, 6, NaN, NaN, NaN, NaN]);
  });

  it('build objects from positional and named arguments, with defaults evaluated when made', () => {
    const src = `${V5}type pivot
    float level
    bool crossed = false
    int barIndex = bar_index
var pivot first = pivot.new(na)
p = pivot.new(close, barIndex = 99)
q = pivot.new(level = close * 2)
plot(p.level)
plot(p.barIndex)
plot(q.level + (q.crossed ? 1 : 0))
plot(q.barIndex)
plot(na(first.level) ? first.barIndex : -1)`;
    const [level, given, named, made, first] = series(src, bars);
    expect(level.slice(0, 3)).toEqual([1, 2, 3]);
    expect(given.slice(0, 2)).toEqual([99, 99]);
    expect(named.slice(0, 2)).toEqual([2, 4]);
    expect(made.slice(0, 3)).toEqual([0, 1, 2]);
    expect(first.slice(0, 3)).toEqual([0, 0, 0]);
  });

  it('assign fields by reference, keep var objects across bars, and undo previews', () => {
    const src = `${V5}type counter
    int n = 0
    float last
var c = counter.new()
c.n += 1
c.last := close
holder = array.new<counter>()
holder.push(c)
holder.get(0).last := close * 10
plot(c.n)
plot(c.last)`;
    const def = script(src).def('c');
    const [n, last] = run(def, bars).series.map((x) => x.values);
    expect(n).toEqual(bars.map((_, i) => i + 1));
    expect(last.slice(0, 3)).toEqual([10, 20, 30]);
    expectStreamingMatches(def, randomCandles(40), 25);
  });

  it('call methods by receiver type, also as plain functions, and copy objects', () => {
    const src = `${V5}type box2
    float lo
    float hi
method width(box2 this) =>
    this.hi - this.lo
method widen(box2 this, float amount) =>
    this.hi += amount
    this
method width(array<float> xs) =>
    xs.max() - xs.min()
b = box2.new(1, close)
c = b.copy()
c.widen(10)
plot(b.width())
plot(width(c))
plot(array.from(1.0, 4.0, close).width())`;
    const [b, c, xs] = series(src, bars);
    expect(b.slice(0, 3)).toEqual([0, 1, 2]);
    expect(c.slice(0, 3)).toEqual([10, 11, 12]);
    expect(xs.slice(0, 5)).toEqual([3, 3, 3, 3, 4]);
  });

  it('read enum members and offer them as an input', () => {
    const s = script(`${V5}enum Mode
    fast = "Fast"
    slow = "Slow"
m = input.enum(Mode.slow, "Mode")
plot(m == Mode.fast ? 1 : 2)`);
    expect(s.inputs[0]).toMatchObject({ type: 'string', default: 'Slow', options: ['Fast', 'Slow'] });
    expect(run(s.def('e'), bars.slice(0, 1), { i0: 0 }).series[0].values[0]).toBe(1);
  });
});

describe('drawing objects', () => {
  const drawn = (src: string, candles = bars) => {
    const r = run(script(V5 + src).def('d'), candles);
    const d = r.drawings!;
    return { lines: d.lines.map((l) => l.shape), labels: d.labels.map((l) => l.shape), boxes: d.boxes.map((b) => b.shape) };
  };

  it('keep the newest lines, labels and boxes up to the script’s limits', () => {
    const { lines, labels, boxes } = drawn(
      'line.new(bar_index, close, bar_index + 1, close + 1, color = color.red, style = line.style_dashed, width = 2)\n' +
        'label.new(bar_index, high, str.tostring(close), style = label.style_label_up)\n' +
        'box.new(bar_index, high, bar_index + 1, low, bgcolor = color.new(color.blue, 80))\nplot(close)',
    );
    expect(lines).toHaveLength(10);
    expect(lines[9]).toMatchObject({ x1: 9, y1: 2, x2: 10, y2: 3, style: 'dashed', width: 2, xloc: 'bar' });
    expect(labels.map((l) => l.text).slice(-2)).toEqual(['1', '2']);
    expect(labels[0]).toMatchObject({ style: 'label_up', yloc: 'price' });
    expect(boxes).toHaveLength(10);
    const limited = run(script('//@version=5\nindicator("d", max_lines_count = 3)\nline.new(bar_index, close, bar_index, close)\nplot(close)').def('l'), bars);
    expect(limited.drawings!.lines.map((l) => l.shape.x1)).toEqual([7, 8, 9]);
    const boxes3 = run(script('//@version=5\nindicator("d", max_boxes_count = 3)\nbox.new(bar_index, high, bar_index, low)\nplot(close)').def('b'), bars);
    expect(boxes3.drawings!.boxes.map((x) => x.shape.left)).toEqual([7, 8, 9]);
  });

  it('fill tables cell by cell, showing the newest table at each position', () => {
    const def = script(`${V5}var t = table.new(position.bottom_left, 2, 2, bgcolor = color.black)
table.cell(t, 0, 0, "Close", text_color = color.white)
t.cell(1, 0, str.tostring(close), text_size = size.large)
if bar_index == 3
    table.merge_cells(t, 0, 1, 1, 1)
    t.cell(0, 1, "merged")
x = table.new(position.top_right, 1, 1)
x.cell(0, 0, str.tostring(bar_index))
plot(close)`).def('t');
    const r = run(def, bars.slice(0, 5));
    const tables = r.drawings!.tables.map((d) => d.shape);
    expect(tables.map((t) => t.position)).toEqual(['bottom_left', 'top_right']);
    const [main, latest] = tables;
    expect(main.cells.map((c) => c?.text ?? null)).toEqual(['Close', '5', 'merged', null]);
    expect(main.cells[1]).toMatchObject({ size: 'large', halign: 'center' });
    expect(main.merges).toEqual([{ c0: 0, r0: 1, c1: 1, r1: 1 }]);
    expect(latest.cells[0]?.text).toBe('4');
    expect(() => run(script(`${V5}t = table.new(position.top_left, 1, 1)\nt.cell(3, 0, "x")\nplot(close)`).def('o'), bars.slice(0, 2))).not.toThrow();
  });

  it('clears a whole table when given only the table, and one cell when given its column and row', () => {
    const def = script(`${V6}var t = table.new(position.top_left, 2, 1)
t.cell(0, 0, "a")
t.cell(1, 0, "b")
if bar_index == 1
    t.clear(1, 0)
if bar_index == 2
    t.clear()
plot(close)`).def('c');
    const cells = (n: number) => run(def, bars.slice(0, n)).drawings!.tables[0].shape.cells.map((c) => c?.text ?? null);
    expect(cells(2)).toEqual(['a', null]);
    expect(cells(3)).toEqual([null, null]);
  });

  it('call methods on what a value holds, evaluating the receiver once', () => {
    const { lines } = drawn(`var ls = array.new_line()
ls.push(line.new(bar_index, close, bar_index, close))
if ls.size() > 2
    ls.shift().delete()
plot(ls.size())`);
    expect(lines.map((l) => l.x1)).toEqual([8, 9]);
  });

  it('show what a preview of the forming bar drew, and take it back before the next run', () => {
    const def = script(`${V5}var lbl = label.new(0, 0, "start")
if barstate.islast
    label.set_text(lbl, "last")
    line.new(bar_index, close, bar_index, close)
plot(close)`).def('p');
    const runner = run(def, bars.slice(0, 5));
    expect(runner.drawings!.labels[0].shape.text).toBe('last');
    expect(runner.drawings!.lines).toHaveLength(1);
    runner.commit(bars[4]);
    runner.tip(bars[5]);
    expect(runner.drawings!.labels[0].shape.text).toBe('last');
    expect(runner.drawings!.lines.map((l) => l.shape.x1)).toEqual([5]);
    runner.commit(bars[5]);
    expect(runner.drawings!.labels[0].shape.text).toBe('start');
    expect(runner.drawings!.lines).toHaveLength(0);
  });
});

describe('security', () => {
  const candles = randomCandles(60);

  it('reads this chart’s own symbol and timeframe directly, and gives na for anything else', () => {
    const out = (args: string) => series(`${V5}plot(request.security(${args}, ta.sma(close, 3)))`, candles)[0];
    const sma = series(`${V5}plot(ta.sma(close, 3))`, candles)[0];
    expect(out('syminfo.tickerid, timeframe.period')).toEqual(sma);
    expect(out('syminfo.tickerid, ""')).toEqual(sma);
    expect(out('"BINANCE:ETHUSDT", timeframe.period').every(Number.isNaN)).toBe(true);
    expect(series('//@version=4\nstudy("t")\nplot(security(syminfo.tickerid, "", sma(close, 3)))', candles)[0]).toEqual(sma);
  });

  it('runs the script on a higher timeframe, showing a value once its bar has closed', () => {
    // Hourly bars from midnight UTC: hours 0–3 make the first 4h bar, which closes with hour 3.
    const closes = candles.map((c) => c.close);
    const [c4, sma4, prev4, daily, lower] = series(
      `${V5}plot(request.security(syminfo.tickerid, "240", close))
plot(request.security(syminfo.tickerid, "240", ta.sma(close, 2)))
plot(request.security(syminfo.tickerid, "240", close[1], lookahead = barmerge.lookahead_on))
plot(request.security(syminfo.tickerid, "D", close))
plot(request.security(syminfo.tickerid, "15", close))`,
      candles,
    );
    const htfClose = (k: number) => closes[4 * k + 3];
    candles.forEach((_, i) => {
      const k = Math.floor(i / 4);
      const shown = i % 4 === 3 ? k : k - 1;
      expect(c4[i]).toBe(shown >= 0 ? htfClose(shown) : NaN);
      if (shown >= 1) {
        expect(sma4[i]).toBeCloseTo((htfClose(shown) + htfClose(shown - 1)) / 2, 9);
      } else {
        expect(sma4[i]).toBeNaN();
      }
      expect(prev4[i]).toBe(k >= 1 ? htfClose(k - 1) : NaN);
      const day = Math.floor(i / 24);
      expect(daily[i]).toBe(day >= 1 ? closes[24 * day - 1] : NaN);
    });
    expect(lower.every(Number.isNaN)).toBe(true);
  });

  it('gives the same higher-timeframe values streaming as when recomputed', () => {
    const def = script(`${V5}plot(request.security(syminfo.tickerid, "240", ta.ema(close, 3)))\nplot(request.security(syminfo.tickerid, "D", high))`).def('mtf');
    expectStreamingMatches(def, candles, 30);
  });

  it('builds Heikin Ashi candles of this chart, also inside previews of the forming bar', () => {
    const src = `${V5}t = ticker.heikinashi(syminfo.tickerid)\nplot(request.security(t, "", open))\nplot(request.security(t, "", close))\nplot(request.security(t, "", high))`;
    const [open, close, high] = series(src, candles);
    let o = NaN;
    let c = NaN;
    candles.forEach((b, i) => {
      const haClose = (b.open + b.high + b.low + b.close) / 4;
      const haOpen = i === 0 ? (b.open + b.close) / 2 : (o + c) / 2;
      expect(open[i]).toBeCloseTo(haOpen, 10);
      expect(close[i]).toBeCloseTo(haClose, 10);
      expect(high[i]).toBeCloseTo(Math.max(b.high, haOpen, haClose), 10);
      [o, c] = [haOpen, haClose];
    });
    expectStreamingMatches(script(src).def('ha'), candles);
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
      { a: 2, b: 3, color: '#9c27b01a' },
      { a: 0, b: 1, color: '#2962ff33' },
    ]);
    expect(def.alerts).toEqual([{ title: 'Overbought', message: 'RSI crossed 70', seriesIndex: 4 }]);
    const r = run(def, randomCandles(200));
    expect(r.series[2].values.every((v) => v === 70)).toBe(true);
    expect(r.series[4].values.every((v) => v === 0 || v === 1)).toBe(true);
  });

  it('shades a gradient fill from one price and colour to another on every bar, an end without a colour fading out', () => {
    const def = script(`${V6}a = plot(close)
b = plot(open)
fill(a, b, close, open, close > 3 ? color.new(color.lime, 50) : color.red, color(na))
fill(a, b, 70, 30, color(na), color(na))
`).def('g');
    expect(def.fills).toEqual([
      { a: 0, b: 1, color: '#2962ff', gradient: [2, 3] },
      { a: 0, b: 1, color: '#2962ff', gradient: [4, 5] },
    ]);
    const r = run(def, closes([2, 5]));
    expect(r.series[2].values).toEqual([2, 5]);
    expect(r.series[2].colors).toEqual(['#f23645', '#00e67680']);
    expect(r.series[3].colors).toEqual(['#f2364500', '#00e67600']);
    expect(r.series[4].values).toEqual(NaN2);
  });

  it('colours bars and backgrounds bar by bar, v4 backgrounds 90% transparent by default', () => {
    const v5 = script(`${V5}barcolor(close > 2 ? #00ff00 : na)\nbgcolor(#ff0000)\nplot(close)`).def('p');
    expect([v5.barColors, v5.backgrounds]).toEqual([0, [1]]);
    const r = run(v5, bars.slice(0, 4));
    expect(r.series[0].colors).toEqual([undefined, undefined, '#00ff00', '#00ff00']);
    expect(r.series[1].colors?.[0]).toBe('#ff0000');
    const v4 = script('//@version=4\nstudy("t")\nbgcolor(color.red)\nplot(close)').def('p');
    expect(run(v4, bars.slice(0, 1)).series[0].colors?.[0]).toMatch(/^#[0-9a-f]{6}1a$/);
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

  it('draw areas and histograms from their base', () => {
    const def = script(`${V5}plot(close, style = plot.style_area, histbase = 5)\nplot(close, style = plot.style_columns)`).def('a');
    expect(seriesOf(def, {}).map((x) => [x.style, x.base])).toEqual([
      ['area', 5],
      ['histogram', undefined],
    ]);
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
      { index: 1, price: 3, position: 'above', color: '#f23645' },
      { index: 2, price: 2, position: 'below', color: '#2962ff', text: 'x' },
      { index: 3, price: 3, position: 'below', color: '#4caf50' },
      { index: 4, price: 6, position: 'above', color: '#f23645' },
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

describe('matrices', () => {
  it('store values by row and column and change shape', () => {
    const m = 'm = matrix.new<float>(2, 3, 0)\nm.set(1, 2, close)\n';
    expect(one(`${m}plot(m.get(1, 2) + m.rows() * 10 + m.columns() * 100)`).slice(0, 2)).toEqual([321, 322]);
    expect(one(`${m}m.add_row(1, array.from(1, 2, 3))\nplot(m.get(1, 1) + m.rows() * 10)`)[0]).toBe(32);
    expect(one(`${m}r = m.remove_col(2)\nplot(r.get(1) + m.columns() * 10)`)[0]).toBe(21);
    expect(one('e = matrix.new<int>()\ne.add_col(0, array.from(4, 5))\nplot(e.rows() * 10 + e.get(1, 0))')[0]).toBe(25);
    expect(one(`${m}s = 0.0\nfor row in m\n    s += row.sum()\nplot(s)`)[0]).toBe(1);
    expect(one(`${m}m.reshape(3, 2)\nplot(m.get(2, 1) + m.submatrix(1, 3, 0, 2).elements_count() * 10)`)[0]).toBe(41);
  });

  it('do linear algebra', () => {
    const a = 'a = matrix.new<float>(2, 2)\na.set(0, 0, 4), a.set(0, 1, 7), a.set(1, 0, 2), a.set(1, 1, 6)\n';
    expect(one(`${a}plot(a.det())`)[0]).toBeCloseTo(10);
    expect(one(`${a}i = a.inv()\nplot(i.get(0, 0) * 10)`)[0]).toBeCloseTo(6);
    expect(one(`${a}plot(a.pow(0).is_identity() and not a.is_identity() ? 1 : 0)`)[0]).toBe(1);
    expect(one(`${a}v = a.mult(array.from(1, 1))\nplot(v.get(0) * 100 + v.get(1))`)[0]).toBe(1108);
    expect(one(`${a}plot(a.transpose().get(0, 1) + a.trace() * 10 + a.rank() * 1000)`)[0]).toBe(2102);
    expect(one(`${a}plot(a.pow(2).get(0, 0))`)[0]).toBe(30);
    expect(one(`${a}plot(a.pinv().get(1, 1))`)[0]).toBeCloseTo(0.4);
    const sym = 's = matrix.new<float>(2, 2, 1)\ns.set(0, 0, 2), s.set(1, 1, 2)\n';
    expect(one(`${sym}e = s.eigenvalues()\nplot(e.get(0) * 10 + e.get(1))`)[0]).toBeCloseTo(31);
    expect(one(`${sym}v = s.eigenvectors()\nplot(math.abs(v.get(0, 0)))`)[0]).toBeCloseTo(Math.SQRT1_2);
  });

  it('are restored after previewing the forming bar', () => {
    const src = `${V5}var m = matrix.new<float>(1, 1, 0)\nm.set(0, 0, m.get(0, 0) + 1)\nplot(m.get(0, 0))`;
    expectStreamingMatches(script(src).def('t'), randomCandles(30, 3));
  });
});

describe('errors', () => {
  const at = (source: string) => errorsOf(source).map((e) => [e.line, e.column, e.message]);

  it('point at unsupported features', () => {
    expect(at(`${V5}x = request.dividends("AAPL")`)[0]).toEqual([3, 5, expect.stringContaining('request.dividends() isn’t supported')]);
    const r = compile(`${V5}x = request.security(syminfo.tickerid, "D", close)\nplot(x)`);
    expect(r.ok && r.script.warnings).toEqual([]);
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
    const r = compile(`${V5}f = linefill.new(na, na, color.red)\nplotcandle(open, high, low, close)\nplot(close)`);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.script.warnings.map((w) => w.line)).toEqual([3, 4]);
    }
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
      for (const c of bars.slice(0, 2)) {
        study.step(c, true);
      }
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

  it('take back an array that was pushed to and then changed in the same preview', () => {
    const src = `${V5}var xs = array.new_float()
xs.push(close)
if close > open and xs.size() > 2
    xs.set(0, high)
    xs.push(low)
if xs.size() > 50
    xs.shift()
plot(xs.avg())
plot(xs.size())
plot(xs.get(0))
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

describe('the chart symbol', () => {
  const cftc = (source: string, symbol?: string) =>
    run(script(`${V6}${source}`).def('t'), bars, undefined, { ...ctx, ...(symbol && { symbol }) }).series[0].values[0];

  it("gives a futures market's CFTC code, and na where there is none", () => {
    const code = 'plot(syminfo.cftc_code == "13874A" ? 1 : na(syminfo.cftc_code) ? 0 : -1)';
    expect(cftc(code, 'INDEX:SPX')).toBe(1);
    expect(cftc(code, 'NASDAQ:AAPL')).toBe(0);
    expect(cftc(code)).toBe(0);
  });

  it('gives a symbol without the chart type it was asked in', () => {
    expect(cftc('plot(ticker.standard(ticker.heikinashi("NASDAQ:AAPL")) == "NASDAQ:AAPL" ? 1 : 0)')).toBe(1);
  });
});
