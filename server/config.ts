import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

export interface StockConfig {
  keyId: string;
  secret: string;
  feed: 'iex' | 'sip';
  dataUrl: string;
  tradingUrl: string;
  streamUrl: string;
  streamLimit: number;
}

export function loadEnvFiles(dir = process.cwd()) {
  for (const file of ['.env.local', '.env']) {
    const path = `${dir}/${file}`;
    if (existsSync(path)) {
      process.loadEnvFile(path);
    }
  }
}

export function stockConfig(env: Record<string, string | undefined> = process.env): StockConfig | null {
  const keyId = env.ALPACA_KEY_ID?.trim();
  const secret = env.ALPACA_SECRET_KEY?.trim();
  if (!keyId || !secret) {
    return null;
  }
  const feed = env.ALPACA_FEED === 'sip' ? 'sip' : 'iex';
  return {
    keyId,
    secret,
    feed,
    dataUrl: 'https://data.alpaca.markets',
    tradingUrl: env.ALPACA_TRADING_URL?.trim() || 'https://paper-api.alpaca.markets',
    streamUrl: `wss://stream.data.alpaca.markets/v2/${feed}`,
    streamLimit: Number(env.ALPACA_STREAM_LIMIT) || (feed === 'sip' ? 10_000 : 30),
  };
}

export function appOptions(env: Record<string, string | undefined> = process.env, root = process.cwd()) {
  return {
    stocks: stockConfig(env),
    dataDir: resolve(root, env.TICKR_DATA_DIR?.trim() || 'data'),
    envFile: resolve(root, '.env.local'),
    pushContact: env.TICKR_PUSH_CONTACT?.trim() || undefined,
    publicUrl: env.TICKR_PUBLIC_URL?.trim() || undefined,
    secContact: env.TICKR_SEC_CONTACT?.trim() || env.TICKR_PUSH_CONTACT?.trim() || undefined,
  };
}
