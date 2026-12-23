import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { ema, rma, rsi, sma } from './math';
import { defaultParams, INDICATORS, indicatorById, paramsOf, seriesOf, type Params } from './registry';

const candles: Candle[] = Array.from({ length: 80 }, (_, i) => {
  const close = 100 + 10 * Math.sin(i / 5) + i / 4;
  return { time: i * 3_600_000, open: close - 1, high: close + 2, low: close - 3, close, volume: 10 + (i % 7) };
});
const ctx = { intervalMs: 3_600_000, sessionOf: () => 0 };

function run(id: string, params: Partial<Params>) {
  const def = indicatorById(id)!;
  const p = { ...defaultParams(def), ...params } as Params;
  const study = def.create(p, ctx);
  const out = candles.map((c) => [...study.step(c, true).values]);
  return { out, series: seriesOf(def, p), label: def.label(p), def };
}
const column = (rows: number[][], k: number) => rows.map((r) => r[k]);
const near = (a: number[], b: number[]) => a.forEach((v, i) => (Number.isNaN(b[i]) ? expect(v).toBeNaN() : expect(v).toBeCloseTo(b[i], 9)));

describe('settings shared by built-in indicators', () => {
  it('gives every setting a name of its own', () => {
    for (const def of INDICATORS) {
      const keys = def.inputs.map((i) => i.key);
      expect(new Set(keys).size, def.id).toBe(keys.length);
    }
  });

  it('draws the Ichimoku cloud ahead of the price and its lagging line behind, also where 0 was saved', () => {
    const def = indicatorById('ichimoku')!;
    for (const saved of [{}, { shift: 0 }] as Params[]) {
      expect(seriesOf(def, paramsOf(def, saved)).map((s) => s.offset)).toEqual([undefined, undefined, -25, 25, 25]);
    }
    expect(seriesOf(def, paramsOf(def, { shift: 10 }))[3].offset).toBe(9);
  });

  it('reads another price as the source', () => {
    const { out, label } = run('sma', { length: 5, source: 2 });
    near(column(out, 0), sma(candles.map((c) => c.high), 5));
    expect(label).toBe('SMA 5 High');
    const hl2 = run('rsi', { source: 4 }).out;
    near(column(hl2, 0), rsi(candles.map((c) => (c.high + c.low) / 2), 14));
  });

  it('keeps CCI on HLC3 by default, as before', () => {
    const def = indicatorById('cci')!;
    expect(defaultParams(def).source).toBe(5);
    expect(def.label(defaultParams(def))).toBe('CCI 20');
  });

  it('adds a smoothing line, with Bollinger Bands around it when asked', () => {
    const base = column(run('rsi', { maType: 0 }).out, 0);
    const smoothed = run('rsi', { maType: 3, maLength: 9 });
    expect(smoothed.series.map((s) => s.label)).toEqual(['RSI', 'Smoothing']);
    near(column(smoothed.out, 1), ema(base, 9));
    const banded = run('rsi', { maType: 2, maLength: 10, maMult: 2 });
    expect(banded.series.map((s) => s.label)).toEqual(['RSI', 'Smoothing', 'Upper band', 'Lower band']);
    const mid = sma(base, 10);
    near(column(banded.out, 1), mid);
    const width = column(banded.out, 2).map((u, i) => u - mid[i]);
    near(column(banded.out, 3), mid.map((m, i) => m - width[i]));
    expect(run('rsi', {}).series.map((s) => s.label)).toEqual(['RSI', 'Smoothing']);
    expect(run('rsi', { maType: 0 }).series).toHaveLength(1);
  });

  it('shifts every line by the offset', () => {
    expect(run('bb', { shift: 3 }).series.map((s) => s.offset)).toEqual([3, 3, 3]);
    expect(run('bb', {}).series.every((s) => !s.offset)).toBe(true);
    expect(indicatorById('alma')!.inputs.filter((i) => i.key === 'shift' || i.key === 'offset')).toHaveLength(2);
  });

  it('lets MACD use simple averages and Bollinger Bands another basis', () => {
    const closes = candles.map((c) => c.close);
    const macd = run('macd', { oscType: 1, signalType: 1 }).out;
    const line = sma(closes, 12).map((f, i) => f - sma(closes, 26)[i]);
    near(column(macd, 1), line);
    near(column(macd, 2), sma(line, 9));
    near(column(run('bb', { basis: 2 }).out, 1), rma(closes, 20));
  });

  it('previews a forming bar without changing what comes after', () => {
    const def = indicatorById('rsi')!;
    const p = { ...defaultParams(def), maType: 2, source: 6 } as Params;
    const a = def.create(p, ctx);
    const b = def.create(p, ctx);
    for (const c of candles.slice(0, -1)) {
      a.step(c, true);
      b.step({ ...c, close: c.close + 5 }, false);
      b.step(c, true);
    }
    const last = candles[candles.length - 1];
    expect(b.step(last, true).values).toEqual(a.step(last, true).values);
  });
});
