import { describe, expect, it, vi } from 'vitest';
import { IndexFeed } from './indexFeed';
import type { Candle, DataFeed, Ticker } from './types';

const bar = (time: number, o: number, h: number, l: number, c: number, v = 1000): Candle => ({
  time,
  open: o,
  high: h,
  low: l,
  close: c,
  volume: v,
});

function fakeFeed(candles: Candle[] = []) {
  const ticks: ((t: Ticker) => void)[] = [];
  const feed = {
    fetchCandles: vi.fn(async () => candles),
    subscribeCandles: vi.fn((_s: string, _i: string, onCandle: (c: Candle) => void) => {
      feed.push = onCandle;
      return () => {};
    }),
    subscribeTickers: vi.fn((_s: string[], onTick: (t: Ticker) => void) => {
      ticks.push(onTick);
      return () => {};
    }),
    sessions: vi.fn(async () => []),
    searchSymbols: async () => [],
    push: (_c: Candle) => {},
    tick: (t: Ticker) => ticks.forEach((f) => f(t)),
  };
  return feed;
}

describe('history older than the perp', () => {
  const day = (d: number) => Date.UTC(2026, 0, d);
  const feedWith = (perp: Candle[], daily: Candle[]) =>
    new IndexFeed(fakeFeed(perp) as unknown as DataFeed, null, fakeFeed(daily) as unknown as DataFeed);

  it('joins the daily series before the perp and says where', async () => {
    const feed = feedWith([bar(day(3), 1, 1, 1, 1)], [bar(day(1), 2, 2, 2, 2), bar(day(2), 2, 2, 2, 2), bar(day(3), 2, 2, 2, 2)]);
    const rows = await feed.fetchCandles('INDEX:NDX', '1d', { limit: 10 });
    expect(rows.map((c) => c.close)).toEqual([2, 2, 1]);
    const change = await feed.sourceChange('INDEX:NDX');
    expect(change?.time).toBe(day(3));
    expect(change?.lines.join(' ')).toContain('FRED');
  });

  it('shows the perp’s bars when the older series fails, and says where they begin', async () => {
    const daily = fakeFeed();
    daily.fetchCandles.mockRejectedValue(new Error('FRED 500'));
    const feed = new IndexFeed(fakeFeed([bar(day(3), 1, 1, 1, 1)]) as unknown as DataFeed, null, daily as unknown as DataFeed);
    expect((await feed.fetchCandles('INDEX:NDX', '1d', { limit: 10 })).map((c) => c.time)).toEqual([day(3)]);
    const change = await feed.sourceChange('INDEX:NDX');
    expect(change?.time).toBe(day(3));
    expect(change?.lines[0]).toBe('Older history is missing');
  });

  it('fails when there are no perp bars to show either', async () => {
    const daily = fakeFeed();
    daily.fetchCandles.mockRejectedValue(new Error('FRED 500'));
    const feed = new IndexFeed(fakeFeed() as unknown as DataFeed, null, daily as unknown as DataFeed);
    await expect(feed.fetchCandles('INDEX:NDX', '1d', { limit: 10 })).rejects.toThrow('FRED 500');
  });

  it('has nothing to mark without both sources, or for a symbol with one', async () => {
    expect(await feedWith([], [bar(day(1), 2, 2, 2, 2)]).sourceChange('INDEX:NDX')).toBeNull();
    expect(await feedWith([bar(day(3), 1, 1, 1, 1)], []).sourceChange('INDEX:NDX')).toBeNull();
    expect(await feedWith([bar(day(3), 1, 1, 1, 1)], [bar(day(1), 2, 2, 2, 2)]).sourceChange('INDEX:DJI')).toBeNull();
  });
});

describe('ETF-based indices', () => {
  it('load the ETF from the stocks feed and report prices in index points, volume as traded', async () => {
    const stocks = fakeFeed([bar(1, 428.17, 429.5, 427.01, 429.12, 5_300_000)]);
    const perps = fakeFeed();
    const feed = new IndexFeed(perps as DataFeed, stocks as DataFeed);
    const rows = await feed.fetchCandles('INDEX:DJI', '1d', { limit: 10, regularHours: true });
    expect(stocks.fetchCandles).toHaveBeenCalledWith('ARCA:DIA', '1d', { limit: 10, regularHours: true });
    expect(rows).toEqual([bar(1, 42817, 42950, 42701, 42912, 5_300_000)]);
    expect(perps.fetchCandles).not.toHaveBeenCalled();
    expect(feed.exchangeZone('INDEX:DJI')).toBe('new-york');
    await feed.sessions('INDEX:DJI', 0, 1);
    expect(stocks.sessions).toHaveBeenCalledWith('ARCA:DIA', 0, 1);
  });

  it('stream live bars and quotes scaled, seeding the ETF stream in ETF prices', () => {
    const stocks = fakeFeed();
    const feed = new IndexFeed(fakeFeed() as DataFeed, stocks as DataFeed);
    const live: Candle[] = [];
    feed.subscribeCandles('INDEX:RUT', '5m', (c) => live.push(c), undefined, bar(0, 2450, 2460, 2440, 2455));
    const seed = stocks.subscribeCandles.mock.calls[0] as unknown as [string, string, unknown, unknown, Candle];
    expect(seed[0]).toBe('ARCA:IWM');
    expect(seed[4].close).toBeCloseTo(245.5, 9);
    stocks.push(bar(0, 245, 246, 244, 245.7));
    expect(live[0].close).toBeCloseTo(2457, 9);

    const ticks: Ticker[] = [];
    feed.subscribeTickers(['INDEX:RUT', 'INDEX:NDX'], (t) => ticks.push(t));
    expect(stocks.subscribeTickers.mock.calls[0][0]).toEqual(['ARCA:IWM']);
    stocks.tick({ symbol: 'ARCA:IWM', price: 245.7, change: -1.3, changePct: -0.526, regularClose: 246 });
    expect(ticks).toHaveLength(1);
    expect(ticks[0].symbol).toBe('INDEX:RUT');
    expect(ticks[0].price).toBeCloseTo(2457, 9);
    expect(ticks[0].change).toBeCloseTo(-13, 9);
    expect(ticks[0].changePct).toBe(-0.526);
    expect(ticks[0].regularClose).toBeCloseTo(2460, 9);
  });

  it('fail clearly when there is no stock data to build them from', async () => {
    const feed = new IndexFeed(fakeFeed() as DataFeed, null);
    await expect(feed.fetchCandles('INDEX:DJI', '1d')).rejects.toThrow('needs US stock data');
  });
});

describe('perp-backed indices', () => {
  it('go to the perp feed untouched, with its sessions, and keep UTC days', async () => {
    const perps = fakeFeed([bar(1, 29000, 29050, 28990, 29027)]);
    const feed = new IndexFeed(perps as DataFeed, fakeFeed() as DataFeed);
    expect(await feed.fetchCandles('INDEX:NDX', '1h')).toEqual([bar(1, 29000, 29050, 28990, 29027)]);
    expect(feed.exchangeZone('INDEX:NDX')).toBe('utc');
    await feed.sessions('INDEX:NDX', 0, 1);
    expect(perps.sessions).toHaveBeenCalledWith('INDEX:NDX', 0, 1);
  });
});

describe('rates', () => {
  it('trade live on their perp and reach back into FRED for the days before it listed', async () => {
    const perps = fakeFeed([bar(3, 5.1, 5.2, 5.0, 5.15), bar(4, 5.15, 5.2, 5.1, 5.12)]);
    const rates = fakeFeed([bar(1, 4.9, 4.9, 4.9, 4.9, 0), bar(2, 4.9, 5.0, 4.9, 5.0, 0), bar(3, 5.0, 5.1, 5.0, 5.1, 0)]);
    const feed = new IndexFeed(perps as unknown as DataFeed, null, rates as unknown as DataFeed);
    expect((await feed.fetchCandles('INDEX:US10Y', '1d')).map((c) => [c.time, c.close])).toEqual([
      [1, 4.9],
      [2, 5.0],
      [3, 5.15],
      [4, 5.12],
    ]);
    expect((await feed.fetchCandles('INDEX:US10Y', '1w', { limit: 2 })).map((c) => c.time)).toEqual([3, 4]);
    rates.fetchCandles.mockClear();
    await feed.fetchCandles('INDEX:US10Y', '1h');
    expect(rates.fetchCandles).not.toHaveBeenCalled();
    perps.fetchCandles.mockResolvedValueOnce([]);
    expect((await feed.fetchCandles('INDEX:US10Y', '1d', { endTime: 0 })).map((c) => c.time)).toEqual([1, 2, 3]);
    feed.subscribeTickers(['INDEX:US10Y', 'INDEX:BRENT'], () => {});
    expect(perps.subscribeTickers).toHaveBeenCalledWith(['INDEX:US10Y', 'INDEX:BRENT'], expect.any(Function));
    expect(rates.subscribeTickers).not.toHaveBeenCalled();
    const alone = new IndexFeed(perps as unknown as DataFeed, null);
    expect((await alone.fetchCandles('INDEX:US10Y', '1d')).map((c) => c.time)).toEqual([3, 4]);
  });
});

describe('economic series', () => {
  it('come from FRED alone, monthly ones on monthly bars and up', async () => {
    const perps = fakeFeed();
    const rates = fakeFeed([bar(1, 4.3, 4.3, 4.2, 4.2, 0)]);
    const feed = new IndexFeed(perps as unknown as DataFeed, null, rates as unknown as DataFeed);
    expect(await feed.fetchCandles('INDEX:USUR', '1M')).toEqual([bar(1, 4.3, 4.3, 4.2, 4.2, 0)]);
    expect(perps.fetchCandles).not.toHaveBeenCalled();
    expect(feed.supportsInterval('INDEX:USUR', '1d')).toBe(false);
    expect(feed.supportsInterval('INDEX:USUR', '3M')).toBe(true);
    feed.subscribeTickers(['INDEX:USUR', 'INDEX:VIX', 'INDEX:GOLD'], () => {});
    expect(rates.subscribeTickers).toHaveBeenCalledWith(['INDEX:USUR', 'INDEX:VIX'], expect.any(Function));
    const alone = new IndexFeed(perps as unknown as DataFeed, null);
    await expect(alone.fetchCandles('INDEX:VIX', '1d')).rejects.toThrow('need tickr’s server');
  });
});
