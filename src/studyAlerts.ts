import {
  CONTINUOUS,
  REPEAT_COOLDOWN_MS,
  alertLevel,
  barTriggered,
  expired,
  onBars,
  seriesTriggered,
  studiesOf,
  termsOf,
  type Alert,
  type AlertStudy,
  type AlertTerm,
  type BarClose,
  type ClockFor,
} from '../shared/alerts.ts';
import { intervalMs, pineInterval } from './data/intervals.ts';
import { marketDay, marketZone } from './data/indices.ts';
import { resolvePineSymbol } from './data/pineSymbol.ts';
import type { Candle, ConnectionState, DataFeed, FundamentalPoint } from './data/types.ts';
import { mergeIntrabar, parseSeries } from './indicators/intrabars.ts';
import { indicatorById, type IndicatorDef, type Study } from './indicators/registry.ts';

export type BarFeed = Pick<DataFeed, 'fetchCandles' | 'subscribeCandles'>;

export interface StudyAlertsOptions {
  onFire(alert: Alert, price: number, now: number, value: number): void;
  resolve?(study: AlertStudy): IndicatorDef | undefined;
  now?: () => number;
  retryMs?: number;
  // The last closed bar each alert was checked on, so bars that closed while nothing was running can be.
  seen?: Map<string, number>;
  filings?(symbol: string): Promise<FundamentalPoint[]>;
  clockFor?: ClockFor;
}

const SEED_BARS = 1000;
const FILINGS_MS = 3_600_000;
const FILED = 'filed|';
// Two timeframes' bars end together but arrive apart, so a check waits this long for the longer one.
const BEHIND_MS = 10_000;

const streamKey = (symbol: string, s: AlertStudy) => `${symbol}|${s.interval}|${s.hours === 'regular' ? 'rth' : 'all'}`;
const studyKey = (s: AlertStudy) => `${s.id}|${s.script ?? ''}|${JSON.stringify(s.params)}|${JSON.stringify(s.texts ?? {})}`;
const builtIn = (s: AlertStudy) => indicatorById(s.id);

// The value the condition watches while it holds, or null.
function studyTriggered({ condition, study: s }: AlertTerm, prev: number[], cur: number[], pricePrev: number, price: number) {
  const pick = (values: number[], i: number, close: number) => (i < 0 ? close : (values[i] ?? NaN));
  const a0 = pick(prev, s!.subject, pricePrev);
  const a1 = pick(cur, s!.subject, price);
  const b0 = s!.target < 0 ? (s!.value ?? NaN) : pick(prev, s!.target, pricePrev);
  const b1 = s!.target < 0 ? (s!.value ?? NaN) : pick(cur, s!.target, price);
  return seriesTriggered(condition, a0, b0, a1, b1) ? a1 : null;
}

interface CombinedStudy {
  id: string;
  study: AlertStudy;
}

interface Instance {
  // Every closed bar's values, kept for an alert that combines conditions: it is judged at past bars too.
  past: number[][] | null;
  study: Study;
  closed: number[];
  prevClosed: number[];
  tip: number[];
  prevTip: number[];
}

class Stream {
  alerts: Alert[] = [];
  private combined: CombinedStudy[] = [];
  ready = false;
  readonly rows: BarClose[] = [];
  private readonly instances = new Map<string, Instance>();
  forming: Candle | null = null;
  private close = { prev: NaN, now: NaN, tipPrev: NaN, tip: NaN };
  private unsubscribe = () => {};
  private timer: ReturnType<typeof setTimeout> | undefined;
  private filings: FundamentalPoint[] | null = null;
  private filingsTimer: ReturnType<typeof setTimeout> | undefined;
  private token = 0;
  private closed = false;
  checked: number | null = null;
  private readonly series = new Map<string, Candle[]>();
  private readonly stopSeries: (() => void)[] = [];

  readonly symbol: string;
  readonly study: AlertStudy;
  private readonly onStep: (seeded: boolean) => void;
  private readonly feed: BarFeed;
  private readonly opts: StudyAlertsOptions;
  private readonly seen: Map<string, number>;

  constructor(
    symbol: string,
    study: AlertStudy,
    feed: BarFeed,
    opts: StudyAlertsOptions,
    seen: Map<string, number>,
    onStep: (seeded: boolean) => void,
  ) {
    this.onStep = onStep;
    this.symbol = symbol;
    this.study = study;
    this.feed = feed;
    this.opts = opts;
    this.seen = seen;
  }

  setAlerts(alerts: Alert[], combined: CombinedStudy[]) {
    this.alerts = alerts;
    this.combined = combined;
    const wanted = new Set(this.studies().map(({ study }) => studyKey(study)));
    const missing =
      [...wanted].some((key) => !this.instances.has(key)) || combined.some(({ study }) => !this.instances.get(studyKey(study))?.past);
    for (const key of [...this.instances.keys()]) {
      if (!wanted.has(key)) {
        this.instances.delete(key);
      }
    }
    if (missing) {
      void this.start();
    }
  }

  private studies(): CombinedStudy[] {
    return [...this.alerts.map((a) => ({ id: a.id, study: a.study! })), ...this.combined];
  }

  startAfter(i: number) {
    return this.rows[i + 1]?.time ?? this.forming!.time;
  }

  // Whether a bar that should have opened by `t` hasn't come yet.
  behind(t: number) {
    return this.forming!.time + intervalMs(this.study.interval) <= t;
  }

  heldAt(term: AlertTerm, t: number) {
    let i = this.rows.length - 1;
    while (i >= 0 && this.startAfter(i) > t) {
      i--;
    }
    const past = this.instances.get(studyKey(term.study!))?.past;
    return !!past && i >= 0 && studyTriggered(term, past[i - 1] ?? [], past[i], this.rows[i - 1]?.close ?? NaN, this.rows[i].close) !== null;
  }

  // Against the last closed bar, as Pine's ta.crossover on a forming one, so a cross that reverses no longer holds.
  holds(term: AlertTerm) {
    const inst = this.instances.get(studyKey(term.study!));
    return !!inst && studyTriggered(term, inst.closed, inst.tip, this.close.now, this.close.tip) !== null;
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
    clearTimeout(this.filingsTimer);
    this.unsubscribe();
    for (const stop of this.stopSeries) {
      stop();
    }
  }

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

  private onFilings(study: AlertStudy) {
    return !!(this.opts.resolve ?? builtIn)(study)?.fundamental;
  }

  private async loadFilings() {
    clearTimeout(this.filingsTimer);
    const { filings } = this.opts;
    if (!filings || !this.studies().some(({ study }) => this.onFilings(study))) {
      return false;
    }
    const before = this.filings?.at(-1)?.time;
    const points = await filings(this.symbol).catch(() => null);
    if (this.closed) {
      return false;
    }
    this.filings = points ?? this.filings;
    clearTimeout(this.filingsTimer);
    this.filingsTimer = setTimeout(
      () =>
        void this.loadFilings().then((news) => {
          if (news) {
            void this.start();
          }
        }),
      points ? FILINGS_MS : (this.opts.retryMs ?? 30_000),
    );
    return this.filings?.at(-1)?.time !== before;
  }

  // A filing is read hours after its day, when the bars since were already checked on the old figures, so they are
  // checked again.
  private rewindToFilings() {
    const latest = this.filings?.at(-1)?.time;
    if (latest === undefined) {
      return;
    }
    for (const { id, study } of this.studies()) {
      if (!this.onFilings(study)) {
        continue;
      }
      const known = this.seen.get(FILED + id);
      const seen = this.seen.get(id);
      const news = known === undefined ? undefined : this.filings!.find((f) => f.time > known);
      if (news && seen !== undefined) {
        this.seen.set(id, Math.min(seen, news.time - intervalMs(this.study.interval) - 1));
      }
      this.seen.set(FILED + id, latest);
    }
  }

  private get regularHours() {
    return this.study.hours === 'regular';
  }

  private async start() {
    const token = ++this.token;
    this.ready = false;
    clearTimeout(this.timer);
    this.unsubscribe();
    this.unsubscribe = () => {};
    const { interval } = this.study;
    let candles: Candle[];
    try {
      [candles] = await Promise.all([
        this.feed.fetchCandles(this.symbol, interval, { limit: SEED_BARS, regularHours: this.regularHours }),
        this.loadFilings(),
      ]);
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
      symbol: this.symbol,
      sessionOf: marketDay(this.symbol),
      zone: marketZone(this.symbol),
      regularHours: this.regularHours,
      intrabars: (key: string) => this.series.get(key) ?? null,
      fundamentals: () => this.filings,
    };
    this.rewindToFilings();
    this.instances.clear();
    this.rows.length = 0;
    const combined = new Set(this.combined.map(({ study }) => studyKey(study)));
    const wanted: string[] = [];
    const missed = new Map<string, { alert: Alert; price: number; value: number }>();
    for (const { study: s } of this.studies()) {
      const key = studyKey(s);
      const def = (this.opts.resolve ?? builtIn)(s);
      if (!def || this.instances.has(key)) {
        continue;
      }
      const inst: Instance = {
        study: def.create(s.params, ctx, s.texts),
        past: combined.has(key) ? [] : null,
        closed: [],
        prevClosed: [],
        tip: [],
        prevTip: [],
      };
      for (let i = 0; i < candles.length - 1; i++) {
        inst.prevClosed = inst.closed;
        inst.closed = inst.study.step(candles[i], true).values.slice();
        inst.past?.push(inst.closed);
        for (const alert of this.alerts) {
          const since = this.seen.get(alert.id);
          if (since === undefined || candles[i].time <= since || studyKey(alert.study!) !== key) {
            continue;
          }
          if (alert.fired !== undefined && alert.fired >= candles[i].time) {
            continue;
          }
          const value = studyTriggered(alert, inst.prevClosed, inst.closed, candles[i - 1]?.close ?? NaN, candles[i].close);
          if (value !== null) {
            missed.set(alert.id, { alert, price: candles[i].close, value });
          }
        }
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
    const now = this.opts.now?.() ?? Date.now();
    const alerts = this.alerts;
    for (const alert of alerts) {
      this.seen.set(alert.id, candles[n - 2].time);
    }
    for (const alert of alerts) {
      const hit = missed.get(alert.id);
      if (hit && this.fires(alert, now)) {
        this.opts.onFire(alert, hit.price, now, hit.value);
      }
    }
    // Firing can pause the alert, and with it stop this stream.
    if (token !== this.token || this.closed) {
      return;
    }
    this.close = { prev: candles[n - 3]?.close ?? NaN, now: candles[n - 2].close, tipPrev: candles[n - 1].close, tip: candles[n - 1].close };
    this.forming = candles[n - 1];
    this.rows.push(...candles.slice(0, -1).map(({ time, close }) => ({ time, close })));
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
          this.ready = false;
        }
        // Bars that closed while the connection was down never reach us, so rebuild from history.
        if (state === 'open' && dropped && token === this.token) {
          void this.start();
        }
      },
      this.forming,
      { regularHours: this.regularHours },
    );
    this.ready = true;
    this.onStep(true);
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
        inst.past?.push(inst.closed);
      }
      this.rows.push({ time: forming.time, close: forming.close });
      if (this.rows.length > SEED_BARS) {
        this.rows.shift();
        this.instances.forEach((inst) => inst.past?.shift());
      }
      this.close.prev = this.close.now;
      this.close.now = forming.close;
      this.evaluate(true);
      for (const alert of this.alerts) {
        this.seen.set(alert.id, forming.time);
      }
    }
    this.forming = c;
    for (const inst of this.instances.values()) {
      inst.prevTip = inst.tip;
      inst.tip = inst.study.step(c, false).values.slice();
    }
    this.close.tipPrev = this.close.tip;
    this.close.tip = c.close;
    this.evaluate(false);
    this.onStep(false);
  }

  private fires(alert: Alert, now: number) {
    if (!alert.active || expired(alert, now)) {
      return false;
    }
    return !(alert.repeat && alert.fired !== undefined && now - alert.fired < REPEAT_COOLDOWN_MS);
  }

  private evaluate(barClosed: boolean) {
    const now = this.opts.now?.() ?? Date.now();
    this.checked = now;
    for (const alert of this.alerts) {
      const s = alert.study!;
      const inst = this.instances.get(studyKey(s));
      if (s.onClose !== barClosed || !inst || !this.fires(alert, now)) {
        continue;
      }
      const [prev, cur] = barClosed ? [inst.prevClosed, inst.closed] : [inst.prevTip, inst.tip];
      const [pricePrev, price] = barClosed ? [this.close.prev, this.close.now] : [this.close.tipPrev, this.close.tip];
      const value = studyTriggered(alert, prev, cur, pricePrev, price);
      if (value !== null) {
        this.opts.onFire(alert, price, now, value);
      }
    }
  }
}

// An alert whose conditions must hold together, judged once per bar of its shortest timeframe: as that bar closes, or on
// each tick within it. At a close, a longer timeframe counts as of its last closed bar, so a cross there holds until the
// next one.
class Combined {
  upToDate: boolean;
  private readonly alert: Alert;
  private readonly streams: Map<AlertStudy, Stream>;
  private readonly lead: Stream;
  private readonly opts: StudyAlertsOptions;
  private readonly seen: Map<string, number>;

  constructor(alert: Alert, streams: Map<AlertStudy, Stream>, opts: StudyAlertsOptions, seen: Map<string, number>, upToDate: boolean) {
    this.alert = alert;
    this.streams = streams;
    this.lead = [...streams.values()].reduce((a, b) => (intervalMs(b.study.interval) < intervalMs(a.study.interval) ? b : a));
    this.opts = opts;
    this.seen = seen;
    this.upToDate = upToDate;
  }

  uses(stream: Stream) {
    return [...this.streams.values()].includes(stream);
  }

  check(seeded: boolean) {
    if (seeded) {
      this.upToDate = false;
    }
    const { alert, lead } = this;
    const { rows } = lead;
    const now = this.opts.now?.() ?? Date.now();
    const streams = [...this.streams.values()];
    if (!streams.every((s) => s.ready) || expired(alert, now)) {
      return;
    }
    const onClose = [...this.streams.keys()].every((s) => s.onClose);
    const last = rows.length - 1;
    const since = this.seen.get(alert.id);
    let missed: BarClose | null = null;
    if (since !== undefined && rows[last].time > since && (onClose || !this.upToDate)) {
      const end = lead.startAfter(last);
      if (now < end + BEHIND_MS && streams.some((s) => s.behind(end))) {
        return;
      }
      // Newest first: however many bars closed while nothing ran, one alert says so.
      for (let i = last; i > 0 && rows[i].time > since && !missed; i--) {
        const t = lead.startAfter(i);
        if (alert.fired !== undefined && alert.fired >= (onClose ? t : rows[i].time)) {
          break;
        }
        const held = this.held(rows[i - 1], rows[i], (term) => this.streams.get(term.study!)!.heldAt(term, t));
        if (held === null) {
          return;
        }
        missed = held ? rows[i] : null;
      }
    }
    this.seen.set(alert.id, rows[last].time);
    this.upToDate = true;
    if (missed) {
      return this.fire(missed, now);
    }
    const { time, close } = lead.forming!;
    if (onClose || (alert.fired !== undefined && (alert.fired >= time || now - alert.fired < REPEAT_COOLDOWN_MS))) {
      return;
    }
    const tip = { time: Math.max(time, now), close };
    if (this.held(rows[last], tip, (term) => this.streams.get(term.study!)!.holds(term))) {
      this.fire(tip, now);
    }
  }

  private clockOf(term: AlertTerm) {
    return term.line && this.opts.clockFor ? this.opts.clockFor(this.alert.symbol, term.line) : CONTINUOUS;
  }

  // Null while a line's trading calendar is still loading.
  private held(prev: BarClose, cur: BarClose, studyHolds: (term: AlertTerm) => boolean) {
    let all = true;
    for (const term of termsOf(this.alert)) {
      const clock = this.clockOf(term);
      if (!clock) {
        return null;
      }
      all &&= term.study ? studyHolds(term.study.script ? { ...term, condition: 'above' } : term) : barTriggered(term, prev, cur, clock);
    }
    return all;
  }

  private fire(bar: BarClose, now: number) {
    const { alert } = this;
    this.opts.onFire(alert, bar.close, now, alertLevel(alert, bar.time, this.clockOf(alert) ?? CONTINUOUS));
  }
}

interface Group {
  symbol: string;
  study: AlertStudy;
  alerts: Alert[];
  combined: CombinedStudy[];
}

export class StudyAlerts {
  private readonly streams = new Map<string, Stream>();
  private combined = new Map<string, Combined>();
  private feed: BarFeed;
  private readonly opts: StudyAlertsOptions;
  private readonly seen: Map<string, number>;

  constructor(feed: BarFeed, opts: StudyAlertsOptions) {
    this.feed = feed;
    this.opts = opts;
    this.seen = opts.seen ?? new Map();
  }

  setFeed(feed: BarFeed, alerts: Alert[]) {
    this.close();
    this.feed = feed;
    this.setAlerts(alerts);
  }

  setAlerts(alerts: Alert[]) {
    // A paused alert starts afresh, rather than reporting what happened while it was meant to be quiet.
    const running = new Set(alerts.filter((a) => a.active).map((a) => a.id));
    for (const key of this.seen.keys()) {
      if (!running.has(key.startsWith(FILED) ? key.slice(FILED.length) : key)) {
        this.seen.delete(key);
      }
    }
    const resolve = this.opts.resolve ?? builtIn;
    const runnable = alerts.filter((a) => a.active && onBars(a) && studiesOf(a).every((s) => resolve(s)));
    const groups = new Map<string, Group>();
    for (const a of runnable) {
      for (const study of studiesOf(a)) {
        const key = streamKey(a.symbol, study);
        const group = groups.get(key) ?? { symbol: a.symbol, study, alerts: [], combined: [] };
        groups.set(key, group);
        if (a.also) {
          group.combined.push({ id: a.id, study });
        } else {
          group.alerts.push(a);
        }
      }
    }
    for (const [key, stream] of this.streams) {
      if (groups.has(key)) {
        continue;
      }
      stream.stop();
      this.streams.delete(key);
    }
    for (const [key, { symbol, study }] of groups) {
      if (!this.streams.has(key)) {
        const stream: Stream = new Stream(symbol, study, this.feed, this.opts, this.seen, (seeded) => this.step(stream, seeded));
        this.streams.set(key, stream);
      }
    }
    const before = this.combined;
    this.combined = new Map();
    for (const a of runnable) {
      if (a.also) {
        const streams = new Map(studiesOf(a).map((s) => [s, this.streams.get(streamKey(a.symbol, s))!]));
        this.combined.set(a.id, new Combined(a, streams, this.opts, this.seen, before.get(a.id)?.upToDate ?? false));
      }
    }
    for (const [key, group] of groups) {
      this.streams.get(key)!.setAlerts(group.alerts, group.combined);
    }
  }

  // Firing one replaces the list, so each is looked up again when its turn comes.
  private step(stream: Stream, seeded: boolean) {
    for (const id of [...this.combined.keys()]) {
      const alert = this.combined.get(id);
      if (alert?.uses(stream)) {
        alert.check(seeded);
      }
    }
  }

  value(alert: Alert) {
    if (!alert.study) {
      return NaN;
    }
    return this.streams.get(streamKey(alert.symbol, alert.study))?.value(alert) ?? NaN;
  }

  checked(alert: Alert) {
    const [study] = studiesOf(alert);
    return (study && this.streams.get(streamKey(alert.symbol, study))?.checked) ?? null;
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
    this.combined.clear();
  }
}
