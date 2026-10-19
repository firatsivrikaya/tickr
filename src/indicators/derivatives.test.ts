import { describe, expect, it } from 'vitest';
import type { Candle, DerivativePoint } from '../data/types';
import { defaultParams, indicatorById, type ComputeContext } from './registry';
import { StudyRunner } from './runner';

const HOUR = 3_600_000;
const bar = (i: number): Candle => ({ time: i * HOUR, open: 1, high: 1, low: 1, close: 1, volume: 1 });

function run(id: string, points: DerivativePoint[], bars: number) {
  const def = indicatorById(id)!;
  const ctx: ComputeContext = { intervalMs: HOUR, sessionOf: () => 0, derivatives: () => points };
  const runner = new StudyRunner(def, defaultParams(def), ctx);
  runner.reset(Array.from({ length: bars }, (_, i) => bar(i)));
  return runner;
}

describe('derivative indicators', () => {
  it('show on each bar the latest point published by its close', () => {
    const runner = run('openInterest', [{ time: HOUR, value: 10 }, { time: 2 * HOUR, value: 12 }, { time: 4 * HOUR, value: 9 }], 6);
    expect(runner.series[0].values).toEqual([10, 12, 12, 9, 9, 9]);
  });

  it('hold funding between settlements and colour it by sign', () => {
    const runner = run('funding', [{ time: 2 * HOUR, value: 0.01 }, { time: 5 * HOUR, value: -0.02 }], 6);
    expect(runner.series[0].values).toEqual([NaN, 0.01, 0.01, 0.01, -0.02, -0.02]);
    expect(runner.series[0].colors?.[1]).not.toBe(runner.series[0].colors?.[4]);
  });

  it('preview the forming bar without moving past it', () => {
    const points = [{ time: HOUR, value: 1 }, { time: 3 * HOUR, value: 2 }];
    const runner = run('longShort', points, 2);
    expect(runner.series[0].values).toEqual([1, 1]);
    points.push({ time: 2 * HOUR, value: 5 });
    points.sort((a, b) => a.time - b.time);
    runner.tip(bar(1));
    runner.tip(bar(1));
    expect(runner.series[0].values[1]).toBe(5);
  });

  it('stay empty where the symbol has no futures market', () => {
    expect(run('funding', [], 3).series[0].values).toEqual([NaN, NaN, NaN]);
    const def = indicatorById('funding')!;
    const runner = new StudyRunner(def, {}, { intervalMs: HOUR, sessionOf: () => 0 });
    runner.reset([bar(0)]);
    expect(runner.series[0].values).toEqual([NaN]);
  });
});
