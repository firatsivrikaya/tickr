import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AlertEvent } from '../shared/alerts.ts';
import { createNotifiersApi, delivery, Notifiers, parseChannel, type Channel } from './notifiers.ts';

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

  it('builds each service’s request, linking to the chart when tickr is public', () => {
    const tg = delivery({ id: '1', kind: 'telegram', enabled: true, token: TOKEN, chatId: '42' }, event, 'https://t.example/?symbol=NASDAQ%3AAAPL');
    expect(tg.url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    expect(JSON.parse(tg.init.body as string)).toMatchObject({ chat_id: '42', text: 'AAPL crossing 200\nPrice 200.50\nhttps://t.example/?symbol=NASDAQ%3AAAPL' });

    const ntfy = delivery({ id: '2', kind: 'ntfy', enabled: true, url: 'https://ntfy.sh', topic: 't', token: 'tk' }, { ...event, message: 'Breakout' }, null);
    expect(ntfy.url).toBe('https://ntfy.sh/t');
    expect(ntfy.init.body).toBe('Breakout');
    expect(ntfy.init.headers).toMatchObject({ Title: 'AAPL crossing 200', Authorization: 'Bearer tk' });

    const hook = delivery({ id: '3', kind: 'webhook', enabled: true, url: 'https://h.example/x' }, event, null);
    expect(JSON.parse(hook.init.body as string)).toEqual({ type: 'alert', ...event });
  });
});

describe('Notifiers', () => {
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
    const api = createNotifiersApi(notifiers);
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
    expect(list).toEqual({ channels: [{ id, kind: 'ntfy', enabled: true, label: 'ntfy · x on ntfy.sh' }], canEdit: true });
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
