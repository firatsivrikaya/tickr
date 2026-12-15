import { createPublicKey, verify } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAlert, type Alert, type AlertStudy } from '../shared/alerts.ts';
import { hashScript } from '../shared/scripts.ts';
import type { Candle } from '../src/data/types.ts';
import type { BarFeed } from '../src/studyAlerts.ts';
import { AlertService } from './alertService.ts';
import { flushAll } from './jsonFile.ts';
import { createAlertsApi } from './alertsApi.ts';
import type { PriceListener, PriceSource } from './prices.ts';
import { PushService, generateVapid, vapidJwt } from './push.ts';

const tempDir = () => mkdtempSync(join(tmpdir(), 'tickr-test-'));

const alert = (over: Partial<Alert> = {}): Alert => ({
  id: 'a1',
  symbol: 'BINANCE:BTCUSDT',
  condition: 'cross',
  price: 100,
  repeat: false,
  active: true,
  created: 1,
  ...over,
});

class FakeSource implements PriceSource {
  symbols: string[] = [];
  readonly emit: PriceListener;
  constructor(emit: PriceListener) {
    this.emit = emit;
  }
  setSymbols(ids: string[]) {
    this.symbols = ids;
  }
  close() {}
}

const rsiStudy: AlertStudy = {
  id: 'sma',
  params: { length: 2 },
  label: 'SMA 2',
  series: ['SMA'],
  subject: 0,
  target: -1,
  value: 10,
  interval: '1m',
  onClose: false,
};

const SCRIPT = '//@version=5\nindicator("Above")\nplot(close)\nalertcondition(close > 10, "Above 10", "Close is above 10")\n';
const scriptStudy: AlertStudy = {
  id: 'script:abc',
  params: {},
  label: 'Above',
  series: ['Plot', 'Above 10'],
  subject: 1,
  target: -1,
  value: 0.5,
  interval: '1m',
  onClose: false,
  script: hashScript(SCRIPT),
};

function fakeBars(history: Candle[]) {
  let push: (c: Candle) => void = () => {};
  const bars: BarFeed = {
    fetchCandles: vi.fn(async () => history),
    subscribeCandles: (_s, _iv, onCandle) => {
      push = onCandle;
      return () => {};
    },
  };
  return { bars, push: (c: Candle) => push(c) };
}

function service(dataDir = tempDir(), bars?: BarFeed, handoverMs = 0) {
  const sources: Record<string, FakeSource> = {};
  let notified = 0;
  const s = new AlertService({
    bars,
    dataDir,
    handoverMs,
    sources: {
      crypto: (onPrice) => (sources.crypto = new FakeSource(onPrice)),
      us: (onPrice) => (sources.us = new FakeSource(onPrice)),
    },
    notify: async () => notified++,
  });
  return { s, sources, dataDir, notified: () => notified };
}

describe('VAPID', () => {
  it('signs an ES256 JWT that verifies against the public key', () => {
    const vapid = generateVapid();
    const jwt = vapidJwt('https://push.example.com/send/abc', vapid, 'mailto:me@example.com', 1_000_000);
    const [header, claims, signature] = jwt.split('.');
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toEqual({
      aud: 'https://push.example.com',
      exp: 1000 + 12 * 3600,
      sub: 'mailto:me@example.com',
    });
    const raw = Buffer.from(vapid.publicKey, 'base64url');
    expect(raw.length).toBe(65);
    expect(raw[0]).toBe(4);
    const key = createPublicKey({
      key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') },
      format: 'jwk',
    });
    const sig = Buffer.from(signature, 'base64url');
    expect(sig.length).toBe(64);
    expect(verify('sha256', Buffer.from(`${header}.${claims}`), { key, dsaEncoding: 'ieee-p1363' }, sig)).toBe(true);
  });

  it('keeps its key across restarts and drops gone subscriptions', async () => {
    const dir = tempDir();
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const send = (async (url: string, init: { headers: Record<string, string> }) => {
      calls.push({ url, headers: init.headers });
      return new Response(null, { status: url.includes('gone') ? 410 : 201 });
    }) as unknown as typeof fetch;
    const push = new PushService(dir, 'mailto:me@example.com', send);
    await push.add({ endpoint: 'https://push.example.com/ok' });
    await push.add({ endpoint: 'https://push.example.com/gone' });
    expect(await push.notify()).toBe(1);
    expect(push.count).toBe(1);
    expect(calls[0].headers.Authorization).toMatch(new RegExp(`^vapid t=[\\w-]+\\.[\\w-]+\\.[\\w-]+, k=${push.publicKey}$`));
    expect(calls[0].headers.TTL).toBe('86400');
    await push.flush();
    const again = new PushService(dir, 'mailto:me@example.com', send);
    expect(again.publicKey).toBe(push.publicKey);
    expect(again.count).toBe(1);
  });
});

describe('AlertService', () => {
  it('fires a cross that happened while it was down', async () => {
    const dir = tempDir();
    const first = service(dir);
    first.s.replace([alert({ condition: 'crossUp', price: 100 })]);
    first.sources.crypto.emit('BINANCE:BTCUSDT', 99);
    first.s.close();
    await flushAll();
    const second = service(dir);
    second.sources.crypto.emit('BINANCE:BTCUSDT', 101);
    expect(second.s.snapshot().log).toHaveLength(1);
    second.s.close();
  });

  it('doesn\u2019t fire on the first price it ever sees', async () => {
    const { s, sources } = service();
    s.replace([alert({ condition: 'crossUp', price: 100 })]);
    sources.crypto.emit('BINANCE:BTCUSDT', 101);
    expect(s.snapshot().log).toHaveLength(0);
  });

  it('subscribes each market source to its active alert symbols', () => {
    const { s, sources } = service();
    s.replace([
      alert({ id: 'a', symbol: 'BINANCE:BTCUSDT' }),
      alert({ id: 'b', symbol: 'NASDAQ:AAPL' }),
      alert({ id: 'c', symbol: 'BINANCE:ETHUSDT', active: false }),
    ]);
    expect(sources.crypto.symbols).toEqual(['BINANCE:BTCUSDT']);
    expect(sources.us.symbols).toEqual(['NASDAQ:AAPL']);
  });

  it('fires from live prices, persists the result, broadcasts and pushes', async () => {
    const { s, sources, dataDir, notified } = service();
    const events: string[] = [];
    s.subscribe((event) => events.push(event));
    s.replace([alert({ message: 'note' })]);
    sources.crypto.emit('BINANCE:BTCUSDT', 99);
    sources.crypto.emit('BINANCE:BTCUSDT', 101);
    const { alerts, log } = s.snapshot();
    expect(alerts[0].active).toBe(false);
    expect(alerts[0].fired).toBeTypeOf('number');
    expect(log[0]).toMatchObject({ alertId: 'a1', text: 'BTCUSDT crossing 100.00', price: 101, message: 'note' });
    expect(events).toEqual(['alerts', 'fired', 'alerts']);
    expect(notified()).toBe(1);
    expect(sources.crypto.symbols).toEqual([]);

    await s.flush();
    expect(JSON.parse(readFileSync(join(dataDir, 'alerts.json'), 'utf8'))[0].active).toBe(false);
    const reloaded = service(dataDir).s.snapshot();
    expect(reloaded.log[0].alertId).toBe('a1');
  });

  it('holds firings just after a start for a returning tab, firing those the tab did not', () => {
    vi.useFakeTimers();
    try {
      const { s, sources, notified } = service(tempDir(), undefined, 10_000);
      s.replace([alert({ id: 'a' }), alert({ id: 'b' })]);
      sources.crypto.emit('BINANCE:BTCUSDT', 99);
      sources.crypto.emit('BINANCE:BTCUSDT', 101);
      expect(notified()).toBe(0);
      s.replace([alert({ id: 'a', active: false, fired: 1 }), alert({ id: 'b' })]);
      vi.advanceTimersByTime(10_000);
      expect(notified()).toBe(1);
      expect(s.snapshot().log.map((e) => e.alertId)).toEqual(['b']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('prices formula alerts from their legs in every market', () => {
    const { s, sources } = service();
    s.replace([alert({ symbol: 'SPREAD:NASDAQ:AAPL/BINANCE:BTCUSDT', price: 0.01 })]);
    expect(sources.crypto.symbols).toEqual(['BINANCE:BTCUSDT']);
    expect(sources.us.symbols).toEqual(['NASDAQ:AAPL']);
    sources.us.emit('NASDAQ:AAPL', 900);
    sources.crypto.emit('BINANCE:BTCUSDT', 100_000);
    expect(s.snapshot().alerts[0].active).toBe(true);
    sources.us.emit('NASDAQ:AAPL', 1100);
    expect(s.snapshot().log[0]).toMatchObject({ text: 'AAPL/BTCUSDT crossing 0.01000', price: 0.011 });
    expect(sources.us.symbols).toEqual([]);
  });

  it('fires line alerts at the line level and names the line', () => {
    const { s, sources } = service();
    const now = Date.now();
    const line = { t1: now - 2 * 3_600_000, p1: 100, t2: now - 3_600_000, p2: 100, reach: 'ray' as const, label: 'ray' };
    s.replace([alert({ price: 100, line })]);
    sources.crypto.emit('BINANCE:BTCUSDT', 99);
    sources.crypto.emit('BINANCE:BTCUSDT', 101);
    expect(s.snapshot().log[0]).toMatchObject({ text: 'BTCUSDT crossing ray (100.00)', price: 101 });
  });

  it('fires indicator alerts from live bars and reports their latest value', async () => {
    const candle = (i: number, close: number): Candle => ({ time: i * 60_000, open: close, high: close, low: close, close, volume: 1 });
    const { bars, push } = fakeBars([candle(0, 8), candle(1, 8), candle(2, 8)]);
    const { s, sources } = service(tempDir(), bars);
    s.replace([alert({ condition: 'crossUp', price: 10, study: rsiStudy })]);
    expect(sources.crypto.symbols).toEqual([]);
    await vi.waitFor(() => expect(s.snapshot().values).toEqual({ a1: 8 }));
    // The forming bar moves to 20: SMA(2) of 8 and 20 is 14, up through 10.
    push(candle(2, 20));
    expect(s.snapshot().log[0]).toMatchObject({ text: 'BTCUSDT SMA 2 crossing up 10.00', price: 20 });
    expect(s.snapshot().alerts[0].active).toBe(false);
    s.close();
  });

  it('fires one with several conditions once, when all of them hold, and watches its price on its bars', async () => {
    const candle = (i: number, close: number): Candle => ({ time: i * 60_000, open: close, high: close, low: close, close, volume: 1 });
    const { bars, push } = fakeBars([candle(0, 8), candle(1, 8), candle(2, 8)]);
    const { s, sources } = service(tempDir(), bars);
    s.replace([alert({ condition: 'below', price: 22, also: [{ condition: 'crossUp', price: 10, study: rsiStudy }] })]);
    expect(sources.crypto.symbols).toEqual([]);
    expect(s.checks()[0].kind).toBe('indicator');
    await vi.waitFor(() => expect(bars.fetchCandles).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r));
    push(candle(2, 30));
    expect(s.snapshot().log).toEqual([]);
    push(candle(2, 20));
    push(candle(2, 20.5));
    expect(s.snapshot().log.map((e) => [e.text, e.price])).toEqual([['BTCUSDT less than 22.00 and SMA 2 crossing up 10.00 (1m)', 20]]);
    s.close();
  });

  it('runs script alerts once the browser has sent the script, and drops scripts no alert uses', async () => {
    const candle = (i: number, close: number): Candle => ({ time: i * 60_000, open: close, high: close, low: close, close, volume: 1 });
    const { bars, push } = fakeBars([candle(0, 8), candle(1, 8), candle(2, 8)]);
    const { s, dataDir } = service(tempDir(), bars);
    const hash = scriptStudy.script!;
    s.replace([alert({ condition: 'crossUp', price: 0.5, study: scriptStudy })]);
    expect(s.missingScripts()).toEqual([hash]);
    expect(() => s.addScript(hash, `${SCRIPT} `)).toThrow("doesn't match");
    s.addScript(hash, SCRIPT);
    expect(s.missingScripts()).toEqual([]);
    await vi.waitFor(() => expect(s.snapshot().values).toEqual({ a1: 0 }));
    push(candle(2, 20));
    expect(s.snapshot().log[0]).toMatchObject({ text: 'BTCUSDT Above: Above 10', price: 20 });
    s.replace([]);
    await s.flush();
    expect(JSON.parse(readFileSync(join(dataDir, 'scripts.json'), 'utf8'))).toEqual({});
    s.close();
  });

  it('turns an alert off when it expires and stops watching its symbol', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    try {
      const { s, sources } = service();
      const events: string[] = [];
      s.subscribe((event) => events.push(event));
      s.replace([alert({ id: 'soon', expires: 1_060_000 }), alert({ id: 'later', symbol: 'NASDAQ:AAPL', expires: 9_000_000 })]);
      expect(sources.crypto.symbols).toEqual(['BINANCE:BTCUSDT']);
      events.length = 0;
      vi.advanceTimersByTime(60_000);
      expect(s.snapshot().alerts.map((a) => [a.id, a.active])).toEqual([['soon', false], ['later', true]]);
      expect(events).toEqual(['alerts']);
      expect(sources.crypto.symbols).toEqual([]);
      expect(sources.us.symbols).toEqual(['NASDAQ:AAPL']);
      s.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it('forgets the last price of symbols it stops watching', () => {
    const { s, sources } = service();
    s.replace([alert()]);
    sources.crypto.emit('BINANCE:BTCUSDT', 90);
    s.replace([alert({ active: false })]);
    s.replace([alert()]);
    sources.crypto.emit('BINANCE:BTCUSDT', 110);
    expect(s.snapshot().log).toEqual([]);
  });
});

describe('what a saved or sent alert can hold', () => {
  it('refuses a condition named after an object method, which would throw when it fired', () => {
    const good: Partial<Alert> = { id: 'a', symbol: 'BINANCE:BTCUSDT', condition: 'crossUp', price: 1, repeat: false, active: true, created: 0 };
    expect(isAlert(good)).toBe(true);
    expect(isAlert({ ...good, condition: 'toString' })).toBe(false);
    expect(isAlert({ ...good, condition: 'constructor' })).toBe(false);
  });

  it.each([
    ['an object for alerts', 'alerts.json', '{}'],
    ['null for alerts', 'alerts.json', 'null'],
    ['null for the log', 'alert-log.json', 'null'],
    ['null for prices', 'alert-prices.json', 'null'],
    ['null for study cursors', 'study-alert-seen.json', 'null'],
  ])('starts with %s on disk', (_, file, text) => {
    const dataDir = tempDir();
    writeFileSync(join(dataDir, file), text);
    const service = new AlertService({ dataDir, sources: {} } as never);
    expect(service.snapshot().log).toEqual([]);
    service.close();
  });

  it('keeps the good alerts from a file with a bad one, and a copy of it as it was', () => {
    const dataDir = tempDir();
    const good = { id: 'a', symbol: 'BINANCE:BTCUSDT', condition: 'crossUp', price: 1, repeat: false, active: true, created: 0 };
    writeFileSync(join(dataDir, 'alerts.json'), JSON.stringify([good, { id: 'b' }]));
    const service = new AlertService({ dataDir, sources: {} } as never);
    expect(service.snapshot().alerts.map((a) => a.id)).toEqual(['a']);
    expect(readdirSync(dataDir).some((f) => f.startsWith('alerts.json.invalid-'))).toBe(true);
    service.close();
  });
});

describe('alert checks', () => {
  it('reports each active alert with the time its symbol last had a price', () => {
    const { s, sources } = service();
    s.change({ set: [alert(), alert({ id: 'quiet', symbol: 'BINANCE:ETHUSDT' }), alert({ id: 'off', active: false })], remove: [] });
    expect(s.checks().map((c) => [c.id, c.checked])).toEqual([['a1', null], ['quiet', null]]);
    const before = Date.now();
    sources.crypto.emit('BINANCE:BTCUSDT', 50);
    const [first, quiet] = s.checks();
    expect(first).toMatchObject({ id: 'a1', kind: 'price', subject: 'BINANCE:BTCUSDT' });
    expect(first.checked).toBeGreaterThanOrEqual(before);
    expect(quiet.checked).toBeNull();
    s.close();
  });
});

describe('alerts API', () => {
  let server: Server | null = null;
  afterEach(() => server?.close());

  async function start() {
    const dir = tempDir();
    const { s } = service(dir);
    const push = new PushService(dir, 'mailto:me@example.com', (async () => new Response(null, { status: 201 })) as unknown as typeof fetch);
    const handle = createAlertsApi(s, push);
    server = createServer((req, res) => {
      void handle(req, res).then((handled) => {
        if (!handled) {
          res.writeHead(418).end();
        }
      });
    });
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    return { base, s, push };
  }

  const patch = (base: string, body: unknown) =>
    fetch(`${base}/api/alerts`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const put = (base: string, alerts: Alert[]) => patch(base, { set: alerts, remove: [] });
  const list = async (base: string) => ((await (await fetch(`${base}/api/alerts`)).json()) as { alerts: Alert[] }).alerts;

  it('validates the alerts a change sets', async () => {
    const { base } = await start();
    expect((await put(base, [alert()])).status).toBe(200);
    expect(await list(base)).toHaveLength(1);
    expect((await put(base, [alert({ price: -1 })])).status).toBe(400);
    expect((await put(base, [alert({ symbol: 'nope' })])).status).toBe(400);
    expect((await put(base, [alert(), alert()])).status).toBe(400);
    expect((await patch(base, [alert()])).status).toBe(400);
    expect((await patch(base, { set: [], remove: [1] })).status).toBe(400);
    expect((await fetch(`${base}/api/alerts`, { method: 'PATCH', body: '{' })).status).toBe(400);
    expect((await fetch(`${base}/api/alerts`, { method: 'PATCH', body: 'x'.repeat(1_100_000) })).status).toBe(413);
  });

  it('changes only the alerts named and keeps the others as the server has them, fired ones included', async () => {
    const { base, s } = await start();
    s.replace([alert({ id: 'a', active: false, fired: 5 }), alert({ id: 'b' }), alert({ id: 'c' })]);
    expect((await patch(base, { set: [alert({ id: 'b', price: 200 }), alert({ id: 'd' })], remove: ['c'] })).status).toBe(200);
    expect((await list(base)).map((a) => [a.id, a.active, a.price, a.fired])).toEqual([
      ['a', false, 100, 5],
      ['b', true, 200, undefined],
      ['d', true, 100, undefined],
    ]);
    expect((await fetch(`${base}/api/alerts`, { method: 'POST' })).status).toBe(405);
    expect((await fetch(`${base}/api/alerts/nope`)).status).toBe(404);
    expect((await fetch(`${base}/elsewhere`)).status).toBe(418);
  });

  it('keeps line alerts through the API, whole', async () => {
    const { base } = await start();
    const line = { t1: 1, p1: 100, t2: 2, p2: 110, reach: 'ray', label: 'ray' };
    expect((await put(base, [alert({ line: line as never })])).status).toBe(200);
    const stored = ((await (await fetch(`${base}/api/alerts`)).json()) as { alerts: Alert[] }).alerts[0];
    expect(stored.line).toEqual(line);
    expect((await put(base, [alert({ expires: 9e12 })])).status).toBe(200);
    expect((await list(base))[0].expires).toBe(9e12);
    expect((await put(base, [alert({ line: { ...line, reach: 'nope' } as never })])).status).toBe(400);
  });

  it('keeps every condition when a tab that only knows the first one saves the alert', async () => {
    const { base } = await start();
    const also = [{ condition: 'above' as const, price: 10, study: rsiStudy }, { condition: 'below' as const, price: 120 }];
    expect((await put(base, [alert({ also })])).status).toBe(200);
    const [stored] = await list(base);
    expect((await put(base, [{ ...stored, price: 105, message: 'edited' }])).status).toBe(200);
    expect(await list(base)).toEqual([{ ...alert({ also }), price: 105, message: 'edited' }]);
    expect((await put(base, [alert({ also: [{ condition: 'above', price: -1 }] })])).status).toBe(400);
  });

  it('keeps indicator alerts through the API, whole', async () => {
    const { base } = await start();
    expect((await put(base, [alert({ study: rsiStudy })])).status).toBe(200);
    const stored = ((await (await fetch(`${base}/api/alerts`)).json()) as { alerts: Alert[] }).alerts[0];
    expect(stored.study).toEqual(rsiStudy);
    expect((await put(base, [alert({ study: { ...rsiStudy, subject: 5 } })])).status).toBe(400);
  });

  it('keeps a script alert\u2019s text inputs, or the server would run it differently from the chart', async () => {
    const { base } = await start();
    const study = { ...rsiStudy, texts: { session: '0930-1600' } };
    expect((await put(base, [alert({ study })])).status).toBe(200);
    const stored = ((await (await fetch(`${base}/api/alerts`)).json()) as { alerts: Alert[] }).alerts[0];
    expect(stored.study?.texts).toEqual({ session: '0930-1600' });
  });

  it('takes an alert on a formula, and not on something that only looks like one', async () => {
    const { base } = await start();
    expect((await put(base, [alert({ symbol: 'SPREAD:BINANCE:BTCUSDT/BINANCE:ETHUSDT' })])).status).toBe(200);
    expect((await put(base, [alert({ symbol: 'SPREAD:' })])).status).toBe(400);
  });

  it('asks for the scripts its alerts run and accepts only the text that matches', async () => {
    const { base } = await start();
    const hash = scriptStudy.script!;
    const res = await put(base, [alert({ condition: 'crossUp', price: 0.5, study: scriptStudy })]);
    expect(((await res.json()) as { missingScripts: string[] }).missingScripts).toEqual([hash]);
    const upload = (h: string, source: unknown) =>
      fetch(`${base}/api/scripts/${h}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source }) });
    expect((await upload(hash, 'plot(close)')).status).toBe(400);
    expect((await upload(hashScript('nonsense('), 'nonsense(')).status).toBe(422);
    expect((await upload(hash, SCRIPT)).status).toBe(200);
    expect((await fetch(`${base}/api/scripts/${hash}`)).status).toBe(405);
    const again = await put(base, [alert({ condition: 'crossUp', price: 0.5, study: scriptStudy })]);
    expect(((await again.json()) as { missingScripts: string[] }).missingScripts).toEqual([]);
    expect((await put(base, [alert({ study: { ...scriptStudy, script: 'nope' } })])).status).toBe(400);
    expect((await put(base, [alert({ study: { ...scriptStudy, script: undefined } })])).status).toBe(400);
    expect((await put(base, [alert({ study: { ...scriptStudy, target: 0 } })])).status).toBe(400);
  });

  it('stores push subscriptions and serves the key', async () => {
    const { base, push } = await start();
    expect(((await (await fetch(`${base}/api/push/key`)).json()) as { key: string }).key).toBe(push.publicKey);
    const sub = (endpoint: string, method = 'POST') =>
      fetch(`${base}/api/push/subscription`, { method, body: JSON.stringify({ endpoint, keys: { p256dh: 'x', auth: 'y' } }) });
    expect((await sub('http://insecure.example.com')).status).toBe(400);
    expect((await sub('https://push.example.com/1')).status).toBe(201);
    expect(push.count).toBe(1);
    expect((await sub('https://push.example.com/1', 'DELETE')).status).toBe(200);
    expect(push.count).toBe(0);
  });

  it('streams a snapshot and fired events', async () => {
    const { base, s } = await start();
    s.replace([alert({ condition: 'above' })]);
    const res = await fetch(`${base}/api/alerts/stream`);
    const reader = res.body!.getReader();
    const text = async () => new TextDecoder().decode((await reader.read()).value);
    let received = '';
    while (!received.includes('event: snapshot')) {
      received += await text();
    }
    expect(received).toContain('"condition":"above"');
    s.replace([alert({ condition: 'above', price: 50 })]);
    received = '';
    while (!received.includes('event: alerts')) {
      received += await text();
    }
    expect(received).toContain('"price":50');
    await reader.cancel();
  });
});
