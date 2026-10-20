import { chmod, readFile, writeFile } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { stockConfig, type StockConfig } from './config.ts';
import { HttpError, readJson, sendError, sendJson, type Handler } from './http.ts';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const TRADING_URLS = ['https://paper-api.alpaca.markets', 'https://api.alpaca.markets'];
const KEY_PATTERN = /^[A-Za-z0-9]{8,80}$/;

const hostOf = (value: string) => {
  try {
    return new URL(value.includes('://') ? value : `http://${value}`).hostname.replace(/^\[|\]$/g, '');
  } catch {
    return '';
  }
};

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
  for (const base of TRADING_URLS) {
    const res = await fetch(`${base}/v2/account`, { headers }).catch(() => null);
    if (res?.ok) {
      return base;
    }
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
        await updateEnvFile(envFile, { ALPACA_KEY_ID: null, ALPACA_SECRET_KEY: null, ALPACA_TRADING_URL: null });
        apply(null);
        return sendJson(res, 200, { configured: false });
      }
      if (req.method !== 'POST') {
        throw new HttpError(405, 'Method not allowed');
      }
      if (!(req.headers['content-type'] ?? '').startsWith('application/json')) {
        throw new HttpError(415, 'Expected JSON');
      }
      const body = (await readJson(req)) as { keyId?: unknown; secret?: unknown };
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
