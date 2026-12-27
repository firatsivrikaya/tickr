import { afterEach, describe, expect, it, vi } from 'vitest';
import { bars, flushFrames } from './chart/testkit';
import type { Candle, ConnectionState } from './data/types';
import { ChartData } from './data/chartData';
import { FeedError } from './data/types';
import { Pane, type PaneHost } from './pane';


interface Asked {
  symbol: string;
  interval: string;
  endTime?: number;
  limit?: number;
  since?: number;
  resolve(c: Candle[]): void;
  reject(e: unknown): void;
}

function harness() {
  const asked: Asked[] = [];
  const live: { symbol: string; candle(c: Candle): void; state(s: ConnectionState): void; stopped: boolean }[] = [];
  const feed = {
    fetchCandles: (symbol: string, interval: string, o: { endTime?: number; limit?: number; since?: number } = {}) =>
      new Promise<Candle[]>((resolve, reject) => asked.push({ symbol, interval, endTime: o.endTime, limit: o.limit, since: o.since, resolve, reject })),
    subscribeCandles: (symbol: string, _i: string, candle: (c: Candle) => void, state: (s: ConnectionState) => void) => {
      const sub = { symbol, candle, state, stopped: false };
      live.push(sub);
      return () => {
        sub.stopped = true;
      };
    },
    subscribeTickers: () => () => {},
    supportsInterval: () => true,
    exchangeZone: () => 'utc',
    searchSymbols: async () => [],
    fetchDerivatives: async () => null,
    fetchEvents: async () => [],
    sourceChange: async () => null,
  };
  const host = new Proxy(
    {
      feed,
      data: new ChartData(feed as never, { read: async () => null, save: async () => {} }),
      stocks: { problem: async () => null },
      alertLines: () => [],
      alertBells: () => new Map(),
    } as unknown as Record<string, unknown>,
    { get: (t, k: string) => (k in t ? t[k] : () => {}) },
  ) as unknown as PaneHost;
  const settings = {
    symbol: 'BINANCE:AAA',
    interval: '1h',
    chartType: 'candles',
    indicators: [],
    comparisons: [],
    extendedHours: true,
    scale: 'linear',
  };
  const pane = new Pane(document.createElement('div'), settings as never, host);
  const answer = async (symbol: string, candles: Candle[]) => {
    await vi.waitFor(() => expect(asked.some((a) => a.symbol === symbol)).toBe(true));
    const i = asked.findIndex((a) => a.symbol === symbol);
    asked.splice(i, 1)[0].resolve(candles);
    await new Promise((r) => setTimeout(r));
  };
  return { pane, asked, live, answer, chart: pane.chart as unknown as Record<string, any> };
}

const closeOf = (chart: Record<string, any>) => chart.lastCandle()?.close;

describe('a pane', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the bars it asked for and follows them live', async () => {
    const { pane, live, answer, chart } = harness();
    void pane.load();
    const candles = bars(10);
    await answer('BINANCE:AAA', candles);
    expect(chart.candles).toHaveLength(10);
    await vi.waitFor(() => expect(live).toHaveLength(1));
    live[0].candle({ ...candles[9], close: 555 });
    flushFrames();
    expect(closeOf(chart)).toBe(555);
  });

  it('reloads an adjusted chart left open when a dividend has gone ex overnight', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 10, 6, 20) });
    const { pane, live, answer, chart } = harness();
    pane.settings.adjustDividends = true;
    pane.settings.symbol = 'NASDAQ:AAA';
    void pane.load();
    const before = bars(10).map((c, i) => ({ ...c, time: Date.UTC(2026, 10, 6, 11 + i) }));
    await answer('NASDAQ:AAA', before);
    await vi.waitFor(() => expect(live).toHaveLength(1));
    const lowered = before.map((c) => ({ ...c, close: c.close * 0.9 }));
    vi.setSystemTime(Date.UTC(2026, 10, 9, 15));
    live[0].candle({ ...before[9], close: 90 });
    await answer('NASDAQ:AAA', lowered);
    await answer('NASDAQ:AAA', lowered);
    await vi.waitFor(() => expect(chart.candles[0].close).toBeCloseTo(before[0].close * 0.9));
  });

  describe('at the open, before history has a bar for the new day', () => {
    const opened = async () => {
      const h = harness();
      void h.pane.load();
      const yesterday = bars(10);
      await h.answer('BINANCE:AAA', yesterday);
      await vi.waitFor(() => expect(h.live).toHaveLength(1));
      const today = { ...yesterday[9], time: yesterday[9].time + 18 * 3_600_000, open: 153, high: 154, low: 152, close: 153 };
      h.live[0].candle(today);
      h.live[0].candle({ ...today, close: 153.5 });
      return { ...h, yesterday, today };
    };

    it('shows the live price at once, and does not ask for history again on every trade', async () => {
      const { answer, asked, live, chart, yesterday, today } = await opened();
      await answer('BINANCE:AAA', yesterday);
      expect(chart.candles).toHaveLength(11);
      expect(closeOf(chart)).toBe(153.5);
      const before = asked.length;
      live[0].candle({ ...today, close: 153.7 });
      expect(closeOf(chart)).toBe(153.7);
      expect(asked).toHaveLength(before);
    });

    it('shows it even when history cannot be reached', async () => {
      const { asked, chart } = await opened();
      const i = asked.findIndex((a) => a.symbol === 'BINANCE:AAA' && a.endTime === undefined);
      asked.splice(i, 1)[0].reject(new FeedError('network', 'offline'));
      await vi.waitFor(() => expect(closeOf(chart)).toBe(153.5));
    });
  });

  it('ignores a slow answer for the symbol it has left', async () => {
    const { pane, live, answer, chart } = harness();
    void pane.load();
    await new Promise((r) => setTimeout(r));
    pane.setSymbol('BINANCE:BBB');
    await answer('BINANCE:BBB', bars(5, 200));
    await answer('BINANCE:AAA', bars(5, 100));
    await new Promise((r) => setTimeout(r));
    expect(closeOf(chart)).toBeGreaterThan(150);
    expect(live.map((l) => l.symbol)).toEqual(['BINANCE:BBB']);
  });

  it('goes back to the picked interval after a symbol that only has daily bars', async () => {
    const { pane } = harness();
    const feed = (pane as unknown as { host: PaneHost }).host.feed as unknown as { supportsInterval(s: string, i: string): boolean };
    feed.supportsInterval = (symbol, interval) => symbol !== 'INDEX:VIX' || interval === '1d';
    pane.setSymbol('INDEX:VIX');
    expect(pane.settings.interval).toBe('1d');
    pane.setSymbol('BINANCE:BBB');
    expect(pane.settings.interval).toBe('1h');
    pane.setSymbol('INDEX:VIX');
    pane.setInterval('1d');
    pane.setSymbol('BINANCE:BBB');
    expect(pane.settings.interval).toBe('1d');
  });

  it('stops the old live feed when the symbol changes', async () => {
    const { pane, live, answer } = harness();
    void pane.load();
    await answer('BINANCE:AAA', bars(5));
    await vi.waitFor(() => expect(live).toHaveLength(1));
    pane.setSymbol('BINANCE:BBB');
    expect(live[0].stopped).toBe(true);
  });

  it('says why a symbol has no data, rather than staying blank', async () => {
    const { pane, asked, chart } = harness();
    void pane.load();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    asked[0].reject(new FeedError('not-found', 'nope'));
    const error = (pane as unknown as { errorEl: HTMLElement }).errorEl;
    await vi.waitFor(() => expect(error.hidden).toBe(false));
    expect(chart.candles).toHaveLength(0);
    expect(pane.status).toBe('unavailable');
  });

  it('recovers on its own after a network failure', async () => {
    const { pane, asked, answer, chart } = harness();
    void pane.load();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    asked.shift()!.reject(new FeedError('network', 'offline'));
    await vi.waitFor(() => expect(pane.status).toBe('closed'));
    await vi.waitFor(() => expect(asked).toHaveLength(1), { timeout: 4000 });
    await answer('BINANCE:AAA', bars(5));
    expect(chart.candles).toHaveLength(5);
    expect((pane as unknown as { errorEl: HTMLElement }).errorEl.hidden).toBe(true);
  });

  it('loads older bars onto the front when the chart reaches them, and stops when there are none', async () => {
    const { pane, asked, answer, chart } = harness();
    void pane.load();
    const all = bars(30);
    await answer('BINANCE:AAA', all.slice(10));
    const history = () => (pane as unknown as { loadHistory(): Promise<void> }).loadHistory();
    void history();
    await vi.waitFor(() => expect(asked.at(-1)?.endTime).toBe(all[10].time - 1));
    await answer('BINANCE:AAA', all.slice(0, 10));
    expect(chart.candles).toHaveLength(30);
    void history();
    await answer('BINANCE:AAA', []);
    const before = asked.length;
    void history();
    await new Promise((r) => setTimeout(r));
    expect(asked).toHaveLength(before);
  });

  it('asks for all the bars back to a date at once', async () => {
    const { pane, asked, answer, chart } = harness();
    void pane.load();
    const all = bars(5000);
    await answer('BINANCE:AAA', all.slice(4000));
    const reached = pane.goToTime(all[1000].time);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toMatchObject({ since: all[1000].time, endTime: all[4000].time - 1 });
    expect(asked[0].limit).toBeGreaterThanOrEqual(3000);
    expect(asked[0].limit).toBeLessThan(3500);
    await answer('BINANCE:AAA', all.slice(4000 - asked[0].limit!, 4000));
    expect(await reached).toBe('shown');
    expect(asked).toHaveLength(0);
    expect(chart.candles[0].time).toBeLessThanOrEqual(all[1000].time);
  });

  it('drops a page of older bars that arrives after the symbol changed', async () => {
    const { pane, asked, answer, chart } = harness();
    void pane.load();
    await answer('BINANCE:AAA', bars(10, 100));
    void (pane as unknown as { loadHistory(): Promise<void> }).loadHistory();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    const page = asked.shift()!;
    pane.setSymbol('BINANCE:BBB');
    await answer('BINANCE:BBB', bars(5, 200, Date.UTC(2026, 1, 1)));
    page.resolve(bars(5, 100, Date.UTC(2025, 0, 1)));
    await new Promise((r) => setTimeout(r));
    expect(chart.candles).toHaveLength(5);
  });

  it('keeps a half-placed drawing through a change of interval, not of symbol', async () => {
    const { pane, answer, chart } = harness();
    void pane.load();
    await answer('BINANCE:AAA', bars(10));
    const cancel = vi.spyOn(chart as never, 'cancelDraft' as never);
    pane.setInterval('4h');
    expect(cancel).not.toHaveBeenCalled();
    pane.setSymbol('BINANCE:BBB');
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('keeps a fixed box when the same symbol is picked again, and drops it for another', () => {
    const { pane } = harness();
    pane.settings.renkoBox = 5;
    pane.setSymbol('BINANCE:AAA');
    expect(pane.settings.renkoBox).toBe(5);
    pane.setSymbol('BINANCE:BBB');
    expect(pane.settings.renkoBox).toBeNull();
  });

  it('shows the connection’s state', async () => {
    const { pane, live, answer } = harness();
    void pane.load();
    await answer('BINANCE:AAA', bars(5));
    await vi.waitFor(() => expect(live).toHaveLength(1));
    live[0].state('open');
    expect(pane.status).toBe('open');
    live[0].state('closed');
    expect(pane.status).toBe('closed');
  });

  it('lets an indicator go with the one it reads', () => {
    const { pane } = harness();
    const rsi = { uid: 'r', id: 'rsi', params: {} };
    const ema = { uid: 'e', id: 'ema', params: {}, sources: { source: { uid: 'r', line: 0 } } };
    pane.setIndicators([rsi, ema]);
    pane.setIndicators(pane.settings.indicators.filter((i) => i.uid !== 'r'));
    expect(pane.settings.indicators).toEqual([]);
  });
});
