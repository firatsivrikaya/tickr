import { chmod, readFile, writeFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { stockConfig, type StockConfig } from './config.ts';
import { hostOf, HttpError, readJson, sendError, sendJson, type Handler } from './http.ts';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function gatewayOf(routes: string): string | null {
  for (const line of routes.split('\n').slice(1)) {
    const [, destination, gateway] = line.trim().split(/\s+/);
    if (destination === '00000000' && /^[0-9A-Fa-f]{8}$/.test(gateway ?? '') && gateway !== '00000000') {
      return [6, 4, 2, 0].map((at) => parseInt(gateway.slice(at, at + 2), 16)).join('.');
    }
  }
  return null;
}

// A container's published port delivers the host's own requests from the bridge gateway, not from loopback.
export function trustGateway(routes: string) {
  const gateway = gatewayOf(routes);
  if (gateway) {
    LOOPBACK.add(gateway).add(`::ffff:${gateway}`);
  }
  return gateway;
}
const TRADING_URLS = ['https://paper-api.alpaca.markets', 'https://api.alpaca.markets'];
const KEY_PATTERN = /^[A-Za-z0-9]{8,80}$/;

export function isLocalRequest(req: IncomingMessage) {
  const origin = req.headers.origin;
  return (
    LOOPBACK.has(req.socket.remoteAddress ?? '') &&
    LOCAL_HOSTS.has(hostOf(req.headers.host ?? '')) &&
    (origin === undefined || LOCAL_HOSTS.has(hostOf(origin)))
  );
}

export async function updateEnvFile(path: string, values: Record<string, string | null>) {
  const text = await readFile(path, 'utf8').catch(() => '');
  const pending = new Map(Object.entries(values));
  const lines = text
    .split('\n')
    .filter((line, i, all) => i < all.length - 1 || line !== '')
    .flatMap((line) => {
      const key = /^\s*([A-Z0-9_]+)\s*=/.exec(line)?.[1];
      if (!key || !pending.has(key)) {
        return [line];
      }
      const value = pending.get(key);
      pending.delete(key);
      return value === null || value === undefined ? [] : [`${key}=${value}`];
    });
  for (const [key, value] of pending) {
    if (value !== null) {
      lines.push(`${key}=${value}`);
    }
  }
  await writeFile(path, lines.length ? `${lines.join('\n')}\n` : '', { mode: 0o600 });
  await chmod(path, 0o600);
}

async function tradingUrlFor(keyId: string, secret: string) {
  const headers = { 'APCA-API-KEY-ID': keyId, 'APCA-API-SECRET-KEY': secret };
  let refused = false;
  for (const base of TRADING_URLS) {
    const res = await fetch(`${base}/v2/account`, { headers }).catch(() => null);
    if (res?.ok) {
      return base;
    }
    refused ||= res?.status === 401 || res?.status === 403;
  }
  if (!refused) {
    throw new HttpError(502, 'Could not reach Alpaca to check these keys. Try again in a moment.');
  }
  throw new HttpError(400, 'Alpaca rejected these keys. Check that you copied both the key ID and the secret key.');
}

export function createKeysApi(
  envFile: string,
  current: () => StockConfig | null,
  apply: (config: StockConfig | null) => void,
): Handler {
  return async (req, res) => {
    if (new URL(req.url ?? '/', 'http://localhost').pathname !== '/api/us/keys') {
      return false;
    }
    try {
      if (!isLocalRequest(req)) {
        throw new HttpError(403, 'API keys can only be changed from the computer running tickr.');
      }
      if (req.method === 'DELETE') {
        // Left blank rather than deleted: `.env` is read after this file and would bring its own keys back.
        await updateEnvFile(envFile, { ALPACA_KEY_ID: '', ALPACA_SECRET_KEY: '', ALPACA_TRADING_URL: null });
        apply(null);
        return sendJson(res, 200, { configured: false });
      }
      if (req.method !== 'POST') {
        throw new HttpError(405, 'Method not allowed');
      }
      if (!(req.headers['content-type'] ?? '').startsWith('application/json')) {
        throw new HttpError(415, 'Expected JSON');
      }
      const body = ((await readJson(req)) ?? {}) as { keyId?: unknown; secret?: unknown };
      const keyId = typeof body.keyId === 'string' ? body.keyId.trim() : '';
      const secret = typeof body.secret === 'string' ? body.secret.trim() : '';
      if (!KEY_PATTERN.test(keyId) || !KEY_PATTERN.test(secret)) {
        throw new HttpError(400, "That doesn't look like an Alpaca key ID and secret key.");
      }
      const tradingUrl = await tradingUrlFor(keyId, secret);
      await updateEnvFile(envFile, { ALPACA_KEY_ID: keyId, ALPACA_SECRET_KEY: secret, ALPACA_TRADING_URL: tradingUrl });
      const config = stockConfig({
        ALPACA_KEY_ID: keyId,
        ALPACA_SECRET_KEY: secret,
        ALPACA_TRADING_URL: tradingUrl,
        ALPACA_FEED: current()?.feed ?? process.env.ALPACA_FEED,
      });
      apply(config);
      return sendJson(res, 200, { configured: true, paper: tradingUrl.includes('paper') });
    } catch (e) {
      return sendError(res, e);
    }
  };
}
