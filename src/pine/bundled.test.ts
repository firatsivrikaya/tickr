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
    if (!result.ok) throw new Error(`${id}: ${result.errors.map((e) => `L${e.line}: ${e.message}`).join('; ')}`);
    for (const fx of [btc, doge]) {
      const study = result.script.def(`script:${id}`).create({}, ctx) as PineStudy;
      let finite = 0;
      for (const c of candlesOf(fx)) if (study.step(c, true).values.some(Number.isFinite)) finite++;
      expect(study.error).toBeNull();
      expect(finite).toBeGreaterThan(fx.rows.length / 2);
    }
  });
});
