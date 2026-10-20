import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { AlertEvent } from '../shared/alerts.ts';
import { formatPrice, pricePrecision } from '../src/chart/format.ts';
import { HttpError, readJson, sendError, sendJson, type Handler } from './http.ts';
import { JsonFile } from './jsonFile.ts';
import { isLocalRequest } from './keysApi.ts';

export type ChannelKind = 'telegram' | 'discord' | 'ntfy' | 'webhook';

export interface Channel {
  id: string;
  kind: ChannelKind;
  enabled: boolean;
  // Telegram: bot token and chat id. Discord and webhook: the URL. ntfy: server URL, topic and an optional token.
  token?: string;
  chatId?: string;
  url?: string;
  topic?: string;
}

// What the browser sees: never a token or a full URL, which are secrets.
export interface ChannelInfo {
  id: string;
  kind: ChannelKind;
  enabled: boolean;
  label: string;
}

const MAX_CHANNELS = 20;
const TIMEOUT_MS = 10_000;
const RETRY_DELAYS_MS = [2_000, 10_000];
const TELEGRAM_TOKEN = /^\d{5,15}:[A-Za-z0-9_-]{20,80}$/;
const CHAT_ID = /^(-?\d{1,20}|@[A-Za-z0-9_]{5,32})$/;
const TOPIC = /^[A-Za-z0-9_-]{1,64}$/;
const DISCORD_HOSTS = new Set(['discord.com', 'discordapp.com', 'canary.discord.com', 'ptb.discord.com']);

const text = (v: unknown, max = 2048) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function httpUrl(value: string, what: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new HttpError(400, `${what} isn’t a valid URL.`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new HttpError(400, `${what} must start with https://.`);
  }
  return url;
}

export function parseChannel(body: unknown): Omit<Channel, 'id'> {
  const b = (body ?? {}) as Record<string, unknown>;
  const kind = b.kind;
  if (kind === 'telegram') {
    const token = text(b.token, 200);
    const chatId = text(b.chatId, 64);
    if (!TELEGRAM_TOKEN.test(token)) {
      throw new HttpError(400, 'That doesn’t look like a Telegram bot token (from @BotFather).');
    }
    if (!CHAT_ID.test(chatId)) {
      throw new HttpError(400, 'The chat ID is a number (or @channelname).');
    }
    return { kind, enabled: true, token, chatId };
  }
  if (kind === 'discord') {
    const url = httpUrl(text(b.url), 'The webhook URL');
    if (url.protocol !== 'https:' || !DISCORD_HOSTS.has(url.hostname) || !url.pathname.startsWith('/api/webhooks/')) {
      throw new HttpError(400, 'Use the webhook URL from Discord: Server settings → Integrations → Webhooks.');
    }
    return { kind, enabled: true, url: url.href };
  }
  if (kind === 'ntfy') {
    const url = httpUrl(text(b.url) || 'https://ntfy.sh', 'The ntfy server');
    const topic = text(b.topic, 64);
    if (!TOPIC.test(topic)) {
      throw new HttpError(400, 'The topic may use letters, digits, - and _ only.');
    }
    const token = text(b.token, 200);
    return { kind, enabled: true, url: url.origin + url.pathname.replace(/\/$/, ''), topic, ...(token ? { token } : {}) };
  }
  if (kind === 'webhook') {
    return { kind, enabled: true, url: httpUrl(text(b.url), 'The webhook URL').href };
  }
  throw new HttpError(400, 'Unknown channel kind.');
}

export function describeChannel(c: Channel): ChannelInfo {
  const host = (url = '') => {
    try {
      return new URL(url).host;
    } catch {
      return '';
    }
  };
  const label =
    c.kind === 'telegram'
      ? `Telegram · chat ${c.chatId}`
      : c.kind === 'discord'
        ? 'Discord webhook'
        : c.kind === 'ntfy'
          ? `ntfy · ${c.topic} on ${host(c.url)}`
          : `Webhook · ${host(c.url)}`;
  return { id: c.id, kind: c.kind, enabled: c.enabled, label };
}

export interface Delivery {
  url: string;
  init: RequestInit;
}

// The request that delivers `event` to a channel. `link` opens the symbol's chart when tickr has a public address.
export function delivery(c: Channel, event: AlertEvent, link: string | null): Delivery {
  const body = event.message || `Price ${formatPrice(event.price, pricePrecision(event.price))}`;
  const json = (value: unknown): RequestInit => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(value),
  });
  if (c.kind === 'telegram') {
    const message = [event.text, body, link].filter(Boolean).join('\n');
    return {
      url: `https://api.telegram.org/bot${c.token}/sendMessage`,
      init: json({ chat_id: c.chatId, text: message, disable_web_page_preview: true }),
    };
  }
  if (c.kind === 'discord') {
    const content = [`**${event.text}**`, body, link].filter(Boolean).join('\n');
    return { url: c.url!, init: json({ content, allowed_mentions: { parse: [] } }) };
  }
  if (c.kind === 'ntfy') {
    const headers: Record<string, string> = { Title: event.text, Tags: 'chart_with_upwards_trend' };
    if (link) {
      headers.Click = link;
    }
    if (c.token) {
      headers.Authorization = `Bearer ${c.token}`;
    }
    return { url: `${c.url}/${c.topic}`, init: { method: 'POST', headers, body } };
  }
  return { url: c.url!, init: json({ type: 'alert', ...event, ...(link ? { link } : {}) }) };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Notifiers {
  private readonly file: JsonFile<Channel[]>;
  private readonly send: typeof fetch;
  private readonly publicUrl: string | null;
  private readonly delays: number[];
  private channels: Channel[];

  constructor(dataDir: string, publicUrl: string | null = null, send: typeof fetch = fetch, delays = RETRY_DELAYS_MS) {
    this.file = new JsonFile(join(dataDir, 'notifiers.json'));
    this.channels = this.file.read([]).filter((c) => c && typeof c.id === 'string');
    this.publicUrl = publicUrl?.replace(/\/$/, '') ?? null;
    this.send = send;
    this.delays = delays;
  }

  list() {
    return this.channels.map(describeChannel);
  }

  async add(channel: Omit<Channel, 'id'>) {
    if (this.channels.length >= MAX_CHANNELS) {
      throw new HttpError(400, `Up to ${MAX_CHANNELS} channels.`);
    }
    const added = { ...channel, id: randomUUID() };
    this.channels = [...this.channels, added];
    await this.file.write(this.channels);
    return describeChannel(added);
  }

  async remove(id: string) {
    const next = this.channels.filter((c) => c.id !== id);
    if (next.length === this.channels.length) {
      throw new HttpError(404, 'No such channel.');
    }
    this.channels = next;
    await this.file.write(this.channels);
  }

  async setEnabled(id: string, enabled: boolean) {
    const found = this.channels.find((c) => c.id === id);
    if (!found) {
      throw new HttpError(404, 'No such channel.');
    }
    this.channels = this.channels.map((c) => (c.id === id ? { ...c, enabled } : c));
    await this.file.write(this.channels);
    return describeChannel({ ...found, enabled });
  }

  private link(symbol: string) {
    return this.publicUrl ? `${this.publicUrl}/?symbol=${encodeURIComponent(symbol)}` : null;
  }

  // One attempt; the error says what the service answered, for the test button.
  private async deliver(c: Channel, event: AlertEvent) {
    const { url, init } = delivery(c, event, this.link(event.symbol));
    const res = await this.send(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 200);
      throw Object.assign(new Error(`${describeChannel(c).label} answered ${res.status}${detail ? `: ${detail}` : ''}`), {
        status: res.status,
      });
    }
  }

  async test(id: string) {
    const c = this.channels.find((x) => x.id === id);
    if (!c) {
      throw new HttpError(404, 'No such channel.');
    }
    const event: AlertEvent = { alertId: 'test', symbol: 'BINANCE:BTCUSDT', text: 'tickr test', price: 0, time: Date.now(), message: 'Alerts will arrive here.' };
    try {
      await this.deliver(c, event);
    } catch (e) {
      throw new HttpError(502, e instanceof Error ? e.message : String(e));
    }
  }

  // Delivers to every enabled channel. Network errors, rate limits and server errors are retried; a rejected request
  // (a revoked token, a deleted webhook) isn't, since sending it again can't succeed.
  notify(event: AlertEvent) {
    return Promise.all(
      this.channels
        .filter((c) => c.enabled)
        .map(async (c) => {
          for (let attempt = 0; ; attempt++) {
            try {
              await this.deliver(c, event);
              return true;
            } catch (e) {
              const status = (e as { status?: number }).status;
              const retry = attempt < this.delays.length && (status === undefined || status === 429 || status >= 500);
              if (!retry) {
                console.warn(`[notify] ${e instanceof Error ? e.message : String(e)}`);
                return false;
              }
              await sleep(this.delays[attempt]);
            }
          }
        }),
    );
  }
}

// Adding or removing a channel makes the server send requests to an address of the caller's choosing, so like saving
// API keys it is only accepted from the machine running tickr. Listing, switching and testing are open.
export function createNotifiersApi(notifiers: Notifiers): Handler {
  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;
    if (path !== '/api/notifiers' && !path.startsWith('/api/notifiers/')) {
      return false;
    }
    try {
      if (path === '/api/notifiers') {
        if (req.method === 'GET') {
          return sendJson(res, 200, { channels: notifiers.list(), canEdit: isLocalRequest(req) });
        }
        if (req.method === 'POST') {
          if (!isLocalRequest(req)) {
            throw new HttpError(403, 'Channels can only be added on the computer running tickr.');
          }
          return sendJson(res, 201, await notifiers.add(parseChannel(await readJson(req, 8192))));
        }
        throw new HttpError(405, 'Method not allowed');
      }
      const match = /^\/api\/notifiers\/([0-9a-f-]{36})(\/test)?$/.exec(path);
      if (!match) {
        throw new HttpError(404, 'Not found');
      }
      const [, id, test] = match;
      if (test) {
        if (req.method !== 'POST') {
          throw new HttpError(405, 'Method not allowed');
        }
        await notifiers.test(id);
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'PATCH') {
        const body = (await readJson(req, 1024)) as { enabled?: unknown } | null;
        if (typeof body?.enabled !== 'boolean') {
          throw new HttpError(400, 'Expected { enabled }.');
        }
        return sendJson(res, 200, await notifiers.setEnabled(id, body.enabled));
      }
      if (req.method === 'DELETE') {
        if (!isLocalRequest(req)) {
          throw new HttpError(403, 'Channels can only be removed on the computer running tickr.');
        }
        await notifiers.remove(id);
        return sendJson(res, 200, { ok: true });
      }
      throw new HttpError(405, 'Method not allowed');
    } catch (e) {
      return sendError(res, e);
    }
  };
}
