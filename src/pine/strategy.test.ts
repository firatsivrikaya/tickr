import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { defaultParams } from '../indicators/registry';
import { run, script } from './testkit';

const H = 3_600_000;
const bar = (i: number, open: number, high: number, low: number, close: number): Candle => ({ time: i * H, open, high, low, close, volume: 1 });
// Gently rising bars: each opens at 100 + i, ranges ±2 and closes at 100 + i + 1.
const rising = Array.from({ length: 8 }, (_, i) => bar(i, 100 + i, 102 + i, 98 + i, 101 + i));
const S = (settings = '') => `//@version=5\nstrategy("s"${settings})\n`;

const backtest = (src: string, candles: Candle[] = rising) => {
  const r = run(script(src).def('s'), candles);
  return { runner: r, report: r.strategy! };
};

describe('strategy orders', () => {
  it('fill market orders at the next bar’s open and track the position', () => {
    const { runner, report: r } = backtest(`${S()}if bar_index == 1
    strategy.entry("L", strategy.long)
if bar_index == 3
    strategy.close("L", comment = "done")
plot(strategy.position_size)`);
    expect(runner.series[0].values.slice(0, 5)).toEqual([0, 0, 1, 1, 0]);
    expect(r.trades).toHaveLength(1);
    expect(r.trades[0]).toMatchObject({ entryId: 'L', entryBar: 2, entryPrice: 102, exitBar: 4, exitPrice: 104, exitComment: 'done', profit: 2 });
    expect(r.metrics).toMatchObject({ netProfit: 2, trades: 1, wins: 1, winRate: 100 });
  });

  it('take profit where the bar’s path first reaches it, and stop at the open when a bar gaps through', () => {
    const candles = [bar(0, 100, 101, 99, 100), bar(1, 100, 105, 99, 104), bar(2, 104, 111, 103, 108), bar(3, 108, 109, 107, 108)];
    const tp = backtest(`${S()}if bar_index == 0
    strategy.entry("L", strategy.long)
    strategy.exit("x", "L", limit = 110, stop = 95)
plot(close)`, candles).report;
    expect(tp.trades[0]).toMatchObject({ entryPrice: 100, exitPrice: 110, exitBar: 2, exitId: 'x', profit: 10 });
    const gap = [bar(0, 100, 101, 99, 100), bar(1, 100, 101, 99, 100), bar(2, 90, 92, 88, 91), bar(3, 91, 92, 90, 91)];
    const sl = backtest(`${S()}if bar_index == 0
    strategy.entry("L", strategy.long)
    strategy.exit("x", "L", profit = 1000, loss = 500)
plot(close)`, gap).report;
    // mintick is 0.01 at these prices: 500 ticks below the 100 entry is 95, and the bar opens at 90, below it.
    expect(sl.trades[0]).toMatchObject({ exitPrice: 90, profit: -10 });
  });

  it('trail a stop once the trade has moved far enough, and stop out where the bar’s path falls back to it', () => {
    const candles = [
      bar(0, 100, 100.5, 99.5, 100),
      bar(1, 100, 101, 99.5, 101),
      // Path: 101 → 100.8 → 104 → 103.5. Rising through 102 arms the stop; the best price is then 104, so it sits at 103.
      bar(2, 101, 104, 100.8, 103.5),
      // Path: 103.5 → 103.8 → 102: falls through 103.
      bar(3, 103.5, 103.8, 102, 102.5),
      bar(4, 102.5, 103, 102, 102.5),
    ];
    const r = backtest(`${S()}if bar_index == 0
    strategy.entry("L", strategy.long)
    strategy.exit("trail", "L", trail_points = 200, trail_offset = 100)
plot(close)`, candles).report;
    expect(r.trades[0]).toMatchObject({ entryPrice: 100, exitPrice: 103, exitBar: 3, exitId: 'trail' });
    expect(r.trades[0].profit).toBeCloseTo(3, 9);
  });

  it('reverse on an opposite entry, and allow one entry per direction unless pyramiding', () => {
    const { report: r } = backtest(`${S()}if bar_index == 0 or bar_index == 1
    strategy.entry("L", strategy.long)
if bar_index == 2
    strategy.entry("S", strategy.short)
plot(close)`);
    expect(r.trades).toHaveLength(1);
    expect(r.trades[0]).toMatchObject({ entryId: 'L', entryPrice: 101, exitId: 'S', exitPrice: 103 });
    expect(r.open[0]).toMatchObject({ entryId: 'S', direction: -1, entryPrice: 103 });
    const pyramid = backtest(`${S(', pyramiding = 3')}if bar_index < 3
    strategy.entry("L" + str.tostring(bar_index), strategy.long)
plot(close)`).report;
    expect(pyramid.open.map((t) => t.entryPrice)).toEqual([101, 102, 103]);
  });

  it('size by equity and charge commission on both sides', () => {
    const { report: r } = backtest(`${S(', initial_capital = 1000, default_qty_type = strategy.percent_of_equity, default_qty_value = 50, commission_type = strategy.commission.percent, commission_value = 0.1')}if bar_index == 0
    strategy.entry("L", strategy.long)
if bar_index == 1
    strategy.close("L")
plot(close)`);
    // 50% of 1000 at 101 is 4.9505 shares; sold at 102 for 1 each: 4.95 gross, less 0.1% of 500 and of 505.
    const qty = 500 / 101;
    expect(r.trades[0].qty).toBeCloseTo(qty, 9);
    expect(r.trades[0].profit).toBeCloseTo(qty - 0.001 * (qty * 101 + qty * 102), 9);
  });

  it('report the risk-free rate the script sets, 2% a year by default', () => {
    expect(backtest(`${S()}plot(close)`).report.metrics.riskFreeRate).toBe(2);
    expect(backtest(`${S(', risk_free_rate = 4.5')}plot(close)`).report.metrics.riskFreeRate).toBe(4.5);
  });

  it('fill at the same bar’s close when asked to', () => {
    const { report: r } = backtest(`${S(', process_orders_on_close = true')}if bar_index == 1
    strategy.entry("L", strategy.long)
if bar_index == 2
    strategy.close("L")
plot(close)`);
    expect(r.trades[0]).toMatchObject({ entryBar: 1, entryPrice: 102, exitBar: 2, exitPrice: 103 });
  });

  it('let the settings fill at the bar’s close, starting from what the script asks for', () => {
    const src = (settings: string) => `${S(settings)}if bar_index == 1
    strategy.entry("L", strategy.long)
if bar_index == 2
    strategy.close("L")
plot(close)`;
    const fillOnClose = (settings: string) => {
      const def = script(src(settings)).def('s');
      const input = def.inputs.find((i) => i.label === 'Fill orders on bar close')!;
      return { def, input };
    };
    // Each bar opens a point above where the one before closed.
    const gapping = Array.from({ length: 5 }, (_, i) => bar(i, 100 + 2 * i, 102 + 2 * i, 99 + 2 * i, 101 + 2 * i));
    const { def, input } = fillOnClose('');
    expect(input.value).toBe(0);
    expect(run(def, gapping).strategy!.trades[0]).toMatchObject({ entryPrice: 104, exitPrice: 106 });
    const onClose = run(def, gapping, { ...defaultParams(def), [input.key]: 1 }).strategy!;
    expect(onClose.trades[0]).toMatchObject({ entryPrice: 103, exitPrice: 105 });
    const asked = fillOnClose(', process_orders_on_close = true');
    expect(asked.input.value).toBe(1);
    const off = run(asked.def, gapping, { ...defaultParams(asked.def), [asked.input.key]: 0 }).strategy!;
    expect(off.trades[0]).toMatchObject({ entryPrice: 104, exitPrice: 106 });
  });

  it('give an indicator no strategy settings', () => {
    expect(script('//@version=5\nindicator("i")\nplot(close)').def('i').inputs).toEqual([]);
  });

  it('run v4 strategies with when = and long =', () => {
    const { report: r } = backtest(`//@version=4
strategy("v4")
strategy.entry("L", true, when = bar_index == 1)
strategy.close("L", when = bar_index == 3)
plot(close)`);
    expect(r.trades[0]).toMatchObject({ entryPrice: 102, exitPrice: 104 });
  });

  it('go short on a v4 entry whose long is written as 0', () => {
    const { report: r } = backtest(`//@version=4
strategy("v4")
strategy.entry("short", 0, when = bar_index == 1)
strategy.close("short", when = bar_index == 3)
plot(close)`);
    expect(r.trades[0]).toMatchObject({ direction: -1, entryPrice: 102, exitPrice: 104, profit: -2 });
  });

  it('cancel a resting order by id alone', () => {
    // Bar 3 dips to 85, through the limit at 90.
    const dip = Array.from({ length: 6 }, (_, i) => bar(i, 100, 101, i === 3 ? 85 : 99, 100));
    const src = (cancel: string) => `${S()}if bar_index == 0
    strategy.entry("L", strategy.long, limit = 90)
${cancel}plot(close)`;
    expect(backtest(src(''), dip).report.open).toHaveLength(1);
    const { report: r } = backtest(src('if bar_index == 1\n    strategy.cancel("L")\n'), dip);
    expect(r.trades.length + r.open.length).toBe(0);
  });

  it('never trade on a preview of the forming bar', () => {
    const src = `${S()}if barstate.islast
    strategy.entry("L", strategy.long)
plot(strategy.position_size)`;
    const { runner, report: r } = backtest(src);
    expect(r.trades.length + r.open.length).toBe(0);
    runner.tip(bar(7, 107, 120, 100, 119));
    expect(runner.strategy!.open).toHaveLength(0);
  });
});

describe('strategy risk rules', () => {
  // Each bar opens a point below the one before and closes a point below its open.
  const falling = (n: number, spacing = H) =>
    Array.from({ length: n }, (_, i) => ({ ...bar(i, 100 - i, 102 - i, 97 - i, 99 - i), time: i * spacing }));
  const exits = (r: ReturnType<typeof backtest>['report']) => r.trades.map((t) => [t.entryBar, t.exitBar, t.exitPrice, t.exitId]);

  it('let entries in one direction only, and no bigger than the largest position', () => {
    const { runner, report: r } = backtest(`${S(', pyramiding = 3')}strategy.risk.allow_entry_in(strategy.direction.long)
strategy.risk.max_position_size(2)
if bar_index < 3
    strategy.entry("L" + str.tostring(bar_index), strategy.long)
if bar_index == 4
    strategy.entry("S", strategy.short)
plot(strategy.position_size)`);
    expect(runner.series[0].values).toEqual([0, 1, 2, 2, 2, 0, 0, 0]);
    expect(r.trades.map((t) => t.exitId)).toEqual(['S', 'S']);
    expect(r.open).toHaveLength(0);
  });

  it('close out and stop trading for good past the largest drawdown or a run of losing days', () => {
    const always = (rule: string) => `${S()}${rule}\nstrategy.entry("L", strategy.long)\nplot(close)`;
    const drawdown = backtest(always('strategy.risk.max_drawdown(3, strategy.cash)'), falling(8)).report;
    expect(exits(drawdown)).toEqual([[1, 3, 96, 'Max drawdown']]);
    expect(drawdown.open).toHaveLength(0);
    // Day 1 loses from its 99 open, day 2 too, so day 3 closes out at its open.
    const days = backtest(always('strategy.risk.max_cons_loss_days(2)'), falling(8, 24 * H)).report;
    expect(exits(days)).toEqual([[1, 3, 97, 'Max consecutive loss days']]);
    expect(days.open).toHaveLength(0);
  });

  it('close out and stop trading for the rest of the day past its largest loss or number of orders', () => {
    const loss = backtest(`${S()}strategy.risk.max_intraday_loss(2, strategy.cash)
strategy.entry("L", strategy.long)
plot(close)`, falling(30)).report;
    expect(exits(loss)).toEqual([
      [1, 2, 97, 'Max intraday loss'],
      [25, 26, 73, 'Max intraday loss'],
    ]);
    const orders = backtest(`${S()}strategy.risk.max_intraday_filled_orders(2)
if bar_index % 2 == 0
    strategy.entry("L", strategy.long)
else
    strategy.close("L")
plot(close)`, falling(30)).report;
    expect(exits(orders)).toEqual([
      [1, 2, 98, 'L'],
      [25, 26, 74, 'L'],
    ]);
  });
});
