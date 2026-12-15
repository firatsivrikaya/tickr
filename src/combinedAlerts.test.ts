import { describe, expect, it, vi } from 'vitest';
import { AlertEngine, describeAlert, isAlert, type Alert, type AlertLine, type AlertStudy, type AlertTerm } from './alerts';
import type { Candle, ConnectionState } from './data/types';
import { StudyAlerts, type BarFeed } from './studyAlerts';

const M = 60_000;
const T0 = Date.UTC(2026, 9, 18, 12);
// The average of one bar is its close, so a condition on it reads as one on the bar.
const sma = (interval: string, over: Partial<AlertStudy> = {}): AlertStudy => ({
  id: 'sma',
  params: { length: 1 },
  label: 'SMA 1',
  series: ['SMA'],
  subject: 0,
  target: -1,
  value: 10,
  interval,
  onClose: true,
  ...over,
});
const on = (condition: AlertTerm['condition'], study: AlertStudy): AlertTerm => ({ condition, price: study.value ?? 0, study });
const alert = (first: AlertTerm, also: AlertTerm[], over: Partial<Alert> = {}): Alert => ({
  id: 'a',
  symbol: 'BINANCE:BTCUSDT',
  repeat: false,
  active: true,
  created: 0,
  ...first,
  also,
  ...over,
});

const MS: Record<string, number> = { '1m': M, '5m': 5 * M };
const bars = (interval: string, closes: number[]): Candle[] =>
  closes.map((close, i) => ({ time: T0 + i * MS[interval], open: close, high: close, low: close, close, volume: 1 }));

async function run(alerts: Alert[], history: Record<string, number[]>, { seen = new Map<string, number>(), now = T0 } = {}) {
  const push: Record<string, (c: Candle) => void> = {};
  const state: Record<string, (s: ConnectionState) => void> = {};
  const clock = { now };
  const fired: [string, number][] = [];
  const feed: BarFeed = {
    fetchCandles: vi.fn(async (_s, interval) => bars(interval, history[interval])),
    subscribeCandles: vi.fn((_s, interval, onCandle, onState) => {
      push[interval] = onCandle;
      state[interval] = onState!;
      return () => {};
    }),
  };
  let list = alerts;
  const engine: StudyAlerts = new StudyAlerts(feed, {
    seen,
    now: () => clock.now,
    onFire: (a, price, at) => {
      fired.push([a.id, price]);
      list = list.map((x) => (x.id === a.id ? { ...x, fired: at, active: x.repeat } : x));
      engine.setAlerts(list);
    },
  });
  engine.setAlerts(list);
  await vi.waitFor(() => expect(Object.keys(push)).toHaveLength(Object.keys(history).length));
  const tick = (interval: string, i: number, close: number, at = T0 + i * MS[interval] + 1000) => {
    clock.now = at;
    push[interval]({ ...bars(interval, Array(i + 1).fill(close))[i] });
  };
  return { engine, fired, seen, tick, state, history };
}

describe('conditions that must hold together', () => {
  it('fires when all hold at a close of the shortest timeframe, and not while one fails', async () => {
    const a = alert(on('above', sma('1m')), [on('above', sma('1m', { params: { length: 2 }, value: 15 }))]);
    const { fired, tick } = await run([a], { '1m': [8, 8, 8] });
    tick('1m', 3, 12);
    tick('1m', 4, 30);
    expect(fired).toEqual([]);
    tick('1m', 5, 1);
    expect(fired).toEqual([['a', 30]]);
  });

  it('keeps a cross on a longer timeframe in force until its next bar closes', async () => {
    const a = alert(on('crossUp', sma('5m')), [on('above', sma('1m', { value: 20 }))]);
    const { fired, tick } = await run([a], { '1m': [8, 8, 8, 8, 8], '5m': [8, 8] });
    tick('5m', 1, 12);
    tick('1m', 9, 12);
    tick('5m', 2, 12);
    tick('1m', 10, 12);
    tick('1m', 11, 25);
    expect(fired).toEqual([]);
    tick('1m', 12, 25);
    expect(fired).toEqual([['a', 25]]);

    const late = await run([a], { '1m': [8, 8, 8, 8, 8], '5m': [8, 8] });
    late.tick('5m', 1, 12);
    late.tick('5m', 2, 12);
    late.tick('1m', 10, 12);
    late.tick('5m', 3, 12);
    late.tick('1m', 15, 25);
    late.tick('1m', 16, 25);
    expect(late.fired).toEqual([]);
  });

  it('waits for the longer bar that ends at the same moment but arrives after the shorter one', async () => {
    const a = alert(on('above', sma('5m')), [on('crossUp', sma('1m'))]);
    const { fired, tick } = await run([a], { '1m': [8, 8, 8, 8, 8], '5m': [8, 8] });
    tick('1m', 9, 12);
    tick('5m', 1, 12);
    tick('1m', 10, 12);
    expect(fired).toEqual([]);
    tick('5m', 2, 12);
    expect(fired).toEqual([['a', 12]]);
  });

  it('goes ahead without the longer bar when it is late, rather than never firing', async () => {
    const a = alert(on('below', sma('5m')), [on('above', sma('1m'))]);
    const { fired, tick } = await run([a], { '1m': [8, 8, 8, 8, 8], '5m': [8, 8] });
    tick('1m', 9, 12);
    tick('1m', 10, 12);
    expect(fired).toEqual([]);
    tick('1m', 10, 12, T0 + 10 * M + 11_000);
    expect(fired).toEqual([['a', 12]]);
  });

  it('judges price and a drawn line on the same bars', async () => {
    const line: AlertLine = { t1: T0, p1: 20, t2: T0 + 10 * M, p2: 10, reach: 'ray', label: 'trend line' };
    const a = alert({ condition: 'crossUp', price: 12 }, [{ condition: 'above', price: 1, line }, on('above', sma('1m'))]);
    const { fired, tick } = await run([a], { '1m': [8, 8, 8] });
    tick('1m', 3, 16);
    tick('1m', 4, 11);
    tick('1m', 5, 15.5);
    expect(fired).toEqual([]);
    tick('1m', 6, 15.5);
    expect(fired).toEqual([['a', 15.5]]);
  });

  it('repeats once per bar of the shortest timeframe while they hold', async () => {
    const a = alert(on('above', sma('1m')), [on('above', sma('5m', { value: 5 }))], { repeat: true });
    const { fired, tick } = await run([a], { '1m': [8, 8, 8, 8, 8, 8], '5m': [8, 8] });
    tick('1m', 6, 12);
    tick('1m', 6, 13);
    tick('1m', 7, 14);
    tick('1m', 7, 15);
    tick('1m', 8, 4);
    tick('1m', 9, 4);
    expect(fired).toEqual([['a', 13], ['a', 15]]);
  });

  it('on every tick, fires once within a bar, and drops a cross that reversed before the rest held', async () => {
    const live = { onClose: false };
    const a = alert({ condition: 'crossUp', price: 10 }, [on('above', sma('1m', { ...live, params: { length: 2 }, value: 14 }))], { repeat: true });
    const { fired, tick } = await run([a], { '1m': [8, 8, 8] });
    tick('1m', 2, 12);
    tick('1m', 2, 9);
    expect(fired).toEqual([]);
    tick('1m', 2, 21);
    tick('1m', 2, 22, T0 + 2 * M + 59_000);
    expect(fired).toEqual([['a', 21]]);
  });

  it('after downtime, judges each missed bar with the longer bars of its time and fires once for the newest', async () => {
    const a = alert(on('above', sma('1m', { value: 20 })), [on('above', sma('5m'))], { repeat: true });
    const minutes = [8, 8, 8, 8, 8, 8, 25, 8, 8, 8, 8, 25, 26, 8, 8, 8, 25, 8, 8];
    const seen = new Map([['a', T0 + 4 * M]]);
    const { fired, engine } = await run([a], { '1m': minutes, '5m': [8, 12, 8, 8] }, { seen, now: T0 + 60 * M });
    expect(fired).toEqual([['a', 26]]);
    expect(seen.get('a')).toBe(T0 + 17 * M);
    engine.close();

    const restarted = await run([a], { '1m': minutes, '5m': [8, 12, 8, 8] }, { seen, now: T0 + 61 * M });
    expect(restarted.fired).toEqual([]);
  });

  it('does not fire again for a bar it fired on just before a restart', async () => {
    const a = alert(on('above', sma('1m')), [on('above', sma('1m', { value: 5 }))], { repeat: true, fired: T0 + 5 * M + 200 });
    const seen = new Map([['a', T0 + 2 * M]]);
    const { fired } = await run([a], { '1m': [8, 8, 8, 8, 12, 12] }, { seen, now: T0 + 5 * M + 30_000 });
    expect(fired).toEqual([]);
  });

  it('checks the bars missed during a dropped connection once every timeframe is back', async () => {
    const a = alert(on('above', sma('1m')), [on('above', sma('5m'))]);
    const { fired, state, history } = await run([a], { '1m': [8, 8, 8, 8, 8, 8], '5m': [8, 8] });
    state['5m']('closed');
    state['1m']('closed');
    history['1m'] = [8, 8, 8, 8, 8, 8, 8, 8, 8, 8, 12, 8];
    history['5m'] = [8, 12, 8];
    state['1m']('open');
    await new Promise((r) => setTimeout(r, 5));
    expect(fired).toEqual([]);
    state['5m']('open');
    await vi.waitFor(() => expect(fired).toEqual([['a', 12]]));
  });

  it('is judged on each price when nothing in it needs bars', () => {
    const fired: number[] = [];
    const engine = new AlertEngine((_a, price) => fired.push(price));
    const a = alert({ condition: 'crossUp', price: 100 }, [{ condition: 'below', price: 110 }]);
    for (const price of [99, 120, 99, 105]) {
      engine.check([a], 'BINANCE:BTCUSDT', price, T0);
    }
    expect(fired).toEqual([105]);
  });
});

describe('a combined alert’s text and validation', () => {
  const rsi = sma('1h', { id: 'rsi', params: { length: 14 }, label: 'RSI 14', series: ['RSI'], value: 70 });

  it('names every condition, each indicator with its timeframe', () => {
    const line: AlertLine = { t1: 1, p1: 1, t2: 2, p2: 2, reach: 'ray', label: 'trend line' };
    const a = alert({ condition: 'crossUp', price: 100 }, [on('above', rsi), { condition: 'below', price: 120 }, { condition: 'cross', price: 1, line }]);
    expect(describeAlert(a, 'AAPL', '100.00')).toBe(
      'AAPL crossing up 100.00 and RSI 14 greater than 70.00 (1h) and price less than 120.00 and price crossing trend line',
    );
    expect(describeAlert(alert(on('above', rsi), [{ condition: 'below', price: 120 }]), 'AAPL', '')).toBe(
      'AAPL RSI 14 greater than 70.00 (1h) and price less than 120.00',
    );
  });

  it('takes alerts saved before, and refuses a broken extra condition', () => {
    const { also: _, ...plain } = alert({ condition: 'cross', price: 100 }, []);
    expect(isAlert(plain)).toBe(true);
    expect(isAlert({ ...plain, also: [on('above', rsi)] })).toBe(true);
    expect(isAlert({ ...plain, also: [] })).toBe(false);
    expect(isAlert({ ...plain, also: [{ condition: 'constructor', price: 1 }] })).toBe(false);
    expect(isAlert({ ...plain, also: [{ condition: 'above', price: 0 }] })).toBe(false);
    expect(isAlert({ ...plain, also: [{ condition: 'exitChannel', price: 1 }] })).toBe(false);
  });
});
