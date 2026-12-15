import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Alert } from './alerts';
import type { DataFeed } from './data/types';

vi.mock('./data/serverStream', () => ({ serverStream: { wantAlerts: () => {}, on: () => {} } }));

const { AlertSync } = await import('./alertSync');

const alert = (id: string, price = 100): Alert => ({
  id,
  symbol: 'BINANCE:BTCUSDT',
  condition: 'cross',
  price,
  repeat: false,
  active: true,
  created: 1,
});

let storage: Map<string, string>;
let server: { up: boolean; status?: number; alerts: Alert[] };
let changes: { set: Alert[]; remove: string[] }[];
let subscribed: string[][];
let tick: (price: number) => void;
let fires: number;

const feed = {
  subscribeTickers: (symbols: string[], onTick: (t: { symbol: string; price: number }) => void) => {
    subscribed.push(symbols);
    tick = (price) => onTick({ symbol: 'BINANCE:BTCUSDT', price });
    return () => subscribed.push([]);
  },
} as unknown as DataFeed;

const sync = () =>
  new AlertSync(feed, {
    onChange: () => {},
    onFire: () => fires++,
    onError: () => {},
    onValues: () => {},
    onServer: () => {},
    scriptSource: async () => undefined,
  });

beforeEach(() => {
  vi.useFakeTimers();
  storage = new Map([['tickr:alerts:migrated', '1']]);
  server = { up: false, alerts: [] };
  changes = [];
  subscribed = [];
  fires = 0;
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => void storage.set(k, v),
  });
  vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
    if (!server.up) {
      throw new TypeError('Failed to fetch');
    }
    if (server.status) {
      return new Response('<!doctype html>', { status: server.status });
    }
    if (init?.method === 'PATCH') {
      changes.push(JSON.parse(String(init.body)) as { set: Alert[]; remove: string[] });
      return Response.json({ missingScripts: [] });
    }
    return Response.json({ alerts: server.alerts, log: [] });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('alert evaluation without the server', () => {
  it('evaluates locally while the server is away and hands over when it answers', async () => {
    storage.set('tickr:alerts:v1', JSON.stringify([alert('a')]));
    server.alerts = [alert('a')];
    const s = sync();
    await s.start();
    expect(s.mode).toBe('local');
    expect(subscribed).toEqual([['BINANCE:BTCUSDT']]);

    server.up = true;
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.mode).toBe('server');
    expect(subscribed.at(-1)).toEqual([]);
    expect(changes).toEqual([]);
  });

  it('carries over what the tab changed while alone, and keeps the server’s other alerts', async () => {
    storage.set('tickr:alerts:v1', JSON.stringify([alert('a'), alert('b'), alert('c')]));
    server.alerts = [alert('a'), alert('b'), alert('c'), alert('d')];
    const s = sync();
    await s.start();
    const fired = { ...alert('a'), active: false, fired: 5 };
    s.set([fired, s.alerts[2], alert('e')]);

    server.up = true;
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.mode).toBe('server');
    expect(changes).toEqual([{ set: [fired, alert('e')], remove: ['b'] }]);
    expect(s.alerts.map((a) => a.id)).toEqual(['a', 'c', 'd', 'e']);
    expect(s.alerts[0]).toEqual(fired);
  });

  it('runs indicator alerts itself while the server is away', async () => {
    const bars = [8, 8, 8].map((close, i) => ({ time: i * 60_000, open: close, high: close, low: close, close, volume: 1 }));
    let push: (c: (typeof bars)[0]) => void = () => {};
    Object.assign(feed, {
      fetchCandles: async () => bars,
      subscribeCandles: (_s: string, _iv: string, onCandle: typeof push) => {
        push = onCandle;
        return () => {};
      },
    });
    const study = { id: 'sma', params: { length: 2 }, label: 'SMA 2', series: ['SMA'], subject: 0, target: -1, value: 10, interval: '1m', onClose: false };
    storage.set('tickr:alerts:v1', JSON.stringify([{ ...alert('a'), condition: 'above', study }]));
    await sync().start();
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
    push({ ...bars[2], close: 20 });
    await vi.advanceTimersByTimeAsync(0);
    expect(fires).toBe(1);
  });

  it('asks the server before firing alone, and leaves the firing to it when it is back', async () => {
    storage.set('tickr:alerts:v1', JSON.stringify([alert('a')]));
    server.alerts = [alert('a')];
    const s = sync();
    await s.start();
    server.up = true;
    tick(99);
    tick(101);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.mode).toBe('server');
    expect(fires).toBe(0);
    expect(changes).toEqual([]);
  });

  it('fires alone once when the server is still away', async () => {
    storage.set('tickr:alerts:v1', JSON.stringify([alert('a')]));
    const s = sync();
    await s.start();
    tick(99);
    tick(101);
    tick(99);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.mode).toBe('local');
    expect(fires).toBe(1);
    expect(s.alerts[0]).toMatchObject({ active: false, fired: expect.any(Number) });
  });

  it('stays local without retrying on a static deploy', async () => {
    server.up = true;
    server.status = 404;
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const s = sync();
    await s.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.mode).toBe('local');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('turns an alert off when it expires and stops watching its symbol', async () => {
    server.up = true;
    server.status = 404;
    const s = sync();
    await s.start();
    s.set([{ ...alert('a'), expires: Date.now() + 60_000 }]);
    expect(subscribed.at(-1)).toEqual(['BINANCE:BTCUSDT']);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(s.alerts[0].active).toBe(false);
    expect(subscribed.at(-1)).toEqual([]);
    expect(JSON.parse(storage.get('tickr:alerts:v1')!)[0].active).toBe(false);
  });
});

describe('alert changes with the server', () => {
  it('sends only the alerts this tab changed, so its stale copy of the others never overwrites the server', async () => {
    server.up = true;
    server.alerts = [alert('a'), alert('b'), alert('c')];
    const s = sync();
    await s.start();
    const [a, , c] = s.alerts;
    s.set([a, alert('b', 200), c, alert('d')]);
    s.set([a, s.alerts[1], s.alerts[3]]);
    await vi.advanceTimersByTimeAsync(0);
    expect(changes).toEqual([
      { set: [alert('b', 200), alert('d')], remove: [] },
      { set: [], remove: ['c'] },
    ]);
  });
});
