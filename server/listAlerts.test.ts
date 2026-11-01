import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AlertEvent } from '../shared/alerts.ts';
import type { ListAlert } from '../shared/listAlerts.ts';
import type { Candle } from '../src/data/types.ts';
import { ruleFor } from '../src/indicators/rules.ts';
import { closed, ListAlertService, parseListAlerts } from './listAlerts.ts';

const HOUR = 3_600_000;
const T0 = Date.parse('2026-10-20T00:00:00Z');

// Hourly closes per symbol, revealed up to the clock: each bar is published once its hour is over.
function feed(closes: Record<string, number[]>, clock: { now: number }) {
  return {
    fetchCandles: async (symbol: string) =>
      closes[symbol]
        .map((close, i): Candle => ({ time: T0 + i * HOUR, open: close, high: close, low: close, close, volume: 1 }))
        .filter((c) => c.time <= clock.now),
    subscribeCandles: () => () => {},
  };
}

const alert = (over: Partial<ListAlert> = {}): ListAlert => ({
  id: 'a',
  listId: 'l',
  listName: 'Crypto',
  symbols: ['BINANCE:AAA', 'BINANCE:BBB'],
  rule: ruleFor('sma', { length: 3 }, { kind: 'price' }, 'crosses-above', { kind: 'plot', plot: 0 }),
  interval: '1h',
  active: true,
  created: 0,
  ...over,
});

function setup(closes: Record<string, number[]>, alerts: ListAlert[]) {
  const clock = { now: T0 };
  const events: AlertEvent[] = [];
  const service = new ListAlertService(mkdtempSync(join(tmpdir(), 'tickr-list-')), () => feed(closes, clock), (e) => events.push(e), () => clock.now);
  service.replace(alerts);
  const at = async (hour: number) => {
    clock.now = T0 + hour * HOUR + 30_000;
    await service.tick();
  };
  return { events, at };
}

describe('watchlist alerts', () => {
  it('fires for the symbols whose closed bar crosses, once, and not for history from before', async () => {
    const flat = [10, 10, 10, 10, 10, 10, 10, 10];
    const { events, at } = setup({ 'BINANCE:AAA': [10, 10, 10, 9, 9, 12, 13, 14], 'BINANCE:BBB': flat }, [alert()]);
    await at(5);
    expect(events).toEqual([]);
    await at(6);
    expect(events.map((e) => [e.symbol, e.price])).toEqual([['BINANCE:AAA', 12]]);
    expect(events[0].text).toBe('AAA Price crosses above SMA 3 · 1h (Crypto)');
    await at(6.5);
    await at(7);
    expect(events).toHaveLength(1);
  });

  it('fires "above" rules when they start to hold, not on every bar after', async () => {
    const rule = ruleFor('sma', { length: 3 }, { kind: 'price' }, 'above', { kind: 'plot', plot: 0 });
    const { events, at } = setup({ 'BINANCE:AAA': [10, 10, 10, 9, 9, 12, 13, 14, 15] }, [alert({ rule, symbols: ['BINANCE:AAA'] })]);
    for (const h of [5, 6, 7, 8]) {
      await at(h);
    }
    expect(events.map((e) => e.price)).toEqual([12]);
  });

  it('checks the bars that closed while the server was off, and says so once', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tickr-list-'));
    const closes = { 'BINANCE:AAA': [10, 10, 10, 10, 10, 20, 20, 20, 20, 20] };
    const clock = { now: T0 + 4 * HOUR + 30_000 };
    const one = alert({ symbols: ['BINANCE:AAA'] });
    const before = new ListAlertService(dir, () => feed(closes, clock), () => {}, () => clock.now);
    before.replace([one]);
    await before.tick();
    await before.flush();
    const events: AlertEvent[] = [];
    clock.now = T0 + 9 * HOUR + 30_000;
    const after = new ListAlertService(dir, () => feed(closes, clock), (e) => events.push(e), () => clock.now);
    after.replace([one]);
    await after.tick();
    expect(events).toHaveLength(1);
    expect(events[0].price).toBe(20);
    expect(events[0].text).toContain('2026-10-20 05:00 UTC');
    await after.tick();
    expect(events).toHaveLength(1);
  });

  it('doesn’t report what happened while an alert was paused', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tickr-list-'));
    const closes = { 'BINANCE:AAA': [10, 10, 10, 10, 10, 20, 20, 20, 20, 20] };
    const clock = { now: T0 + 4 * HOUR + 30_000 };
    const one = alert({ symbols: ['BINANCE:AAA'] });
    const events: AlertEvent[] = [];
    const service = new ListAlertService(dir, () => feed(closes, clock), (e) => events.push(e), () => clock.now);
    service.replace([one]);
    await service.tick();
    service.replace([{ ...one, active: false }]);
    clock.now = T0 + 9 * HOUR + 30_000;
    service.replace([one]);
    await service.tick();
    expect(events).toEqual([]);
  });

  it('skips paused alerts', async () => {
    const { events, at } = setup({ 'BINANCE:AAA': [10, 10, 10, 9, 9, 12, 13] }, [alert({ active: false, symbols: ['BINANCE:AAA'] })]);
    await at(5);
    await at(6);
    expect(events).toEqual([]);
  });

  it('keeps the good alerts when one saved row is invalid, and a copy of the file as it was', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tickr-list-alerts-'));
    const path = join(dir, 'list-alerts.json');
    const saved = JSON.stringify([alert({ id: 'good' }), alert({ id: 'gone', rule: { id: 'removed-indicator' } as never })]);
    writeFileSync(path, saved);

    const service = new ListAlertService(dir, () => feed({}, { now: 0 }), () => {});

    expect(service.list().map((a) => a.id)).toEqual(['good']);
    const copies = readdirSync(dir).filter((f) => f.startsWith('list-alerts.json.invalid-'));
    expect(copies).toHaveLength(1);
    expect(readFileSync(join(dir, copies[0]), 'utf8')).toBe(saved);
  });

  it('accepts only well-formed alerts', () => {
    expect(parseListAlerts([alert()])).toHaveLength(1);
    expect(() => parseListAlerts([alert({ interval: '7q' as never })])).toThrow();
    expect(() => parseListAlerts([alert({ rule: { id: 'nope' } as never })])).toThrow();
    expect(() => parseListAlerts([alert(), alert()])).toThrow();
    expect(() => parseListAlerts([alert({ symbols: ['AAPL'] })])).toThrow();
  });
});

describe('closed bars', () => {
  const day = (time: number): Candle => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 });
  it('closes a US stock’s day at the 4 pm close and other bars at the end of their period', () => {
    const monday = Date.parse('2026-10-19T04:00:00Z');
    expect(closed('NASDAQ:AAPL', day(monday), 86_400_000, Date.parse('2026-10-19T19:59:00Z'))).toBe(false);
    expect(closed('NASDAQ:AAPL', day(monday), 86_400_000, Date.parse('2026-10-19T20:01:00Z'))).toBe(true);
    expect(closed('BINANCE:BTCUSDT', day(Date.parse('2026-10-19T00:00:00Z')), 86_400_000, Date.parse('2026-10-19T23:59:00Z'))).toBe(false);
    expect(closed('BINANCE:BTCUSDT', day(Date.parse('2026-10-19T00:00:00Z')), 86_400_000, Date.parse('2026-10-20T00:01:00Z'))).toBe(true);
  });
});
