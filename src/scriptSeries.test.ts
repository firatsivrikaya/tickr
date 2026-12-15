import { describe, expect, it, vi } from 'vitest';
import type { Chart } from './chart/Chart';
import type { Candle, CandleRequest, DataFeed } from './data/types';
import { MAGNIFIER } from './indicators/intrabars';
import { ScriptSeries, resolveSeries } from './scriptSeries';

const HOUR = 3_600_000;
const settle = () => new Promise((r) => setTimeout(r));

function setup(first: number, wanted = [MAGNIFIER]) {
  const now = Math.floor(Date.now() / HOUR) * HOUR;
  const step = 600_000;
  const asked: (CandleRequest & { interval: string })[] = [];
  const stopped = vi.fn();
  const feed = {
    supportsInterval: () => true,
    fetchCandles: vi.fn(async (_s: string, interval: string, o: CandleRequest = {}) => {
      asked.push({ ...o, interval });
      const end = Math.floor((o.endTime ?? now) / step);
      return Array.from({ length: Math.min(1000, o.limit!) }, (_, k): Candle => ({ time: (end - k) * step, open: 1, high: 1, low: 1, close: 1, volume: 1 })).reverse();
    }),
    subscribeCandles: () => stopped,
  };
  const chart = {
    first: now - first * HOUR,
    given: [] as Candle[],
    firstCandle: () => ({ time: chart.first }),
    wantedIntrabars: () => wanted,
    setIntrabars: vi.fn((_k: string, bars: Candle[]) => (chart.given = bars)),
    updateIntrabar: vi.fn(),
    clearIntrabars: vi.fn(),
  };
  return { now, asked, chart, stopped, series: new ScriptSeries(feed as unknown as DataFeed, chart as unknown as Chart) };
}
const target = { symbol: 'BINANCE:AAA', interval: '1h', regularHours: false };

describe('the bars a chart’s scripts read', () => {
  it('reach back to the chart’s first bar, page by page, and further as older history loads', async () => {
    const { asked, chart, series } = setup(400);
    series.watch(target);
    await vi.waitFor(() => expect(chart.setIntrabars).toHaveBeenCalledTimes(1));
    expect(asked[0].interval).toBe('10m');
    expect(chart.given[0].time).toBe(chart.first);
    expect(chart.given.every((c, i, list) => !i || c.time - list[i - 1].time === 600_000)).toBe(true);
    series.watch(target);
    await settle();
    expect(chart.setIntrabars).toHaveBeenCalledTimes(1);
    chart.first -= 300 * HOUR;
    series.watch(target);
    await vi.waitFor(() => expect(chart.setIntrabars).toHaveBeenCalledTimes(2));
    expect(chart.given[0].time).toBe(chart.first);
    expect(new Set(chart.given.map((c) => c.time)).size).toBe(chart.given.length);
  });

  it('are dropped, on their way or streaming, when the chart moves on', async () => {
    const { chart, series, stopped } = setup(400);
    series.watch(target);
    series.stop();
    await settle();
    expect(stopped).toHaveBeenCalledTimes(1);
    expect(chart.setIntrabars).not.toHaveBeenCalled();
  });

  it('cover a daily bar’s regular session alone, and need a size the source has', () => {
    const all = { supportsInterval: () => true };
    expect(resolveSeries(all, MAGNIFIER, { ...target, interval: '1d' })).toMatchObject({ interval: '1h', regularHours: true });
    expect(resolveSeries(all, MAGNIFIER, target)).toMatchObject({ interval: '10m', regularHours: false, max: 200_000 });
    expect(resolveSeries({ supportsInterval: () => false }, MAGNIFIER, target)).toBeNull();
    expect(resolveSeries(all, '15', target)).toMatchObject({ symbol: target.symbol, interval: '15m', warmup: 0 });
    expect(resolveSeries(all, '120', target)).toBeNull();
  });
});
