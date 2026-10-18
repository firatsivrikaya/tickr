import { describe, expect, it } from 'vitest';
import { AlertEngine, REPEAT_COOLDOWN_MS, triggered, type Alert } from './alerts';

describe('triggered', () => {
  it('detects crossings in either direction, including touching the level', () => {
    expect(triggered('cross', 100, 99, 100)).toBe(true);
    expect(triggered('cross', 100, 101, 99)).toBe(true);
    expect(triggered('cross', 100, 101, 102)).toBe(false);
    expect(triggered('crossUp', 100, 101, 99)).toBe(false);
    expect(triggered('crossDown', 100, 101, 99)).toBe(true);
  });

  it('needs a previous price before a crossing can fire', () => {
    expect(triggered('cross', 100, undefined, 150)).toBe(false);
  });

  it('fires level conditions on any price beyond the level', () => {
    expect(triggered('above', 100, undefined, 100.01)).toBe(true);
    expect(triggered('below', 100, 50, 100)).toBe(false);
  });
});

describe('AlertEngine', () => {
  const alert = (over: Partial<Alert>): Alert => ({
    id: 'a',
    symbol: 'BINANCE:BTCUSDT',
    condition: 'cross',
    price: 100,
    repeat: false,
    active: true,
    created: 0,
    ...over,
  });

  it('tracks the previous price per symbol', () => {
    const fired: string[] = [];
    const engine = new AlertEngine((a) => fired.push(a.id));
    const alerts = [alert({ id: 'btc' }), alert({ id: 'eth', symbol: 'BINANCE:ETHUSDT' })];
    engine.check(alerts, 'BINANCE:BTCUSDT', 99);
    engine.check(alerts, 'BINANCE:ETHUSDT', 101);
    engine.check(alerts, 'BINANCE:BTCUSDT', 101);
    expect(fired).toEqual(['btc']);
  });

  it('skips paused alerts and rate-limits repeating ones', () => {
    const fired: number[] = [];
    const engine = new AlertEngine((_, __, now) => fired.push(now));
    const repeating = alert({ condition: 'above', repeat: true });
    engine.check([repeating, alert({ id: 'off', condition: 'above', active: false })], repeating.symbol, 101, 1000);
    repeating.fired = 1000;
    engine.check([repeating], repeating.symbol, 102, 1000 + REPEAT_COOLDOWN_MS - 1);
    engine.check([repeating], repeating.symbol, 102, 1000 + REPEAT_COOLDOWN_MS);
    expect(fired).toEqual([1000, 1000 + REPEAT_COOLDOWN_MS]);
  });
});
