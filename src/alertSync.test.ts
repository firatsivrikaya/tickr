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
let puts: Alert[][];
let subscribed: string[][];

const feed = {
  subscribeTickers: (symbols: string[]) => {
    subscribed.push(symbols);
    return () => subscribed.push([]);
  },
} as unknown as DataFeed;

const sync = () =>
  new AlertSync(feed, {
    onChange: () => {},
    onFire: () => {},
    onError: () => {},
    onValues: () => {},
    onServer: () => {},
    scriptSource: async () => undefined,
  });

beforeEach(() => {
  vi.useFakeTimers();
  storage = new Map([['tickr:alerts:migrated', '1']]);
  server = { up: false, alerts: [] };
  puts = [];
  subscribed = [];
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
    if (init?.method === 'PUT') {
      server.alerts = JSON.parse(String(init.body)) as Alert[];
      puts.push(server.alerts);
      return Response.json({ alerts: server.alerts, missingScripts: [] });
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
    expect(puts).toEqual([]);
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
    expect(puts).toHaveLength(1);
    expect(s.alerts.map((a) => a.id)).toEqual(['a', 'c', 'd', 'e']);
    expect(s.alerts[0]).toEqual(fired);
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
});
