import { describe, expect, it } from 'vitest';
import { TradeAggregator } from './aggregate';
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

describe('symbol ids', () => {
  it('parses market and exchange', () => {
    expect(parseSymbol('NASDAQ:AAPL')).toEqual({ exchange: 'NASDAQ', ticker: 'AAPL', market: 'us' });
    expect(parseSymbol('BINANCE:BTCUSDT').market).toBe('crypto');
    expect(qualify('ETHUSDT')).toBe('BINANCE:ETHUSDT');
    expect(qualify('NYSE:BRK.B')).toBe('NYSE:BRK.B');
  });
});
