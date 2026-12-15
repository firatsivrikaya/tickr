import { describe, expect, it, vi } from 'vitest';
import { deepBacktest, type DeepProgress, type DeepSource } from './deepBacktest';
import { UTC_CALENDAR } from './data/intervals';
import { utcDay } from './data/sessions';
import type { Candle, CandleRequest, DataFeed } from './data/types';
import { defaultParams } from './indicators/registry';
import { runBacktest, thinEquity } from './pine/backtest';
import { randomCandles, run, script } from './pine/testkit';

const H = 3_600_000;
const CROSS = `//@version=5
strategy("s")
if ta.crossover(ta.sma(close, 3), ta.sma(close, 8))
    strategy.entry("L", strategy.long)
if ta.crossunder(ta.sma(close, 3), ta.sma(close, 8))
    strategy.close("L")`;
const bars = randomCandles(400);

function setup(source: string, candles: Candle[] = bars) {
  const asked: (CandleRequest & { symbol: string; interval: string })[] = [];
  const feed = {
    supportsInterval: () => true,
    fetchCandles: async (symbol: string, interval: string, o: CandleRequest = {}) => {
      asked.push({ ...o, symbol, interval });
      return candles.filter((c) => c.time <= o.endTime!).slice(-o.limit!);
    },
  } as unknown as DataFeed;
  const def = script(source).def('s');
  const deep: DeepSource = {
    feed,
    chart: { symbol: 'NASDAQ:AAA', interval: '1h', regularHours: true },
    context: { intervalMs: H, sessionOf: utcDay, calendar: UTC_CALENDAR, zone: 'utc' },
    strategy: { def: { source }, params: defaultParams(def), intrabars: [] },
  };
  return { asked, deep, def };
}
const here = async (...[r, onProgress]: Parameters<NonNullable<Parameters<typeof deepBacktest>[4]>>) => runBacktest(structuredClone(r), onProgress);
const signal = new AbortController().signal;

describe('a deep backtest', () => {
  it('trades the chosen dates as a chart of exactly those bars would', async () => {
    const { deep, def } = setup(CROSS);
    const r = await deepBacktest(deep, { from: 100 * H, to: 299 * H }, () => {}, signal, here, 1e12);
    expect([r.bars, r.from, r.to]).toEqual([200, 100 * H, 299 * H]);
    const chart = run(def, [...bars.slice(100, 300), { ...bars[300], volume: 0 }]).strategy!;
    expect(r.report.trades.length).toBeGreaterThan(5);
    expect(r.report.trades).toEqual(chart.trades);
    expect(r.report.metrics).toEqual(chart.metrics);
  });

  it('leaves the bar still forming untraded', async () => {
    const entry = '//@version=5\nstrategy("s", process_orders_on_close = true)\nif bar_index == 1\n    strategy.entry("L", strategy.long)';
    const { deep } = setup(entry);
    const range = { from: 0, to: H };
    expect((await deepBacktest(deep, range, () => {}, signal, here, 2 * H)).report.open).toHaveLength(1);
    expect((await deepBacktest(deep, range, () => {}, signal, here, 1.5 * H)).report.open).toHaveLength(0);
  });

  it('runs again with a series the script only turned to inside the range', async () => {
    const { deep, asked } = setup(`//@version=5
strategy("s")
x = bar_index > 50 ? request.security_lower_tf(syminfo.tickerid, "15", close) : array.new_float()
if x.size() > 0
    strategy.entry("L", strategy.long)`);
    const runs = vi.fn(here);
    await deepBacktest(deep, { from: 0, to: 99 * H }, () => {}, signal, runs, 1e12);
    expect(runs.mock.calls.length).toBeGreaterThan(1);
    expect(asked.map((a) => a.interval)).toContain('15m');
  });

  it('asks in the background, shows how far it is, and says why it can’t run', async () => {
    const { deep, asked } = setup(CROSS);
    const seen: DeepProgress[] = [];
    await deepBacktest(deep, { from: 0, to: 399 * H }, (p) => seen.push(p), signal, here, 1e12);
    expect(asked.every((a) => a.background)).toBe(true);
    expect(seen[0]).toEqual({ stage: 'bars', done: 1 });
    expect(seen.at(-1)!.stage).toBe('run');
    await expect(deepBacktest(deep, { from: 9e11, to: 9.1e11 }, () => {}, signal, here, 1e12)).rejects.toThrow('no bars');
    const fed = { ...deep, strategy: { ...deep.strategy, upstream: {} } };
    await expect(deepBacktest(fed, { from: 0, to: 9 * H }, () => {}, signal, here, 1e12)).rejects.toThrow('another indicator');
    const broken = setup('//@version=5\nstrategy("s")\nx = array.new_float()\nplot(x.get(3))');
    await expect(deepBacktest(broken.deep, { from: 0, to: 9 * H }, () => {}, signal, here, 1e12)).rejects.toThrow('Line 4');
  });

  it('keeps each half hour’s lowest, highest and last equity', () => {
    const minute = 60_000;
    const points = [5, 1, 3, 9, 4, 6].map((equity, i) => ({ time: i * 6 * minute, equity }));
    expect(thinEquity(points).map((p) => p.equity)).toEqual([1, 9, 4, 6]);
    const hourly = points.map((p, i) => ({ ...p, time: i * 60 * minute }));
    expect(thinEquity(hourly)).toEqual(hourly);
  });
});
