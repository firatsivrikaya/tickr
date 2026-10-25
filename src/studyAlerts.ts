import { REPEAT_COOLDOWN_MS, seriesTriggered, type Alert, type AlertStudy } from '../shared/alerts.ts';
import { intervalMs, pineInterval } from './data/intervals.ts';
import { marketDay } from './data/indices.ts';
import { resolvePineSymbol } from './data/pineSymbol.ts';
import type { Candle, ConnectionState, DataFeed } from './data/types.ts';
import { mergeIntrabar, parseSeries } from './indicators/intrabars.ts';
import { indicatorById, type IndicatorDef, type Study } from './indicators/registry.ts';

export type BarFeed = Pick<DataFeed, 'fetchCandles' | 'subscribeCandles'>;

export interface StudyAlertsOptions {
  onFire(alert: Alert, price: number, now: number, value: number): void;
  // Finds the indicator an alert runs; by default the built-in or registered one with its id.
  resolve?(study: AlertStudy): IndicatorDef | undefined;
  now?: () => number;
  retryMs?: number;
}

const SEED_BARS = 1000;

const streamKey = (a: Alert, s: AlertStudy) => `${a.symbol}|${s.interval}|${s.hours === 'regular' ? 'rth' : 'all'}`;
const studyKey = (s: AlertStudy) => `${s.id}|${s.script ?? ''}|${JSON.stringify(s.params)}|${JSON.stringify(s.texts ?? {})}`;
const builtIn = (s: AlertStudy) => indicatorById(s.id);

// One indicator instance on a stream: its streaming state plus the values of the last two closed bars and of the
// last two looks at the forming bar, which is all a crossing needs.
interface Instance {
  study: Study;
  closed: number[];
  prevClosed: number[];
  tip: number[];
  prevTip: number[];
}

// Bars of one symbol and interval, kept only while an active indicator alert needs them. History seeds each
// indicator once; live bars then step it, committing on bar close and previewing the forming bar on each tick, so
// a tick costs one step per indicator.
class Stream {
  alerts: Alert[] = [];
  private readonly instances = new Map<string, Instance>();
  private forming: Candle | null = null;
  private close = { prev: NaN, now: NaN, tipPrev: NaN, tip: NaN };
  private unsubscribe = () => {};
  private timer: ReturnType<typeof setTimeout> | undefined;
  private token = 0;
  private closed = false;
  // Bars of the shorter timeframes and other symbols the scripts read, by their series key, kept up to date live.
  private readonly series = new Map<string, Candle[]>();
  private readonly stopSeries: (() => void)[] = [];

  readonly symbol: string;
  private readonly study: AlertStudy;
  private readonly feed: BarFeed;
  private readonly opts: StudyAlertsOptions;

  constructor(symbol: string, study: AlertStudy, feed: BarFeed, opts: StudyAlertsOptions) {
    this.symbol = symbol;
    this.study = study;
    this.feed = feed;
    this.opts = opts;
  }

  setAlerts(alerts: Alert[]) {
    this.alerts = alerts;
    const wanted = new Set(alerts.map((a) => studyKey(a.study!)));
    const missing = alerts.some((a) => !this.instances.has(studyKey(a.study!)));
    for (const key of [...this.instances.keys()]) {
      if (!wanted.has(key)) {
        this.instances.delete(key);
      }
    }
    if (missing) {
      void this.start();
    }
  }

  value(alert: Alert) {
    const s = alert.study!;
    const inst = this.instances.get(studyKey(s));
    if (!inst) {
      return NaN;
    }
    return s.subject < 0 ? this.close.tip : (inst.tip[s.subject] ?? NaN);
  }

  stop() {
    this.closed = true;
    this.token++;
    clearTimeout(this.timer);
    this.unsubscribe();
    for (const stop of this.stopSeries) {
      stop();
    }
  }

  // Loads the series the scripts asked for while seeding that aren't loaded yet; true when any were.
  private async loadSeries(wanted: string[]) {
    const missing = wanted.filter((key) => !this.series.has(key));
    for (const key of missing) {
      this.series.set(key, []);
    }
    await Promise.all(
      missing.map(async (key) => {
        const named = parseSeries(key);
        const symbol = named.symbol === null ? this.symbol : resolvePineSymbol(named.symbol);
        const interval = named.timeframe === '' ? this.study.interval : pineInterval(named.timeframe);
        if (!symbol || !interval) {
          return;
        }
        const request = { regularHours: this.regularHours };
        const bars = await this.feed.fetchCandles(symbol, interval, { ...request, limit: SEED_BARS }).catch(() => [] as Candle[]);
        const list = this.series.get(key)!;
        for (const c of bars) {
          mergeIntrabar(list, c);
        }
        this.stopSeries.push(this.feed.subscribeCandles(symbol, interval, (c) => mergeIntrabar(list, c), undefined, undefined, request));
      }),
    );
    return missing.length > 0;
  }

  private get regularHours() {
    return this.study.hours === 'regular';
  }

  private async start() {
    const token = ++this.token;
    clearTimeout(this.timer);
    this.unsubscribe();
    this.unsubscribe = () => {};
    const { interval } = this.study;
    let candles: Candle[];
    try {
      candles = await this.feed.fetchCandles(this.symbol, interval, { limit: SEED_BARS, regularHours: this.regularHours });
    } catch {
      candles = [];
    }
    if (token !== this.token || this.closed) {
      return;
    }
    if (candles.length < 2) {
      this.timer = setTimeout(() => void this.start(), this.opts.retryMs ?? 30_000);
      return;
    }
    const ctx = {
      intervalMs: intervalMs(interval),
      sessionOf: marketDay(this.symbol),
      intrabars: (key: string) => this.series.get(key) ?? null,
    };
    this.instances.clear();
    const wanted: string[] = [];
    for (const a of this.alerts) {
      const s = a.study!;
      const key = studyKey(s);
      const def = (this.opts.resolve ?? builtIn)(s);
      if (!def || this.instances.has(key)) {
        continue;
      }
      const inst: Instance = { study: def.create(s.params, ctx, s.texts), closed: [], prevClosed: [], tip: [], prevTip: [] };
      for (let i = 0; i < candles.length - 1; i++) {
        inst.prevClosed = inst.closed;
        inst.closed = inst.study.step(candles[i], true).values.slice();
      }
      inst.tip = inst.study.step(candles[candles.length - 1], false).values.slice();
      inst.prevTip = inst.tip;
      this.instances.set(key, inst);
      wanted.push(...(def.intrabars ?? []), ...(inst.study.intrabars?.() ?? []));
    }
    // A script reading other series runs again once they're here, so its history is computed on them.
    if (await this.loadSeries(wanted)) {
      if (token === this.token && !this.closed) {
        void this.start();
      }
      return;
    }
    if (token !== this.token || this.closed) {
      return;
    }
    const n = candles.length;
    this.close = { prev: candles[n - 3]?.close ?? NaN, now: candles[n - 2].close, tipPrev: candles[n - 1].close, tip: candles[n - 1].close };
    this.forming = candles[n - 1];
    let dropped = false;
    this.unsubscribe = this.feed.subscribeCandles(
      this.symbol,
      interval,
      (c) => {
        if (token === this.token) {
          this.onCandle(c);
        }
      },
      (state: ConnectionState) => {
        if (state === 'closed') {
          dropped = true;
        }
        // Bars that closed while the connection was down never reach us, so rebuild from history.
        if (state === 'open' && dropped && token === this.token) {
          void this.start();
        }
      },
      this.forming,
      { regularHours: this.regularHours },
    );
  }

  private onCandle(c: Candle) {
    const forming = this.forming;
    if (forming && c.time < forming.time) {
      return;
    }
    if (forming && c.time > forming.time) {
      for (const inst of this.instances.values()) {
        inst.prevClosed = inst.closed;
        inst.closed = inst.study.step(forming, true).values.slice();
      }
      this.close.prev = this.close.now;
      this.close.now = forming.close;
      this.evaluate(true);
    }
    this.forming = c;
    for (const inst of this.instances.values()) {
      inst.prevTip = inst.tip;
      inst.tip = inst.study.step(c, false).values.slice();
    }
    this.close.tipPrev = this.close.tip;
    this.close.tip = c.close;
    this.evaluate(false);
  }

  private evaluate(barClosed: boolean) {
    const now = this.opts.now?.() ?? Date.now();
    for (const alert of this.alerts) {
      const s = alert.study!;
      if (s.onClose !== barClosed || !alert.active) {
        continue;
      }
      if (alert.repeat && alert.fired !== undefined && now - alert.fired < REPEAT_COOLDOWN_MS) {
        continue;
      }
      const inst = this.instances.get(studyKey(s));
      if (!inst) {
        continue;
      }
      const [prev, cur] = barClosed ? [inst.prevClosed, inst.closed] : [inst.prevTip, inst.tip];
      const [pricePrev, price] = barClosed ? [this.close.prev, this.close.now] : [this.close.tipPrev, this.close.tip];
      const pick = (values: number[], i: number, close: number) => (i < 0 ? close : (values[i] ?? NaN));
      const a0 = pick(prev, s.subject, pricePrev);
      const a1 = pick(cur, s.subject, price);
      const b0 = s.target < 0 ? (s.value ?? NaN) : pick(prev, s.target, pricePrev);
      const b1 = s.target < 0 ? (s.value ?? NaN) : pick(cur, s.target, price);
      if (seriesTriggered(alert.condition, a0, b0, a1, b1)) {
        this.opts.onFire(alert, price, now, a1);
      }
    }
  }
}

// Evaluates indicator alerts on live bars. Streams exist only for symbols and intervals with an active indicator
// alert and are dropped as soon as none needs them.
export class StudyAlerts {
  private readonly streams = new Map<string, Stream>();
  private feed: BarFeed;
  private readonly opts: StudyAlertsOptions;

  constructor(feed: BarFeed, opts: StudyAlertsOptions) {
    this.feed = feed;
    this.opts = opts;
  }

  setFeed(feed: BarFeed, alerts: Alert[]) {
    this.close();
    this.feed = feed;
    this.setAlerts(alerts);
  }

  setAlerts(alerts: Alert[]) {
    const groups = new Map<string, Alert[]>();
    for (const a of alerts) {
      if (!a.study || !a.active || !(this.opts.resolve ?? builtIn)(a.study)) {
        continue;
      }
      const key = streamKey(a, a.study);
      groups.set(key, [...(groups.get(key) ?? []), a]);
    }
    for (const [key, stream] of this.streams) {
      if (groups.has(key)) {
        continue;
      }
      stream.stop();
      this.streams.delete(key);
    }
    for (const [key, group] of groups) {
      let stream = this.streams.get(key);
      if (!stream) {
        stream = new Stream(group[0].symbol, group[0].study!, this.feed, this.opts);
        this.streams.set(key, stream);
      }
      stream.setAlerts(group);
    }
  }

  // The latest value of what an alert watches: its series on the forming bar, or the close for price alerts.
  value(alert: Alert) {
    if (!alert.study) {
      return NaN;
    }
    return this.streams.get(streamKey(alert, alert.study))?.value(alert) ?? NaN;
  }

  values(alerts: Alert[]) {
    const out: Record<string, number> = {};
    for (const a of alerts) {
      const v = this.value(a);
      if (Number.isFinite(v)) {
        out[a.id] = v;
      }
    }
    return out;
  }

  get streamCount() {
    return this.streams.size;
  }

  close() {
    for (const stream of this.streams.values()) {
      stream.stop();
    }
    this.streams.clear();
  }
}
