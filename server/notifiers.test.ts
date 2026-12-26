import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AlertEvent } from '../shared/alerts.ts';
import { QuietGate } from './quietHours.ts';
import { createNotifiersApi, Notifiers, parseChannel, type Channel } from './notifiers.ts';

const tempDir = () => mkdtempSync(join(tmpdir(), 'tickr-notify-'));
const event: AlertEvent = { alertId: 'a1', symbol: 'NASDAQ:AAPL', text: 'AAPL crossing 200', price: 200.5, time: 1 };
const TOKEN = '123456789:AAHdqTcvCH1vGWJxfSeofSAs0K5PALDsaw';

describe('channels', () => {
  it('accepts well-formed channels and explains bad ones', () => {
    expect(parseChannel({ kind: 'telegram', token: TOKEN, chatId: '-1001234' })).toEqual({
      kind: 'telegram',
      enabled: true,
      token: TOKEN,
      chatId: '-1001234',
    });
    expect(() => parseChannel({ kind: 'telegram', token: 'nope', chatId: '1' })).toThrow('Telegram bot token');
    expect(() => parseChannel({ kind: 'discord', url: 'https://evil.example/api/webhooks/1/x' })).toThrow('webhook URL from Discord');
    expect(parseChannel({ kind: 'ntfy', topic: 'my-alerts' })).toEqual({ kind: 'ntfy', enabled: true, url: 'https://ntfy.sh', topic: 'my-alerts' });
    expect(() => parseChannel({ kind: 'ntfy', topic: 'a b' })).toThrow('topic');
    expect(() => parseChannel({ kind: 'webhook', url: 'ftp://x' })).toThrow('https://');
    expect(() => parseChannel({ kind: 'pager' })).toThrow('Unknown');
  });

  it('sends each service its request, linking to the chart when tickr is public', async () => {
    const sent = new Map<string, RequestInit>();
    const send = (async (url: string, init: RequestInit) => {
      sent.set(url, init);
      return new Response('', { status: 200 });
    }) as typeof fetch;
    const linked = new Notifiers(tempDir(), 'https://t.example/', send, []);
    await linked.add({ kind: 'telegram', enabled: true, token: TOKEN, chatId: '42' });
    await linked.notify(event);
    const tg = sent.get(`https://api.telegram.org/bot${TOKEN}/sendMessage`)!;
    expect(JSON.parse(tg.body as string)).toMatchObject({
      chat_id: '42',
      text: 'AAPL crossing 200\nPrice 200.50\nhttps://t.example/?symbol=NASDAQ%3AAAPL',
    });

    const plain = new Notifiers(tempDir(), null, send, []);
    await plain.add({ kind: 'ntfy', enabled: true, url: 'https://ntfy.sh', topic: 't', token: 'tk' });
    await plain.add({ kind: 'webhook', enabled: true, url: 'https://h.example/x' });
    await plain.notify({ ...event, message: 'Breakout' });
    const ntfy = sent.get('https://ntfy.sh')!;
    expect(JSON.parse(ntfy.body as string)).toMatchObject({ topic: 't', title: 'AAPL crossing 200', message: 'Breakout' });
    expect(ntfy.headers).toMatchObject({ Authorization: 'Bearer tk' });
    expect(JSON.parse(sent.get('https://h.example/x')!.body as string)).toEqual({ type: 'alert', ...event, message: 'Breakout' });
  });
});

describe('Notifiers', () => {
  it('sends text any language writes through ntfy, which a header couldn\u2019t carry', async () => {
    const sent = new Map<string, RequestInit>();
    const send = (async (url: string, init: RequestInit) => {
      new Headers(init.headers);
      sent.set(url, init);
      return new Response('ok');
    }) as unknown as typeof fetch;
    const notifiers = new Notifiers(tempDir(), null, send, []);
    await notifiers.add({ kind: 'ntfy', enabled: true, url: 'https://ntfy.sh', topic: 't' });
    await notifiers.notify({ ...event, text: 'THYAO RSI · 1h (Takip listesi ş) −5' });
    expect(JSON.parse(sent.get('https://ntfy.sh')!.body as string).title).toBe('THYAO RSI · 1h (Takip listesi ş) −5');
  });

  const channel = (over: Partial<Channel> = {}): Omit<Channel, 'id'> => ({ kind: 'webhook', enabled: true, url: 'https://h.example/x', ...over });

  it('retries failures that may pass, gives up on rejections, and skips disabled channels', async () => {
    const answers = [503, 200, 401];
    const calls: string[] = [];
    const send = (async (url: string) => {
      calls.push(url);
      return new Response('', { status: answers.shift() ?? 200 });
    }) as typeof fetch;
    const n = new Notifiers(tempDir(), null, send, [0, 0]);
    await n.add(channel({ url: 'https://a.example/' }));
    const off = await n.add(channel({ url: 'https://off.example/' }));
    await n.setEnabled(off.id, false);
    expect(await n.notify(event)).toEqual([true]);
    expect(calls).toEqual(['https://a.example/', 'https://a.example/']);
    expect(await n.notify(event)).toEqual([false]);
    expect(calls).toHaveLength(3);
  });

  it('keeps channels on disk and never lists their secrets', async () => {
    const dir = tempDir();
    const n = new Notifiers(dir, null, fetch, []);
    const added = await n.add(parseChannel({ kind: 'telegram', token: TOKEN, chatId: '42' }));
    expect(added.label).toBe('Telegram · chat 42');
    expect(JSON.stringify(n.list())).not.toContain(TOKEN);
    expect(JSON.parse(readFileSync(join(dir, 'notifiers.json'), 'utf8'))[0].token).toBe(TOKEN);
    expect(new Notifiers(dir).list()).toEqual([added]);
    await n.remove(added.id);
    expect(n.list()).toEqual([]);
  });
});

describe('notifiers API', () => {
  let server: Server | null = null;
  afterEach(() => server?.close());

  async function start() {
    const notifiers = new Notifiers(tempDir(), null, fetch, []);
    const api = createNotifiersApi(notifiers, new QuietGate(tempDir(), () => {}));
    server = createServer((req, res) => void api(req, res));
    await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
    return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
  }

  it('adds, lists, switches and removes channels from this machine', async () => {
    const base = await start();
    const post = await fetch(`${base}/api/notifiers`, { method: 'POST', body: JSON.stringify({ kind: 'ntfy', topic: 'x' }) });
    expect(post.status).toBe(201);
    const { id } = (await post.json()) as { id: string };
    const list = (await (await fetch(`${base}/api/notifiers`)).json()) as { channels: unknown[]; canEdit: boolean };
    expect(list).toEqual({ channels: [{ id, kind: 'ntfy', enabled: true, label: 'ntfy · x on ntfy.sh' }], canEdit: true, quiet: null });
    const night = { from: '22:00', to: '07:00', zone: 'UTC' };
    const setQuiet = (body: unknown) => fetch(`${base}/api/notifiers/quiet`, { method: 'PUT', body: JSON.stringify(body) });
    expect((await setQuiet({ ...night, to: '22:00' })).status).toBe(400);
    expect(await (await setQuiet(night)).json()).toEqual({ quiet: night });
    expect(await (await setQuiet(null)).json()).toEqual({ quiet: null });
    const patch = await fetch(`${base}/api/notifiers/${id}`, { method: 'PATCH', body: JSON.stringify({ enabled: false }) });
    expect(((await patch.json()) as { enabled: boolean }).enabled).toBe(false);
    expect((await fetch(`${base}/api/notifiers/${id}`, { method: 'DELETE' })).status).toBe(200);
    const bad = await fetch(`${base}/api/notifiers`, { method: 'POST', body: JSON.stringify({ kind: 'telegram' }) });
    expect(bad.status).toBe(400);
  });

  it('refuses edits from another origin', async () => {
    const base = await start();
    const res = await fetch(`${base}/api/notifiers`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example' },
      body: JSON.stringify({ kind: 'ntfy', topic: 'x' }),
    });
    expect(res.status).toBe(403);
  });
});
