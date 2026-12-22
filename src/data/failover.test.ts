import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FailoverFeed, type Backup } from './failover';
import { FeedError, type Candle, type ConnectionState, type DataFeed } from './types';

const bar = (close: number): Candle => ({ time: 0, open: close, high: close, low: close, close, volume: 0 });

function source(price: number) {
  const states = new Set<(s: ConnectionState) => void>();
  const candles = new Set<string>();
  const tickers = new Set<string>();
  const feed = {
    fetchCandles: vi.fn(async () => [bar(price)]),
    subscribeCandles: vi.fn((symbol: string, _i, _on, onState?: (s: ConnectionState) => void) => {
      candles.add(symbol);
      if (onState) {
        states.add(onState);
      }
      return () => candles.delete(symbol);
    }),
    subscribeTickers: vi.fn((symbols: string[]) => {
      symbols.forEach((s) => tickers.add(s));
      return () => symbols.forEach((s) => tickers.delete(s));
    }),
    searchSymbols: async () => [],
    covers: (symbol: string) => !symbol.endsWith('.P'),
  };
  return { feed, candles, tickers, state: (s: ConnectionState) => states.forEach((l) => l(s)) };
}

let primary: ReturnType<typeof source>;
let backup: ReturnType<typeof source>;
let reachable: boolean;
let failover: FailoverFeed;

beforeEach(() => {
  vi.useFakeTimers();
  primary = source(100);
  backup = source(101);
  reachable = false;
  failover = new FailoverFeed(primary.feed as unknown as DataFeed, backup.feed as unknown as Backup, {
    name: 'OKX',
    heartbeat: 'BINANCE:BTCUSDT',
    reachable: async () => reachable,
  });
});

afterEach(() => {
  failover.close();
  vi.useRealTimers();
});

describe('FailoverFeed', () => {
  it('moves to the backup at once when the primary refuses this client, for the symbols it covers', async () => {
    primary.feed.fetchCandles.mockRejectedValueOnce(new FeedError('unavailable', 'restricted location', 451));
    expect((await failover.fetchCandles('BINANCE:ETHUSDT', '1h'))[0].close).toBe(101);
    expect(failover.sourceNote('BINANCE:ETHUSDT')).toBe('via OKX');
    expect(failover.sourceNote('BINANCE:ETHUSDT.P')).toBeNull();
    expect((await failover.fetchCandles('BINANCE:ETHUSDT.P', '1h'))[0].close).toBe(100);
  });

  it('moves to the backup while the primary limits or bans this address', async () => {
    primary.feed.fetchCandles.mockRejectedValueOnce(new FeedError('busy', 'Binance asked for a pause.', 429));
    expect((await failover.fetchCandles('BINANCE:ETHUSDT', '1h'))[0].close).toBe(101);
    expect(failover.usingBackup).toBe(true);
  });

  it('stays put when only a background request was skipped', async () => {
    primary.feed.fetchCandles.mockRejectedValueOnce(new FeedError('busy', 'Skipped while Binance requests are busy.'));
    await expect(failover.fetchCandles('BINANCE:ETHUSDT', '1h')).rejects.toThrow('Skipped');
    expect(failover.usingBackup).toBe(false);
  });

  it('passes other failures through without switching', async () => {
    primary.feed.fetchCandles.mockRejectedValueOnce(new FeedError('unavailable', 'Binance: HTTP 503', 503));
    await expect(failover.fetchCandles('BINANCE:ETHUSDT', '1h')).rejects.toThrow('503');
    expect(failover.usingBackup).toBe(false);
  });

  it("switches after the primary's stream is down for 30 s, moving live subscriptions, and back once it answers", async () => {
    const changes = vi.fn();
    failover.onSourceChange(changes);
    failover.subscribeCandles('BINANCE:ETHUSDT', '1m', () => {});
    failover.subscribeTickers(['BINANCE:ETHUSDT', 'BINANCE:ETHUSDT.P'], () => {});
    primary.state('open');
    primary.state('closed');
    vi.advanceTimersByTime(29_000);
    primary.state('connecting');
    expect(failover.usingBackup).toBe(false);
    vi.advanceTimersByTime(1_000);
    expect(failover.usingBackup).toBe(true);
    expect(changes).toHaveBeenCalledTimes(1);
    expect([...backup.candles]).toEqual(['BINANCE:ETHUSDT']);
    expect([...backup.tickers]).toEqual(['BINANCE:ETHUSDT']);
    expect([...primary.tickers]).toEqual(['BINANCE:ETHUSDT.P']);
    expect([...primary.candles]).toEqual(['BINANCE:BTCUSDT']);

    primary.state('open');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(failover.usingBackup).toBe(true);
    reachable = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(failover.usingBackup).toBe(false);
    expect(changes).toHaveBeenCalledTimes(2);
    expect([...backup.candles]).toEqual([]);
    expect([...primary.candles].sort()).toEqual(['BINANCE:BTCUSDT', 'BINANCE:ETHUSDT']);
  });

  it("switches when the primary's requests keep failing for 30 s, even with its stream up", async () => {
    primary.feed.fetchCandles.mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(failover.fetchCandles('BINANCE:ETHUSDT', '1h')).rejects.toThrow('Failed to fetch');
    primary.state('open');
    vi.advanceTimersByTime(30_000);
    expect(failover.usingBackup).toBe(true);
    expect((await failover.fetchCandles('BINANCE:ETHUSDT', '1h'))[0].close).toBe(101);
  });

  it('can be pinned to either source, and handed back to the failover', async () => {
    const changes = vi.fn();
    failover.onSourceChange(changes);
    failover.subscribeCandles('BINANCE:ETHUSDT', '1m', () => {});
    failover.setMode('backup');
    expect(failover.sourceNote('BINANCE:ETHUSDT')).toBe('via OKX');
    expect([...backup.candles]).toEqual(['BINANCE:ETHUSDT']);
    primary.state('open');
    reachable = true;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(failover.usingBackup).toBe(true);

    failover.setMode('primary');
    expect(failover.usingBackup).toBe(false);
    primary.state('closed');
    primary.feed.fetchCandles.mockRejectedValueOnce(new FeedError('unavailable', 'restricted location', 451));
    await expect(failover.fetchCandles('BINANCE:ETHUSDT', '1h')).rejects.toThrow('restricted');
    vi.advanceTimersByTime(60_000);
    expect(failover.usingBackup).toBe(false);

    failover.setMode('auto');
    vi.advanceTimersByTime(30_000);
    expect(failover.usingBackup).toBe(true);
    expect(changes).toHaveBeenCalledTimes(3);
  });

  it('stays on the primary through a short drop', () => {
    failover.subscribeCandles('BINANCE:ETHUSDT', '1m', () => {});
    primary.state('closed');
    vi.advanceTimersByTime(10_000);
    primary.state('open');
    vi.advanceTimersByTime(60_000);
    expect(failover.usingBackup).toBe(false);
  });
});
