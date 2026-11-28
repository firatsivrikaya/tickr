import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import btc from '../indicators/fixtures/btcusdt-1h.json';
import { defaultParams, indicatorById, seriesOf, type IndicatorDef } from '../indicators/registry.ts';
import { REALISTIC, RIBBON, RSI_DIVERGENCE, SQUEEZE, TREND_SIGNALS, VWAP_BANDS } from './fixtures/scripts.ts';
import { compile } from './index.ts';
import { expectStreamingMatches, randomCandles, run, script, series } from './testkit.ts';
import { fixtureCandles } from '../indicators/fixtures/candles';

const candles: Candle[] = fixtureCandles(btc);
const close = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b), 1e-12);

describe('realistic scripts', () => {
  it.each(Object.entries(REALISTIC))('%s compiles cleanly and streams like a full recompute', (_, source) => {
    const r = compile(source);
    expect(r.ok && r.script.warnings).toEqual([]);
    const def = script(source).def('s');
    expectStreamingMatches(def, candles);
    expectStreamingMatches(def, randomCandles(400, 7));
  });

  it('EMA ribbon: lines are EMAs coloured by slope, with crossings marked', () => {
    const def = script(RIBBON).def('ribbon');
    expect(def.inputs.filter((i) => !i.style).map((i) => i.value)).toEqual([8, 6, 0]);
    expect(def.fills).toEqual([{ a: 0, b: 5, color: '#4caf5026', colorBelow: '#f2364526' }]);
    const r = run(def, candles);
    const ema20 = series('//@version=5\nindicator("e")\nplot(ta.ema(close, 20))', candles)[0];
    r.series[2].values.forEach((v, i) => expect(Object.is(v, ema20[i]) || close(v, ema20[i])).toBe(true));
    const e1 = r.series[0];
    for (let i = 10; i < 30; i++) {
      expect(e1.colors?.[i]).toBe(e1.values[i] >= e1.values[i - 1] ? '#4caf50cc' : '#f23645cc');
    }
    expect(r.markers.length).toBeGreaterThan(0);
    for (const m of r.markers) {
      const [fast, slow] = [r.series[0].values, r.series[5].values];
      const up = fast[m.index] > slow[m.index] && fast[m.index - 1] <= slow[m.index - 1];
      expect(m.position).toBe(up ? 'below' : 'above');
    }
  });

  it('Squeeze momentum: momentum columns and squeeze dots on the zero line', () => {
    const def = script(SQUEEZE).def('squeeze');
    expect(seriesOf(def, {}).map((s) => [s.label, s.style ?? 'line'])).toEqual([
      ['Momentum', 'histogram'],
      ['Squeeze', 'dots'],
      ['Squeeze on', 'line'],
      ['Squeeze off', 'line'],
    ]);
    expect(def.levels).toEqual([0]);
    const r = run(def, candles);
    const momentum = r.series[0].values;
    expect(momentum.slice(40).every(Number.isFinite)).toBe(true);
    expect(r.series[1].values.every((v) => v === 0)).toBe(true);
    const states = new Set(r.series[1].colors);
    expect(states.size).toBe(2);
    expect(r.series[2].values.some((v) => v === 1)).toBe(true);
  });

  it('RSI divergence: markers sit on confirmed RSI pivots, drawn back on the pivot bar', () => {
    const def = script(RSI_DIVERGENCE).def('div');
    expect(def.levels).toBeUndefined();
    const r = run(def, candles);
    const rsi = r.series[0].values;
    expect(r.series[1].values.every((v) => v === 70)).toBe(true);
    expect(r.markers.length).toBeGreaterThan(0);
    for (const m of r.markers) {
      expect(m.price).toBe(rsi[m.index]);
      const window = rsi.slice(m.index - 5, m.index + 6);
      if (m.text === 'Bull') {
        expect(Math.min(...window)).toBe(m.price);
      } else {
        expect(Math.max(...window)).toBe(m.price);
      }
    }
  });

  it('VWAP bands: the hand-rolled session VWAP agrees with ta.vwap', () => {
    const def = script(VWAP_BANDS).def('vwap');
    const r = run(def, candles);
    const [vw, upper1] = [r.series[0].values, r.series[1].values];
    const [ref, refUp] = [r.series[5].values, r.series[6].values];
    expect(r.series[5].hidden).toBe(true);
    for (let i = 0; i < candles.length; i++) {
      expect(close(vw[i], ref[i])).toBe(true);
      expect(Math.abs(upper1[i] - refUp[i])).toBeLessThan(1e-6 * vw[i]);
    }
  });

  it('Trend signals: matches the built-in SuperTrend and averages the last signal prices', () => {
    const def = script(TREND_SIGNALS).def('signals');
    const r = run(def, candles);
    const builtin = indicatorById('supertrend') as IndicatorDef;
    const reference = run(builtin, candles, { ...defaultParams(builtin), labels: 1 });
    expect(r.series[0].values).toEqual(reference.series[0].values);
    expect(r.series[1].values).toEqual(reference.series[1].values);

    const flips = r.markers.filter((m) => m.text === 'Buy' || m.text === 'Sell');
    expect(flips.map((m) => m.text)).toEqual(reference.markers.map((m) => m.text));
    const prices: number[] = [];
    let next = 0;
    for (let i = 0; i < candles.length; i++) {
      if (flips[next]?.index === i) {
        prices.push(candles[i].close);
        if (prices.length > 5) {
          prices.shift();
        }
        next++;
      }
      const expected = prices.length ? prices.reduce((a, b) => a + b, 0) / prices.length : NaN;
      const got = r.series[2].values[i];
      expect(Number.isNaN(expected) ? Number.isNaN(got) : close(got, expected)).toBe(true);
    }
    expect(def.alerts?.map((a) => a.title)).toEqual(['Buy', 'Sell']);
  });
});
