import type { SymbolInfo } from './symbols.ts';
import { FeedError, feedErrorKind, type Candle, type CandleRequest, type ConnectionState, type DataFeed, type Interval, type Ticker } from './types.ts';

export type FailoverMode = 'auto' | 'primary' | 'backup';

export interface Backup extends DataFeed {
  covers(symbol: string): boolean;
}

export interface FailoverOptions {
  name: string;
  heartbeat: string;
  reachable: () => Promise<boolean>;
  downMs?: number;
  checkMs?: number;
}

// A rate limit (429) and the ban that follows it (418) refuse everything from this address for a while too.
const REFUSED = new Set([403, 418, 429, 451]);

interface Live {
  start(onBackup: boolean): () => void;
  stop: () => void;
}

export class FailoverFeed implements DataFeed {
  private onBackup = false;
  private mode: FailoverMode = 'auto';
  private readonly live = new Set<Live>();
  private readonly listeners = new Set<() => void>();
  private stopHeartbeat: (() => void) | null = null;
  private heartbeatState: ConnectionState = 'connecting';
  private requestsFailing = false;
  private downTimer: ReturnType<typeof setTimeout> | undefined;
  private checkTimer: ReturnType<typeof setInterval> | undefined;
  private readonly downMs: number;
  private readonly checkMs: number;
  private readonly primary: DataFeed;
  private readonly backup: Backup;
  private readonly options: FailoverOptions;

  constructor(primary: DataFeed, backup: Backup, options: FailoverOptions) {
    this.primary = primary;
    this.backup = backup;
    this.options = options;
    this.downMs = options.downMs ?? 30_000;
    this.checkMs = options.checkMs ?? 60_000;
  }

  get usingBackup() {
    return this.onBackup;
  }

  setMode(mode: FailoverMode) {
    this.mode = mode;
    clearTimeout(this.downTimer);
    this.downTimer = undefined;
    const primaryDown = this.heartbeatState !== 'open' || this.requestsFailing;
    const backup = mode === 'backup' || (mode === 'auto' && this.onBackup && primaryDown);
    if (backup !== this.onBackup) {
      this.use(backup);
    } else {
      clearInterval(this.checkTimer);
      this.checkTimer = backup && mode === 'auto' ? setInterval(() => void this.check(), this.checkMs) : undefined;
    }
    if (mode === 'auto' && !this.onBackup && primaryDown && this.stopHeartbeat) {
      this.failing();
    }
  }

  sourceNote(symbol: string) {
    return this.onBackup && this.backup.covers(symbol) ? `via ${this.options.name}` : null;
  }

  onSourceChange(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  supportsInterval(symbol: string, interval: Interval) {
    return this.primary.supportsInterval?.(symbol, interval) ?? true;
  }

  async fetchCandles(symbol: string, interval: Interval, opts?: CandleRequest): Promise<Candle[]> {
    this.watch();
    if (this.onBackup && this.backup.covers(symbol)) {
      return this.backup.fetchCandles(symbol, interval, opts);
    }
    try {
      const candles = await this.primary.fetchCandles(symbol, interval, opts);
      this.requestsFailing = false;
      return candles;
    } catch (e) {
      const refused = e instanceof FeedError && e.status !== undefined && REFUSED.has(e.status);
      if (!refused && (feedErrorKind(e) === 'network' || (e instanceof FeedError && (e.status ?? 0) >= 500))) {
        this.requestsFailing = true;
        this.failing();
      }
      if (!refused || this.mode !== 'auto' || !this.backup.covers(symbol)) {
        throw e;
      }
      this.use(true);
      return this.backup.fetchCandles(symbol, interval, opts);
    }
  }

  subscribeCandles(symbol: string, interval: Interval, onCandle: (c: Candle) => void, onState?: (s: ConnectionState) => void) {
    const covered = this.backup.covers(symbol);
    return this.track((onBackup) =>
      (onBackup && covered ? this.backup : this.primary).subscribeCandles(symbol, interval, onCandle, onState),
    );
  }

  subscribeTickers(symbols: string[], onTick: (t: Ticker) => void) {
    return this.track((onBackup) => {
      const moved = onBackup ? symbols.filter((s) => this.backup.covers(s)) : [];
      const stayed = symbols.filter((s) => !moved.includes(s));
      const stops = [
        stayed.length ? this.primary.subscribeTickers(stayed, onTick) : () => {},
        moved.length ? this.backup.subscribeTickers(moved, onTick) : () => {},
      ];
      return () => stops.forEach((stop) => stop());
    });
  }

  searchSymbols(query: string): Promise<SymbolInfo[]> {
    return this.primary.searchSymbols(query);
  }

  close() {
    this.stopHeartbeat?.();
    this.stopHeartbeat = null;
    clearTimeout(this.downTimer);
    clearInterval(this.checkTimer);
  }

  private track(start: (onBackup: boolean) => () => void) {
    this.watch();
    const entry: Live = { start, stop: start(this.onBackup) };
    this.live.add(entry);
    return () => {
      entry.stop();
      this.live.delete(entry);
    };
  }

  private watch() {
    if (this.stopHeartbeat) {
      return;
    }
    this.stopHeartbeat = this.primary.subscribeCandles(this.options.heartbeat, '1m', () => {}, (s) => this.beat(s));
  }

  private beat(state: ConnectionState) {
    this.heartbeatState = state;
    if (state !== 'open') {
      this.failing();
    }
  }

  private failing() {
    if (this.mode !== 'auto' || this.onBackup || this.downTimer !== undefined) {
      return;
    }
    this.downTimer = setTimeout(() => {
      this.downTimer = undefined;
      if (this.heartbeatState !== 'open' || this.requestsFailing) {
        this.use(true);
      }
    }, this.downMs);
  }

  private use(backup: boolean) {
    if (backup === this.onBackup) {
      return;
    }
    this.onBackup = backup;
    clearInterval(this.checkTimer);
    this.checkTimer = backup && this.mode === 'auto' ? setInterval(() => void this.check(), this.checkMs) : undefined;
    for (const entry of this.live) {
      entry.stop();
      entry.stop = entry.start(backup);
    }
    for (const listener of this.listeners) {
      listener();
    }
  }

  private async check() {
    const back = await this.options.reachable().catch(() => false);
    if (back && this.heartbeatState === 'open' && this.onBackup) {
      this.requestsFailing = false;
      this.use(false);
    }
  }
}
