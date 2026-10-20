import { describe, expect, it } from 'vitest';
import btc from '../indicators/fixtures/btcusdt-1h.json';
import doge from '../indicators/fixtures/dogeusdt-1d.json';
import { BUNDLED_SCRIPTS } from './bundled';
import { compile, type PineStudy } from './index';
import { ctx } from './testkit';

const candlesOf = (fx: typeof btc) => fx.rows.map(([time, open, high, low, close, volume]) => ({ time, open, high, low, close, volume }));

describe.each(BUNDLED_SCRIPTS)('bundled script $id', ({ id, source }) => {
  it('credits its author and links the original', () => {
    const [byLine, link] = source.split('\n');
    expect(byLine).toMatch(/^\/\/ .+ by .+, published as an open-source script on TradingView:$/);
    expect(link).toMatch(/^\/\/ https:\/\/www\.tradingview\.com\/script\/\w+/);
  });

  it('compiles and runs through both fixtures without a runtime error', () => {
    const result = compile(source);
    if (!result.ok) {
      throw new Error(`${id}: ${result.errors.map((e) => `L${e.line}: ${e.message}`).join('; ')}`);
    }
    for (const fx of [btc, doge]) {
      const candles = candlesOf(fx);
      const study = result.script.def(`script:${id}`).create({}, ctx) as PineStudy;
      let finite = 0;
      for (const c of candles.slice(0, -1)) {
        if (study.step(c, true).values.some(Number.isFinite)) {
          finite++;
        }
      }
      study.step(candles[candles.length - 1], false);
      const d = study.drawings!();
      expect(study.error).toBeNull();
      // Some scripts plot values, others only draw lines, labels or boxes, often just on the last bar.
      expect(finite > fx.rows.length / 2 || d.lines.length + d.labels.length + d.boxes.length > 0).toBe(true);
    }
  });
});
