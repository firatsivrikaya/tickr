import { Interest } from '../../shared/interest.ts';
import type { Candle } from './types';

export interface CachedCandles {
  candles: Candle[];
  at: number;
}

// Recently viewed and prefetched charts, so switching back to one paints at once while its newest bars are fetched.
// Bounded by the total number of bars held rather than by charts, since one chart may have deep history loaded.
export class CandleCache {
  private readonly entries = new Map<string, CachedCandles>();
  private readonly inflight = new Map<string, { request: Promise<Candle[]>; interest: Interest }>();
  private bars = 0;

  constructor(
    private readonly maxBars = 250_000,
    private readonly now = () => Date.now(),
  ) {}

  get(key: string, maxAge: number): CachedCandles | null {
    const entry = this.entries.get(key);
    if (!entry || this.now() - entry.at > maxAge) {
      return null;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  has(key: string, maxAge: number) {
    const entry = this.entries.get(key);
    return this.inflight.has(key) || (!!entry && this.now() - entry.at <= maxAge);
  }

  put(key: string, candles: Candle[]) {
    this.drop(key);
    if (candles.length === 0) {
      return;
    }
    this.entries.set(key, { candles, at: this.now() });
    this.bars += candles.length;
    for (const oldest of this.entries.keys()) {
      if (this.bars <= this.maxBars || oldest === key) {
        break;
      }
      this.drop(oldest);
    }
  }

  // Fetches the newest page once however many callers ask for it at the same time, and keeps older bars already
  // held for the same chart when the page overlaps them. The fetch is given up only once every caller's `signal` has
  // been; a caller without one keeps it going.
  fetch(key: string, load: (signal: AbortSignal) => Promise<Candle[]>, signal?: AbortSignal): Promise<Candle[]> {
    const pending = this.inflight.get(key);
    if (pending && !pending.interest.signal.aborted) {
      pending.interest.join(signal);
      return pending.request;
    }
    const interest = new Interest();
    interest.join(signal);
    const request = load(interest.signal)
      .then((fresh) => {
        const held = this.entries.get(key)?.candles;
        const first = fresh[0];
        const overlaps = held && first && held.length && held[0].time < first.time && held[held.length - 1].time >= first.time;
        this.put(key, overlaps ? held.filter((c) => c.time < first.time).concat(fresh) : fresh);
        return fresh;
      })
      .finally(() => {
        if (this.inflight.get(key)?.request === request) {
          this.inflight.delete(key);
        }
      });
    this.inflight.set(key, { request, interest });
    return request;
  }

  forget(match: (key: string) => boolean) {
    for (const key of [...this.entries.keys()]) {
      if (match(key)) {
        this.drop(key);
      }
    }
  }

  private drop(key: string) {
    const entry = this.entries.get(key);
    if (!entry) {
      return;
    }
    this.bars -= entry.candles.length;
    this.entries.delete(key);
  }
}
