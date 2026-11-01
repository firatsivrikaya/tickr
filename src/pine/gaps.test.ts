import { describe, expect, it } from 'vitest';
import { expectStreamingMatches, randomCandles, script, series } from './testkit';

const HOUR = 3_600_000;
const hourly = (n: number) => randomCandles(n, 3).map((c, i) => ({ ...c, time: Date.UTC(2026, 0, 5) + i * HOUR }));
const plot = (body: string, n = 30) => series(`//@version=5\nindicator("t")\n${body}`, hourly(n))[0];
const finite = (values: number[]) => values.filter(Number.isFinite).length;

describe('a gap in the source', () => {
  it.each([
    ['ta.sma', 'ta.sma(x, 3)'],
    ['ta.ema', 'ta.ema(x, 3)'],
    ['ta.rma', 'ta.rma(x, 3)'],
    ['ta.wma', 'ta.wma(x, 3)'],
    ['ta.stdev', 'ta.stdev(x, 3)'],
    ['ta.rsi', 'ta.rsi(x, 3)'],
    ['math.sum', 'math.sum(x, 3)'],
  ])('leaves %s running after it', (_, call) => {
    const values = plot(`x = bar_index == 10 ? na : close\nplot(${call})`);
    expect(finite(values.slice(11))).toBe(values.length - 11);
  });

  it('averages the last values there were, leaving the gap out', () => {
    const closes = hourly(30).map((c) => c.close);
    const values = plot('x = bar_index == 10 ? na : close\nplot(ta.sma(x, 3))');
    expect(values[11]).toBeCloseTo((closes[8] + closes[9] + closes[11]) / 3, 9);
    expect(values[13]).toBeCloseTo((closes[11] + closes[12] + closes[13]) / 3, 9);
  });

  it('keeps ta.highest correct across it', () => {
    const values = plot('x = bar_index == 3 ? na : bar_index == 2 ? 50.0 : bar_index == 4 ? 100.0 : 1.0\nplot(ta.highest(x, 4))', 9);
    expect(values.slice(4, 8)).toEqual([100, 100, 100, 100]);
  });
});

describe('a length that changes from bar to bar', () => {
  const closes = hourly(30).map((c) => c.close);

  it('averages over the last n bars whatever n was before', () => {
    const values = plot('n = bar_index % 2 + 3\nplot(ta.sma(close, n))');
    const at = (i: number, n: number) => closes.slice(i - n + 1, i + 1).reduce((a, b) => a + b, 0) / n;
    expect(values[20]).toBeCloseTo(at(20, 3), 9);
    expect(values[21]).toBeCloseTo(at(21, 4), 9);
  });

  it('takes the highest of the last n bars', () => {
    const values = plot('n = bar_index % 2 + 3\nplot(ta.highest(close, n))');
    expect(values[21]).toBeCloseTo(Math.max(...closes.slice(18, 22)), 9);
  });
});

describe('timeframes', () => {
  const fires = (values: number[]) => values.flatMap((v, i) => (v === 1 ? [i] : []));

  it('timeframe.change follows the timeframe it was given', () => {
    const script = (tf: string) => plot(`plot(timeframe.change("${tf}") ? 1 : 0)`, 24 * 15);
    expect(fires(script('240')).slice(0, 4)).toEqual([0, 4, 8, 12]);
    expect(fires(script('D')).slice(1, 3)).toEqual([24, 48]);
    expect(fires(script('W'))).toEqual([0, 24 * 7, 24 * 14]);
  });

  it('timeframe.change with no timeframe fires on every chart bar', () => {
    expect(fires(plot('plot(timeframe.change("") ? 1 : 0)', 6))).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('time() gives when the day’s first bar opened, not midnight in UTC', () => {
    const session = randomCandles(14, 3).map((c, i) => ({ ...c, time: Date.UTC(2026, 0, 5, 14, 30) + (i % 7) * HOUR + Math.floor(i / 7) * 24 * HOUR }));
    const [values] = series('//@version=5\nindicator("t")\nplot(time("D"))', session);
    expect(values[3]).toBe(session[0].time);
    expect(values[10]).toBe(session[7].time);
  });

  it('keeps a live value on a series length equal to a reload, when a preview changes the length', () => {
    const def = script('//@version=5\nindicator("t")\nn = close >= open ? 10 : 9\nplot(ta.rsi(close, n))').def('t');
    expectStreamingMatches(def, randomCandles(300, 3));
  });

  it('gives the same answer when a loop asks twice on a bar', () => {
    const once = plot('plot(ta.rsi(close, 14))', 300);
    const twice = plot('v = 0.0\nfor i = 0 to 1\n    v := ta.rsi(close, 14)\nplot(v)', 300);
    expect(twice).toEqual(once);
  });

  it('time() gives the bar of the timeframe it was asked for', () => {
    const values = plot('plot(ta.change(time("D")) != 0 ? 1 : 0)', 24 * 3);
    expect(fires(values).filter((i) => i > 0)).toEqual([24, 48]);
  });
});
