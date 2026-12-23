import { describe, expect, it, vi } from 'vitest';
import { LiveBar, RegularSessions, TradeAggregator, settleDays } from './aggregate';
import { parseSymbol, qualify } from './symbols';

const t = (s: string) => Date.parse(s);
const H = 3_600_000;

describe('TradeAggregator', () => {
  it('updates the seeded bar, then opens a new one on the next interval', () => {
    const seed = { time: t('2026-10-16T14:00:00Z'), open: 10, high: 11, low: 9, close: 10, volume: 100 };
    const agg = new TradeAggregator('1h', seed);
    expect(agg.add(12, 5, t('2026-10-16T14:30:00Z'))).toEqual({ ...seed, high: 12, close: 12, volume: 105 });
    expect(agg.add(8, 1, t('2026-10-16T15:00:00Z'))).toEqual({
      time: t('2026-10-16T15:00:00Z'), open: 8, high: 8, low: 8, close: 8, volume: 1,
    });
  });

  it('jumps over session gaps while keeping the provider alignment', () => {
    const seed = { time: t('2026-10-16T19:30:00Z'), open: 1, high: 1, low: 1, close: 1, volume: 1 };
    const bar = new TradeAggregator('1h', seed).add(2, 1, t('2026-10-19T13:45:00Z'));
    expect(bar?.time).toBe(t('2026-10-19T13:30:00Z'));
  });

  it('ignores trades older than the current bar', () => {
    const seed = { time: t('2026-10-16T14:00:00Z'), open: 1, high: 1, low: 1, close: 1, volume: 1 };
    expect(new TradeAggregator('1h', seed).add(5, 1, t('2026-10-16T13:59:00Z'))).toBeNull();
  });

  it('buckets daily bars by the New York trading day', () => {
    const seed = { time: t('2026-10-16T04:00:00Z'), open: 1, high: 1, low: 1, close: 1, volume: 1 };
    const agg = new TradeAggregator('1d', seed);
    expect(agg.add(2, 1, t('2026-10-16T23:59:00Z'))?.time).toBe(seed.time);
    expect(agg.add(3, 1, t('2026-10-19T13:30:00Z'))?.time).toBe(t('2026-10-19T04:00:00Z'));
  });

  it('starts fresh when there is no seed', () => {
    expect(new TradeAggregator('5m').add(1, 2, t('2026-10-16T14:07:00Z'))?.time).toBe(t('2026-10-16T14:05:00Z'));
    expect(new TradeAggregator('1h').add(1, 2, t('2026-10-16T14:07:00Z'))?.time).toBe(14 * H + t('2026-10-16T00:00:00Z'));
  });
});

describe('LiveBar', () => {
  const open = t('2026-10-16T13:30:00Z');
  const soFar = { time: open, open: 345, high: 346, low: 343, close: 344, volume: 48_000 };
  const setup = (seed?: typeof soFar) => {
    let answer: (bar?: typeof soFar) => void = () => {};
    const onCandle = vi.fn();
    const live = new LiveBar(new TradeAggregator('30m', seed), () => new Promise((resolve) => (answer = resolve)), onCandle);
    return { live, onCandle, answer: async (bar?: typeof soFar) => (answer(bar), await new Promise((r) => setTimeout(r))) };
  };

  it('adds trades to the bar so far instead of starting one mid-way', async () => {
    const { live, onCandle, answer } = setup();
    live.catchUp();
    live.trades([{ p: 343.8, v: 100, t: open + 5 * 60_000 }]);
    expect(onCandle).not.toHaveBeenCalled();
    await answer(soFar);
    expect(onCandle).toHaveBeenCalledExactlyOnceWith({ ...soFar, close: 343.8, volume: 48_100 });
  });

  it('starts from the trades when there is no bar yet', async () => {
    const { live, onCandle, answer } = setup();
    live.catchUp();
    live.trades([{ p: 345, v: 10, t: open + 1000 }]);
    await answer();
    expect(onCandle).toHaveBeenCalledExactlyOnceWith({ time: open, open: 345, high: 345, low: 345, close: 345, volume: 10 });
  });

  it('takes in what traded while the connection was down', async () => {
    const { live, onCandle, answer } = setup({ ...soFar, high: 345.5, volume: 20_000 });
    live.catchUp();
    await answer(soFar);
    live.trades([{ p: 344.2, v: 5, t: open + 10 * 60_000 }]);
    expect(onCandle).toHaveBeenLastCalledWith({ ...soFar, close: 344.2, volume: 48_005 });
  });

  it('shows prices anyway when the bar so far is slow to come, and mends the bar once it does', async () => {
    vi.useFakeTimers();
    const { live, onCandle, answer } = setup();
    live.catchUp();
    live.trades([{ p: 343.8, v: 100, t: open + 5 * 60_000 }]);
    vi.advanceTimersByTime(3000);
    expect(onCandle).toHaveBeenCalledOnce();
    vi.useRealTimers();
    await answer(soFar);
    live.trades([{ p: 343.9, v: 1, t: open + 6 * 60_000 }]);
    expect(onCandle).toHaveBeenLastCalledWith({ ...soFar, close: 343.9, volume: 48_001 });
  });

  it('takes in the first minute once history publishes it', async () => {
    vi.useFakeTimers();
    const onCandle = vi.fn();
    const load = vi.fn<() => Promise<typeof soFar | undefined>>().mockResolvedValueOnce(undefined).mockResolvedValue(soFar);
    const live = new LiveBar(new TradeAggregator('30m'), load, onCandle);
    live.catchUp();
    await vi.advanceTimersByTimeAsync(0);
    live.trades([{ p: 344.5, v: 10, t: open + 20_000 }]);
    await vi.advanceTimersByTimeAsync(80_000);
    live.trades([{ p: 344.6, v: 5, t: open + 100_000 }]);
    expect(onCandle).toHaveBeenLastCalledWith({ ...soFar, close: 344.6, volume: 48_005 });
    live.stop();
    vi.useRealTimers();
  });

  it('is silent once stopped', async () => {
    const { live, onCandle, answer } = setup();
    live.catchUp();
    live.trades([{ p: 343.8, v: 100, t: open }]);
    live.stop();
    await answer(soFar);
    expect(onCandle).not.toHaveBeenCalled();
  });
});

describe('symbol ids', () => {
  it('parses market and exchange', () => {
    expect(parseSymbol('NASDAQ:AAPL')).toEqual({ exchange: 'NASDAQ', ticker: 'AAPL', market: 'us' });
    expect(parseSymbol('BINANCE:BTCUSDT').market).toBe('crypto');
    expect(qualify('ETHUSDT')).toBe('BINANCE:ETHUSDT');
    expect(qualify('NYSE:BRK.B')).toBe('NYSE:BRK.B');
  });
});

describe('TradeAggregator.settled', () => {
  it('replaces the bar, and later trades build on the official one', () => {
    const day = Date.UTC(2026, 9, 30, 4);
    const bar = new TradeAggregator('1d', { time: day, open: 100, high: 110, low: 90, close: 105, volume: 10 });
    bar.settled({ time: day, open: 99, high: 120, low: 80, close: 103, volume: 1000 });
    expect(bar.add(104, 1, day + 60_000)).toMatchObject({ open: 99, high: 120, low: 80, close: 104, volume: 1001 });
  });
});

describe('settleDays', () => {
  const close = Date.UTC(2026, 9, 30, 20);
  const session = { nightOpen: close - 16 * 3_600_000, preOpen: close - 16 * 3_600_000, open: close - 6.5 * 3_600_000, close, postClose: close + 4 * 3_600_000 };
  const next = { ...session, close: close + 86_400_000, nightOpen: session.nightOpen + 86_400_000, preOpen: session.preOpen + 86_400_000, open: session.open + 86_400_000, postClose: session.postClose + 86_400_000 };

  it('takes the day from history after the close and again after after-hours, for each session', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(close - 60_000);
    const settle = vi.fn(async () => {});
    const stop = settleDays(new RegularSessions(async () => [session, next]), settle);
    await vi.advanceTimersByTimeAsync(16 * 60_000);
    expect(settle).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(settle).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(4 * 3_600_000);
    expect(settle).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(86_400_000);
    expect(settle).toHaveBeenCalledTimes(4);
    stop();
    await vi.advanceTimersByTimeAsync(2 * 86_400_000);
    expect(settle).toHaveBeenCalledTimes(4);
    vi.useRealTimers();
  });

  it('asks the calendar again after a failure, rather than giving up', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(close - 60_000);
    let up = false;
    const load = async () => {
      if (!up) {
        throw new Error('down');
      }
      return [session];
    };
    const settle = vi.fn(async () => {});
    const stop = settleDays(new RegularSessions(load), settle);
    await vi.advanceTimersByTimeAsync(1000);
    up = true;
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    stop();
    expect(settle).toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('also settles a chart opened just after the close', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(close + 5 * 60_000);
    const settle = vi.fn(async () => {});
    const stop = settleDays(new RegularSessions(async () => [session]), settle);
    await vi.advanceTimersByTimeAsync(11 * 60_000 + 1000);
    expect(settle).toHaveBeenCalledTimes(1);
    stop();
    vi.useRealTimers();
  });
});

describe('RegularSessions', () => {
  const open = Date.UTC(2026, 10, 27, 14, 30);
  const halfDayClose = Date.UTC(2026, 10, 27, 18);
  const session = { nightOpen: open - 19_800_000, preOpen: open - 19_800_000, open, close: halfDayClose, postClose: halfDayClose + 14_400_000 };

  it('takes a trade inside a session, by the calendar’s own close on a half day', async () => {
    const regular = new RegularSessions(async () => [session], open);
    await Promise.resolve();
    await Promise.resolve();
    expect(regular.has(open)).toBe(true);
    expect(regular.has(halfDayClose - 1)).toBe(true);
    expect(regular.has(halfDayClose)).toBe(false);
    expect(regular.has(open - 1)).toBe(false);
  });

  it('leaves an extended-hours trade out of a daily bar', async () => {
    const regular = new RegularSessions(async () => [session], open);
    await Promise.resolve();
    await Promise.resolve();
    const day = Date.UTC(2026, 10, 27, 5);
    const bar = new TradeAggregator('1d', { time: day, open: 100, high: 110, low: 90, close: 105, volume: 10 }, (t) => regular.has(t));
    expect(bar.add(120, 5, halfDayClose + 60_000)).toBeNull();
    expect(bar.add(106, 1, open + 60_000)).toMatchObject({ high: 110, close: 106, volume: 11 });
  });

  it('counts extended hours for intraday bars, and nothing stamped outside them', async () => {
    const regular = new RegularSessions(async () => [session], open);
    await Promise.resolve();
    await Promise.resolve();
    expect(regular.trading(session.preOpen)).toBe(true);
    expect(regular.trading(session.postClose - 1)).toBe(true);
    expect(regular.trading(session.postClose)).toBe(false);
  });

  it('doesn\u2019t freeze an intraday chart when the calendar can\u2019t be had', async () => {
    const regular = new RegularSessions(async () => null, open);
    await Promise.resolve();
    expect(regular.trading(open)).toBe(true);
  });

  it('takes nothing until the calendar has answered, and asks again after a failure', async () => {
    const load = vi.fn(async () => {
      throw new Error('down');
    });
    const regular = new RegularSessions(load, open);
    await Promise.resolve();
    await Promise.resolve();
    expect(regular.has(open)).toBe(false);
    expect(regular.has(open + 1000)).toBe(false);
    expect(load).toHaveBeenCalledTimes(1);
    regular.has(open + 60_000);
    expect(load).toHaveBeenCalledTimes(2);
  });
});

