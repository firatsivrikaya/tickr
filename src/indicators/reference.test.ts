import { describe, expect, it } from 'vitest';
import { utcDay } from '../data/sessions';
import { INTERVAL_MS, type Candle, type Interval } from '../data/types';
import btcCandles from './fixtures/btcusdt-1h.json';
import btcReference from './fixtures/reference-btcusdt-1h.json';
import dogeCandles from './fixtures/dogeusdt-1d.json';
import dogeReference from './fixtures/reference-dogeusdt-1d.json';
import { INDICATORS, defaultParams } from './registry';
import { StudyRunner } from './runner';

interface Reference {
  sources: Record<string, string>;
  series: Record<string, ({ index: number[]; values: (number | null)[] } | null)[]>;
  markers: Record<string, [number, string, string][]>;
}

const datasets = [
  { name: 'BTCUSDT 1h', candles: btcCandles, reference: btcReference as unknown as Reference },
  { name: 'DOGEUSDT 1d', candles: dogeCandles, reference: dogeReference as unknown as Reference },
];

function closeEnough(ours: number, ref: number, scale: number) {
  return Math.abs(ours - ref) <= 1e-8 * Math.max(Math.abs(ours), Math.abs(ref), 1e-6 * scale, 1e-12);
}

describe.each(datasets)('indicators match TA-Lib and reference formulas on $name', ({ candles: fx, reference }) => {
  const candles: Candle[] = fx.rows.map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }));
  const ctx = { intervalMs: INTERVAL_MS[fx.interval as Interval], sessionOf: utcDay };

  it.each(INDICATORS.map((d) => [d.id, d] as const))('%s', (id, def) => {
    expect(reference.sources[id], `no reference for ${id}; add it to scripts/reference/generate.py`).toBeDefined();
    const runner = new StudyRunner(def, defaultParams(def), ctx);
    runner.reset(candles);

    (reference.series[id] ?? []).forEach((ref, k) => {
      if (!ref) return;
      const finite = ref.values.filter((v): v is number => v !== null);
      const scale = Math.max(...finite.map(Math.abs));
      ref.index.forEach((i, n) => {
        const expected = ref.values[n];
        if (expected === null) return;
        const actual = runner.series[k].values[i];
        expect(closeEnough(actual, expected, scale), `${id} ${runner.series[k].label} at bar ${i}: ${actual} vs ${expected}`).toBe(true);
      });
    });

    const markers = reference.markers[id];
    if (markers) {
      const ours = [...runner.markers, ...runner.tipMarkers].map((m) => [m.index, m.position, m.text ?? '']);
      expect(ours.sort()).toEqual([...markers].sort());
    }
  });
});
