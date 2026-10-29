import { describe, expect, it } from 'vitest';
import { seriesOf } from '../indicators/registry.ts';
import { closes, errorsOf, script, series } from './testkit.ts';

const V5 = '//@version=5\nindicator("t")\n';
const bars = closes([1, 2, 3]);
const first = (body: string) => series(V5 + body, bars).map((s) => s[0]);
const position = (source: string) => errorsOf(source).map((e) => [e.line, e.column]);

describe('reading source', () => {
  it('reads numbers, strings with escapes, colours and trailing comments', () => {
    expect(first('plot(1.5e2 + .5) // note')).toEqual([150.5]);
    expect(first('plot(str.length("a\\"b" + \'c\'))')).toEqual([4]);
    expect(seriesOf(script(V5 + 'plot(close, color = #FF00aa80)').def('c'), {})[0].color).toBe('#ff00aa80');
  });

  it('reads a triple-quoted string over several lines as one, keeping later line numbers', () => {
    expect(first("t = '''one,\n     two\\nthree'''\nplot(str.length(t))")).toEqual(['one,two\nthree'.length]);
    expect(position(`${V5}t = '''one,\n     two'''\nx = foo`)).toEqual([[5, 5]]);
  });

  it('reads a quoted string wrapped onto lines indented as wrapped, and reports one left open on its own line', () => {
    expect(first('t = "one,\n     two\\nthree"\nplot(str.length(t))')).toEqual(['one,two\nthree'.length]);
    expect(position(`${V5}t = "one,\n     two"\nx = foo`)).toEqual([[5, 5]]);
    expect(position(`${V5}t = "one\nplot(close, "c")`)).toEqual([[3, 5]]);
    expect(first(`x = 1 // it's\nplot(str.length("a'b") + x)`)).toEqual([4]);
  });

  it('joins wrapped lines', () => {
    expect(first('x = close +\n  10\nplot(x)')).toEqual([11]);
    expect(first('x = math.max(close,\n 10)\nplot(x)')).toEqual([10]);
    expect(first('x = close > 0\n     and close < 0\nplot(x ? 1 : 0)')).toEqual([0]);
    expect(first('x = close > 0\n  ? 1\n  : 2\nplot(x)')).toEqual([1]);
  });

  it('respects operator precedence', () => {
    expect(first('plot(2 + 3 * 4)')).toEqual([14]);
    expect(first('plot(10 - 4 - 3)')).toEqual([3]);
    expect(first('plot(true or false and false ? 1 : 0)')).toEqual([1]);
    expect(first('plot(not false and false ? 1 : 0)')).toEqual([0]);
    expect(first('plot(1 + 2 > 2 ? 1 : 0)')).toEqual([1]);
    expect(first('plot(close > 0 ? 1 : 2 + 10)')).toEqual([1]);
  });

  it('runs typed arrays, default parameters and stepped loops', () => {
    const [total, avg] = series(
      `${V5}var float total = 0.0
float[] xs = array.new<float>()
xs.push(close)
add(x, y = 1) => x + y
avg(src, n) =>
    acc = 0.0
    for i = 0 to n - 1 by 1
        acc += src[i]
    acc / n
total += add(close) + add(xs.size(), 0)
plot(total)
plot(avg(close, 2))`,
      bars,
    );
    expect(total).toEqual([3, 7, 12]);
    expect(avg).toEqual([NaN, 1.5, 2.5]);
  });
});

describe('syntax errors', () => {
  it('report the line and column of bad characters and malformed code', () => {
    expect(position('x = 1\ny = @')).toEqual([[2, 5]]);
    expect(position(`${V5}x = (1 + 2\ny = 3`)[0][0]).toBe(4);
    expect(position(`${V5}x = 1\ny = * 2`)).toEqual([[4, 5]]);
    expect(position(`${V5}x = 1\n        y = 2`)[0][0]).toBe(4);
  });

  it('reject malformed declarations', () => {
    expect(position('//@version=5\nimport lib as x')).toEqual([[2, 12]]);
    expect(position('//@version=5\ntype Point\nfloat x = 1')).toEqual([[3, 1]]);
  });
});
