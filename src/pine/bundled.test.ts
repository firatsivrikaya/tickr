import { describe, expect, it } from 'vitest';
import btc from '../indicators/fixtures/btcusdt-1h.json';
import doge from '../indicators/fixtures/dogeusdt-1d.json';
import { BUNDLED_SCRIPTS } from './bundled';
import { compile, type PineStudy } from './index';
import { ctx } from './testkit';
import { fixtureCandles } from '../indicators/fixtures/candles';

// Scripts that draw only on short timeframes (ICT Killzones hides at 30m and above) run on the fixtures' bars spaced
// 15 minutes apart.
const INTRADAY = new Set(['ictkillzones']);
const QUARTER = 15 * 60_000;
// The CFTC's reports exist only for futures markets, so those scripts run on a chart that has one.
const chart = (id: string) => (id.startsWith('cot-') ? { ...ctx, symbol: 'INDEX:SPX' } : ctx);

describe.each(BUNDLED_SCRIPTS)('bundled script $id', ({ id, source }) => {
  it('credits its author and links the original', () => {
    const [byLine, link] = source.split('\n');
    expect(byLine).toMatch(/^\/\/ .+ by .+, published as an open-source script on TradingView:$/);
    expect(link).toMatch(/^\/\/ https:\/\/www\.tradingview\.com\/script\/\w+/);
  });

  it('compiles and runs through both fixtures, standing in for any other series it reads, without a runtime error', () => {
    const result = compile(source);
    if (!result.ok) {
      throw new Error(`${id}: ${result.errors.map((e) => `L${e.line}: ${e.message}`).join('; ')}`);
    }
    for (const fx of [btc, doge]) {
      const intraday = INTRADAY.has(id);
      const loaded = fixtureCandles(fx);
      const candles = intraday ? loaded.map((c, i) => ({ ...c, time: loaded[0].time + i * QUARTER })) : loaded;
      const given = { ...chart(id), intrabars: () => candles };
      const study = result.script.def(`script:${id}`).create({}, intraday ? { ...given, intervalMs: QUARTER } : given) as PineStudy;
      let finite = 0;
      for (const c of candles.slice(0, -1)) {
        if (study.step(c, true).values.some(Number.isFinite)) {
          finite++;
        }
      }
      study.step(candles[candles.length - 1], false);
      const d = study.drawings!();
      expect(study.error).toBeNull();
      const trades = study.strategy?.().trades.length ?? 0;
      // Some scripts plot values, others only draw lines, labels or boxes, often just on the last bar, and a strategy
      // may show nothing but its trades.
      const drawn = d.lines.length + d.labels.length + d.boxes.length > 0;
      expect(finite > fx.rows.length / 2 || drawn || trades > 0).toBe(true);
    }
  }, 20_000);

  // A new listing or a long interval has few bars, and what a script draws on the last bar may find few of anything.
  it('runs on a short history without a runtime error', () => {
    const result = compile(source);
    if (!result.ok) {
      throw new Error(id);
    }
    const intraday = INTRADAY.has(id);
    const loaded = fixtureCandles(btc);
    const candles = intraday ? loaded.map((c, i) => ({ ...c, time: loaded[0].time + i * QUARTER })) : loaded;
    for (const n of [2, 10, 30, 100]) {
      const study = result.script.def(`script:${id}`).create({}, intraday ? { ...ctx, intervalMs: QUARTER } : chart(id)) as PineStudy;
      for (const c of candles.slice(0, n - 1)) {
        study.step(c, true);
      }
      study.step(candles[n - 1], false);
      expect(study.error?.message ?? null, `${n} bars`).toBeNull();
    }
  });
});
