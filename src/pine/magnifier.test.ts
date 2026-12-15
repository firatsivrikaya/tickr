import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { utcDay } from '../data/sessions';
import { BINANCE_INTERVALS } from '../data/binance';
import { baseInterval } from '../data/intervals';
import { MAGNIFIER } from '../indicators/intrabars';
import { magnifierInterval } from '../indicators/magnifier';
import { defaultParams } from '../indicators/registry';
import { TIMEFRAMES } from '../../shared/stocks';
import { run, script } from './testkit';

const H = 3_600_000;
const Q = H / 4;
const bar = (time: number, open: number, high: number, low: number, close: number): Candle => ({ time, open, high, low, close, volume: 1 });

// Hour 1 falls to 94 in its first half hour and reaches 110 only in its last quarter. Its open is nearer the high
// (110 - 103 < 103 - 94), so the bar alone is read as going up first.
const hours = [bar(0, 103, 104, 102, 103), bar(H, 103, 110, 94, 108), bar(2 * H, 108, 109, 107, 108), bar(3 * H, 108, 109, 107, 108)];
const quarters = [
  ...[0, 1, 2, 3].map((k) => bar(k * Q, 103, k ? 103 : 104, k ? 103 : 102, 103)),
  bar(H, 103, 104, 100, 100),
  bar(H + Q, 100, 100, 94, 96),
  bar(H + 2 * Q, 96, 102, 96, 102),
  bar(H + 3 * Q, 102, 110, 102, 108),
];
const BRACKET = `if bar_index == 0
    strategy.entry("L", strategy.long)
    strategy.exit("x", "L", limit = 109, stop = 95)
plot(close)`;
const S = (settings = '') => `//@version=5\nstrategy("s"${settings})\n`;

function backtest(source: string, intrabars: Candle[] | null, candles = hours, on?: boolean) {
  const def = script(source).def('s');
  const input = def.inputs.find((i) => i.label.startsWith('Bar magnifier'))!;
  const ctx = { intervalMs: H, sessionOf: utcDay, intrabars: (key: string) => (key === MAGNIFIER ? intrabars : null) };
  const params = on === undefined ? defaultParams(def) : { ...defaultParams(def), [input.key]: on ? 1 : 0 };
  const runner = run(def, candles, params, ctx);
  return { runner, report: runner.strategy!, input };
}

describe('the bar magnifier', () => {
  it('fills whichever of a stop and a target the smaller bars reached first, where the bar alone says the other', () => {
    expect(backtest(S() + BRACKET, quarters).report.trades[0]).toMatchObject({ entryPrice: 103, exitPrice: 109, profit: 6 });
    const { report, runner } = backtest(S(', use_bar_magnifier = true') + BRACKET, quarters);
    expect(report.trades[0]).toMatchObject({ entryPrice: 103, exitPrice: 95, exitBar: 1, profit: -8 });
    expect(report.magnifiedFrom).toBe(0);
    expect(runner.intrabars).toEqual([MAGNIFIER]);
  });

  it('is turned on and off in the settings, over what the script asks for', () => {
    expect(backtest(S() + BRACKET, quarters).input.value).toBe(0);
    expect(backtest(S() + BRACKET, quarters, hours, true).report.trades[0].exitPrice).toBe(95);
    const off = backtest(S(', use_bar_magnifier = true') + BRACKET, quarters, hours, false);
    expect(off.input.value).toBe(1);
    expect(off.report.trades[0].exitPrice).toBe(109);
    expect(off.runner.intrabars).toEqual([]);
  });

  it('reads a bar the usual way where the smaller bars are missing or start partway through it', () => {
    const asked = S(', use_bar_magnifier = true') + BRACKET;
    for (const list of [null, [], quarters.slice(5)]) {
      const { report } = backtest(asked, list);
      expect(report.trades[0].exitPrice).toBe(109);
      expect(report.magnifiedFrom).toBeNull();
    }
  });

  it('lets an entry filled inside a bar be stopped out by that bar’s later trades', () => {
    const src = (settings: string) => `${S(settings)}if bar_index == 0
    strategy.entry("L", strategy.long, limit = 101)
    strategy.exit("x", "L", stop = 95)
plot(close)`;
    expect(backtest(src(''), quarters).report.open).toHaveLength(1);
    expect(backtest(src(', use_bar_magnifier = true'), quarters).report.trades[0]).toMatchObject({ entryPrice: 101, exitPrice: 95, entryBar: 1, exitBar: 1 });
  });

  it('trails a stop along the smaller bars', () => {
    // Trailing 3 behind the best price from 103: 104 arms it at 101, which the first quarter's fall to 100 crosses.
    const src = `${S(', use_bar_magnifier = true')}if bar_index == 0
    strategy.entry("L", strategy.long)
    strategy.exit("t", "L", trail_points = 50, trail_offset = 300)
plot(close)`;
    expect(backtest(src, quarters).report.trades[0]).toMatchObject({ entryPrice: 103, exitPrice: 101, exitBar: 1 });
    // The bar alone runs up to 110 first, so the stop sits at 107.
    expect(backtest(src, null).report.trades[0]).toMatchObject({ entryPrice: 103, exitPrice: 107, exitBar: 1 });
  });

  it('holds smaller bars to the chart bar’s range, and reaches what they left out of it', () => {
    const src = (limit: number) => `${S(', use_bar_magnifier = true')}if bar_index == 0
    strategy.entry("L", strategy.long, limit = ${limit})
plot(close)`;
    const stray = quarters.map((c, k) => (k === 5 ? { ...c, low: 80 } : c));
    expect(backtest(src(93), stray).report.open).toHaveLength(0);
    const cut = quarters.slice(0, 5);
    expect(backtest(src(95), cut).report.open[0]).toMatchObject({ entryPrice: 95, entryBar: 1 });
  });

  it('reads the bars TradingView documents, or the next size up the source has', () => {
    const crypto = (i: string) => baseInterval(i, BINANCE_INTERVALS) !== null;
    const stocks = (i: string) => baseInterval(i, Object.keys(TIMEFRAMES)) !== null;
    const picked = (supports: (i: string) => boolean, charts: string[]) => charts.map((c) => magnifierInterval(c, supports));
    const charts = ['30s', '1m', '5m', '10m', '15m', '30m', '1h', '4h', '1d', '3d', '1w'];
    expect(picked(crypto, charts)).toEqual(['5s', '10s', '30s', '1m', '2m', '5m', '10m', '30m', '1h', '4h', '1d']);
    expect(picked(stocks, ['1m', '5m', '15m', '1h', '1d', '1w'])).toEqual([null, '1m', '2m', '10m', '1h', '1d']);
    expect(picked(crypto, ['1s', '45m', '2d', '1M'])).toEqual([null, '5m', '1h', '1d']);
  });
});
