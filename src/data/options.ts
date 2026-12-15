import type { OptionChain, OptionOutlook } from '../../shared/options';
import { tickerOf } from './symbols';

export const OPTIONS_NOTE =
  'Alpaca’s free indicative feed: quotes are derived from the exchanges’, not the real ones, and trades are 15 minutes late.';

const KEPT = 60;
// As long as the server keeps an answer, so asking sooner would only get the same one.
const FRESH_MS = 30_000;

async function ask<T>(route: string, params: Record<string, string>): Promise<T | null> {
  const res = await fetch(`/api/us/options/${route}?${new URLSearchParams(params)}`);
  if (res.status === 204) {
    return null;
  }
  const body = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok || !body) {
    throw new Error(body?.error ?? `Options request failed (${res.status})`);
  }
  return body;
}

class Held<T> {
  private readonly values = new Map<string, { at: number; value: T }>();

  get(key: string) {
    return this.values.get(key)?.value;
  }

  fresh(key: string) {
    const held = this.values.get(key);
    return held && Date.now() - held.at < FRESH_MS ? held.value : undefined;
  }

  set(key: string, value: T) {
    this.values.delete(key);
    this.values.set(key, { at: Date.now(), value });
    if (this.values.size > KEPT) {
      this.values.delete(this.values.keys().next().value!);
    }
  }
}

// What each request last answered stays in memory, to show at once while a fresh answer is on its way.
export class OptionsData {
  private readonly chains = new Held<OptionChain>();
  private readonly outlooks = new Held<OptionOutlook>();

  heldChain(symbol: string, expiry: string | null) {
    return this.chains.get(`${symbol}|${expiry ?? ''}`);
  }

  heldOutlook(symbol: string, horizon: number) {
    return this.outlooks.get(`${symbol}|${horizon}`);
  }

  async chain(symbol: string, expiry: string | null, background = false) {
    const key = `${symbol}|${expiry ?? ''}`;
    const fresh = this.chains.fresh(key);
    if (fresh) {
      return fresh;
    }
    const chain = await ask<OptionChain>('chain', {
      symbol: tickerOf(symbol),
      ...(expiry ? { expiry } : {}),
      ...(background ? { background: '1' } : {}),
    });
    if (chain) {
      this.chains.set(key, chain);
      this.chains.set(`${symbol}|${chain.expiry ?? ''}`, chain);
    }
    return chain;
  }

  async outlook(symbol: string, horizon: number, price: number, background = false) {
    const key = `${symbol}|${horizon}`;
    const fresh = this.outlooks.fresh(key);
    if (fresh) {
      return fresh;
    }
    const outlook = await ask<OptionOutlook>('outlook', {
      symbol: tickerOf(symbol),
      horizon: String(horizon),
      price: String(price),
      ...(background ? { background: '1' } : {}),
    });
    if (outlook) {
      this.outlooks.set(key, outlook);
    }
    return outlook;
  }
}
