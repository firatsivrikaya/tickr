import { describe, expect, it } from 'vitest';
import { defaultParams } from '../indicators/registry.ts';
import { StudyRunner } from '../indicators/runner.ts';
import { REALISTIC } from './fixtures/scripts.ts';
import { compile } from './index.ts';
import { ctx, randomCandles, script } from './testkit.ts';

// Generous bounds that still catch an accidental per-tick recompute or a quadratic slip; real numbers are far lower.
// CPU time, not wall time: the suite runs files in parallel, and a busy machine stretched wall time past the bounds.
declare const process: { cpuUsage(): { user: number; system: number } };
const cpu = () => {
  const { user, system } = process.cpuUsage();
  return (user + system) / 1000;
};

describe('performance on 20,000 bars', () => {
  const candles = randomCandles(20_000, 3);

  it.each(Object.entries(REALISTIC))('%s', (_, source) => {
    let t = cpu();
    expect(compile(source).ok).toBe(true);
    expect(cpu() - t).toBeLessThan(50);

    const def = script(source).def('perf');
    const runner = new StudyRunner(def, defaultParams(def), ctx);
    t = cpu();
    runner.reset(candles);
    expect(cpu() - t).toBeLessThan(1000);

    const last = candles[candles.length - 1];
    t = cpu();
    for (let k = 0; k < 1000; k++) {
      runner.tip({ ...last, close: last.close + k * 0.01 });
    }
    expect((cpu() - t) / 1000).toBeLessThan(0.5);
  });
});
