import { describe, expect, it } from 'vitest';
import { utcDay } from '../data/sessions';
import { intervalMs } from '../data/intervals';
import type { Candle } from '../data/types';
import btcCandles from './fixtures/btcusdt-1h.json';
import btcReference from './fixtures/reference-btcusdt-1h.json';
import dogeCandles from './fixtures/dogeusdt-1d.json';
import dogeReference from './fixtures/reference-dogeusdt-1d.json';
import { bundledDefs } from '../pine/testkit';
import { volumeProfile } from './profile';
import { INDICATORS, defaultParams, fromOutside } from './registry';
import { StudyRunner } from './runner';
import { fixtureCandles } from './fixtures/candles';

interface Reference {
  sources: Record<string, string>;
  series: Record<string, ({ index: number[]; values: (number | null)[] } | null)[]>;
  markers: Record<string, [number, string, string][]>;
  // Lines an indicator draws, as [x1, y1, x2, y2] in bars and prices.
  lines: Record<string, [number, number, number, number][]>;
  profiles: Record<string, { rows: number; valueArea: number; low: number; step: number; up: number[]; down: number[]; poc: number; valueLow: number; valueHigh: number }>;
}

const datasets = [
  { name: 'BTCUSDT 1h', candles: btcCandles, reference: btcReference as unknown as Reference },
  { name: 'DOGEUSDT 1d', candles: dogeCandles, reference: dogeReference as unknown as Reference },
];

function closeEnough(ours: number, ref: number, scale: number) {
  return Math.abs(ours - ref) <= 1e-8 * Math.max(Math.abs(ours), Math.abs(ref), 1e-6 * scale, 1e-12);
}

const bundled = bundledDefs();

describe.each(datasets)('indicators match TA-Lib and reference formulas on $name', ({ candles: fx, reference }) => {
  const candles: Candle[] = fixtureCandles(fx);
  const ctx = { intervalMs: intervalMs(fx.interval), sessionOf: utcDay };

  // Derivative and fundamental indicators show data fetched from elsewhere rather than a formula over candles;
  // derivatives.test.ts and fundamentals.test.ts check how they line it up with bars.
  const computed = INDICATORS.filter((d) => !fromOutside(d));
  it.each([...computed, ...bundled].map((d) => [d.id, d] as const))('%s', (id, def) => {
    // A bundled script is its author's code; a reference is required for built-ins and checked for scripts that have one.
    if (!bundled.includes(def)) {
      expect(reference.sources[id], `no reference for ${id}; add it to scripts/reference/generate.py`).toBeDefined();
    }
    const expectedProfile = reference.profiles[id];
    if (def.profile) {
      // A session profile is checked on the fixture's first session, a UTC day.
      const end = def.sessions ? candles.findIndex((c) => utcDay(c.time) !== utcDay(candles[0].time)) - 1 : candles.length - 1;
      const p = volumeProfile(candles, 0, end < 0 ? candles.length - 1 : end, expectedProfile.rows, expectedProfile.valueArea)!;
      const scale = Math.max(...expectedProfile.up, ...expectedProfile.down);
      for (const key of ['up', 'down'] as const) {
        p[key].forEach((v, r) => expect(closeEnough(v, expectedProfile[key][r], scale), `${key} row ${r}`).toBe(true));
      }
      expect([p.poc, p.valueLow, p.valueHigh]).toEqual([expectedProfile.poc, expectedProfile.valueLow, expectedProfile.valueHigh]);
      expect(closeEnough(p.low, expectedProfile.low, p.low) && closeEnough(p.step, expectedProfile.step, p.step)).toBe(true);
      return;
    }
    const runner = new StudyRunner(def, defaultParams(def), ctx);
    runner.reset(candles);

    (reference.series[id] ?? []).forEach((ref, k) => {
      if (!ref) {
        return;
      }
      const finite = ref.values.filter((v): v is number => v !== null);
      const scale = Math.max(...finite.map(Math.abs));
      ref.index.forEach((i, n) => {
        const expected = ref.values[n];
        if (expected === null) {
          return;
        }
        const actual = runner.series[k].values[i];
        expect(closeEnough(actual, expected, scale), `${id} ${runner.series[k].label} at bar ${i}: ${actual} vs ${expected}`).toBe(true);
      });
    });

    const lines = reference.lines[id];
    if (lines) {
      const ours = (runner.drawings?.lines ?? []).map(({ shape: s }) => [s.x1, s.y1, s.x2, s.y2]);
      expect(ours).toHaveLength(lines.length);
      ours.forEach((l, n) => l.forEach((v, k) => expect(closeEnough(v, lines[n][k], Math.abs(lines[n][k])), `${id} line ${n}`).toBe(true)));
    }

    const markers = reference.markers[id];
    if (markers) {
      const ours = [...runner.markers, ...runner.tipMarkers].map((m) => [m.index, m.position, m.text ?? '']);
      expect(ours.sort()).toEqual([...markers].sort());
    }
  });
});
