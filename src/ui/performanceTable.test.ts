import { describe, expect, it, vi } from 'vitest';
import type { Candle, Ticker } from '../data/types';

vi.mock('../pine/bundled/technical-ratings.pine?raw', () => ({ default: '' }));
const { against, averageOf, ratingWord, statsOf, valuesOf } = await import('./performanceTable');

const DAY = 86_400_000;
const now = Date.parse('2026-12-23T15:00:00Z');
const daily = (closes: number[], volume = 10): Candle[] =>
  closes.map((close, i) => ({ time: Date.parse('2026-12-23T00:00:00Z') - (closes.length - 1 - i) * DAY, open: close, high: close + 1, low: close - 1, close, volume }));
const ticker = (price: number, changePct: number): Ticker => ({ symbol: 'X', price, change: 0, changePct });

describe('the performance table', () => {
  const flat = Array.from({ length: 400 }, () => 100);

  it('measures every span from the live price', () => {
    const closes = [...flat];
    closes[399 - 7] = 80;
    const v = valuesOf(statsOf('NASDAQ:AAPL', daily(closes), now), ticker(120, 2), 0.3);
    expect(v.span0).toBeCloseTo(0.5);
    expect(v.span1).toBeCloseTo(0.2);
    expect(v).toMatchObject({ price: 120, today: 0.02, rating: 0.3 });
    expect(v.range).toBe(1);
  });

  it('leaves out what a young symbol has no history for', () => {
    const v = valuesOf(statsOf('NASDAQ:NEW', daily(flat.slice(0, 20)), now), undefined, undefined);
    expect(v.span0).toBe(0);
    expect(v).toMatchObject({ price: 100, today: null, span2: null, span5: null, volatility: null, rating: null });
    expect(statsOf('NASDAQ:NEW', [], now)).toBeNull();
    expect(valuesOf(null, undefined, null).price).toBeNull();
  });

  it('gives volatility as a yearly figure, without the day still going on', () => {
    const swings: number[] = Array.from({ length: 60 }, (_, i) => (i % 2 ? 101 : 100));
    swings[59] = 500;
    const move = Math.log(1.01);
    const daily30 = move * Math.sqrt(30 / 29);
    expect(statsOf('NASDAQ:X', daily(swings), now)!.volatility).toBeCloseTo(daily30 * Math.sqrt(252), 6);
    expect(statsOf('BINANCE:XUSDT', daily(swings), now)!.volatility).toBeCloseTo(daily30 * Math.sqrt(365), 6);
  });

  it('counts what is traded only where that is in dollars', () => {
    expect(statsOf('NASDAQ:X', daily(flat), now)!.traded).toBe(1000);
    expect(statsOf('BINANCE:BTCUSDT.P', daily(flat), now)!.traded).toBe(1000);
    expect(statsOf('BINANCE:ETHBTC', daily(flat), now)!.traded).toBeNull();
    expect(statsOf('INDEX:SPX', daily(flat, 0), now)!.traded).toBeNull();
  });

  it('averages what is known and sets it against the index', () => {
    const a = { ...valuesOf(null, ticker(1, 3), 0.6), span0: 0.1 };
    const b = { ...valuesOf(null, ticker(1, 1), null), span0: null };
    const mean = averageOf([a, b]);
    expect(mean.today).toBeCloseTo(0.02);
    expect(mean).toMatchObject({ span0: 0.1, rating: 0.6, span1: null });
    const over = against(a, b);
    expect(over.today).toBeCloseTo(0.02);
    expect(over).toMatchObject({ span0: null, rating: 0.6, price: 1 });
  });

  it('names ratings as the indicator does', () => {
    expect([0.51, 0.5, 0.1, -0.1, -0.5, -0.51].map(ratingWord)).toEqual(['Strong buy', 'Buy', 'Neutral', 'Neutral', 'Sell', 'Strong sell']);
  });
});
