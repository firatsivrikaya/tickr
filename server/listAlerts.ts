import type { AlertCheck } from '../shared/health.ts';
import { join } from 'node:path';
import type { AlertEvent } from '../shared/alerts.ts';
import type { ListAlert } from '../shared/listAlerts.ts';
import { intervalLabel, intervalMs, intervalUnit, isInterval, type Interval } from '../src/data/intervals.ts';
import { newYorkDayStart } from '../src/data/sessions.ts';
import { parseSymbol, tickerOf } from '../src/data/symbols.ts';
import type { Candle } from '../src/data/types.ts';
import { barsFor, describeRule, evaluateRule, lastOutputs, readRule, ruleContext, type ScreenRule } from '../src/indicators/rules.ts';
import type { BarFeed } from '../src/studyAlerts.ts';
import { HttpError, readJson, sendError, sendJson, type Handler } from './http.ts';
import { JsonFile } from './jsonFile.ts';

const MAX_ALERTS = 10_000;
const MAX_SYMBOLS = 10_000;
const DAY = 86_400_000;
const TICK_MS = 60_000;
// Long timeframes are looked at every half hour rather than once per bar, so a bar that closes off the clock's
// boundaries (a stock's 4 pm close) is still seen soon after.
const MAX_STEP = 30 * 60_000;
// A bar's data takes a moment to settle at its source after it closes.
const SETTLE_MS = 20_000;
const FETCHES_AT_ONCE = 4;
const MAX_MISSED_BARS = 200;
const TEXT = /^[^\u0000-\u001f]{1,60}$/;

function parseListAlert(raw: unknown): ListAlert {
  const a = (raw ?? {}) as Partial<ListAlert>;
  const rule = readRule(a.rule);
  const symbols = Array.isArray(a.symbols) ? a.symbols : [];
  const valid =
    typeof a.id === 'string' &&
    /^[\w-]{1,64}$/.test(a.id) &&
    typeof a.listId === 'string' &&
    a.listId.length <= 64 &&
    typeof a.listName === 'string' &&
    TEXT.test(a.listName) &&
    symbols.length <= MAX_SYMBOLS &&
    symbols.every((s) => typeof s === 'string' && s.length <= 200 && s.includes(':')) &&
    rule !== null &&
    isInterval(a.interval) &&
    typeof a.active === 'boolean' &&
    typeof a.created === 'number' &&
    (a.message === undefined || (typeof a.message === 'string' && a.message.length <= 500));
  if (!valid) {
    throw new HttpError(400, 'Invalid watchlist alert');
  }
  return {
    id: a.id!,
    listId: a.listId!,
    listName: a.listName!,
    symbols: [...new Set(symbols)],
    rule: rule!,
    interval: a.interval!,
    active: a.active!,
    created: a.created!,
    ...(a.message ? { message: a.message } : {}),
  };
}

export function parseListAlerts(body: unknown): ListAlert[] {
  if (!Array.isArray(body) || body.length > MAX_ALERTS) {
    throw new HttpError(400, 'Invalid watchlist alerts');
  }
  const out = body.map(parseListAlert);
  if (new Set(out.map((a) => a.id)).size !== out.length) {
    throw new HttpError(400, 'Duplicate alert ids');
  }
  return out;
}

// A US stock's day closes with the regular session at 4 pm New York time; other bars when their period ends.
const barEnd = (time: number, interval: Interval, ms: number) => {
  if (intervalUnit(interval) !== 'M') {
    return time + ms;
  }
  const d = new Date(time);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + Math.round(ms / (30 * DAY)), d.getUTCDate(), d.getUTCHours());
};

export function closed(symbol: string, bar: Candle, ms: number, now: number, interval: Interval = '1d') {
  if (ms === DAY && parseSymbol(symbol).market === 'us') {
    return now >= newYorkDayStart(bar.time) + 16 * 3_600_000 + SETTLE_MS;
  }
  return now >= barEnd(bar.time, interval, ms) + SETTLE_MS;
}

const crosses = (rule: ScreenRule) => rule.op === 'crosses-above' || rule.op === 'crosses-below';

// Watchlist alerts: each active one looks at its symbols' latest closed bar once per bar, and fires for those where
// the rule has just started to hold (or, for a cross, crossed on that bar). A symbol's first look only records
// where it stands, so creating an alert or restarting the server doesn't replay old signals.
export class ListAlertService {
  private alerts: ListAlert[];
  private readonly file: JsonFile<ListAlert[]>;
  private readonly bars: () => BarFeed;
  private readonly onEvent: (event: AlertEvent) => void;
  private readonly now: () => number;
  private readonly seenFile: JsonFile<Record<string, number>>;
  private readonly seen: Map<string, number>;
  private readonly due = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly checked = new Map<string, number>();
  private run: Promise<void> | null = null;
  private again = false;

  constructor(dataDir: string, bars: () => BarFeed, onEvent: (event: AlertEvent) => void, now = () => Date.now()) {
    this.file = new JsonFile(join(dataDir, 'list-alerts.json'));
    this.alerts = this.load();
    this.seenFile = new JsonFile(join(dataDir, 'list-alert-seen.json'));
    this.seen = new Map(Object.entries(this.seenFile.read({})));
    this.bars = bars;
    this.onEvent = onEvent;
    this.now = now;
  }

  // A release can remove what a saved alert watches. The rest keep running, and a copy keeps the ones that can't.
  checks(): AlertCheck[] {
    return this.alerts
      .filter((a) => a.active)
      .map((a) => ({ id: a.id, kind: 'watchlist', subject: a.listName, checked: this.checked.get(a.id) ?? null }));
  }

  private load() {
    const saved: unknown = this.file.read([]);
    const rows: unknown[] = Array.isArray(saved) ? saved : [];
    const alerts = new Map<string, ListAlert>();
    for (const raw of rows) {
      try {
        const alert = parseListAlert(raw);
        alerts.set(alert.id, alert);
      } catch {}
    }
    if (alerts.size !== rows.length) {
      console.error(`[alerts] ${rows.length - alerts.size} of ${rows.length} watchlist alerts are invalid; ${this.file.keepCopy('invalid')}`);
    }
    return [...alerts.values()];
  }

  start() {
    this.timer ??= setInterval(() => void this.tick(), TICK_MS);
    void this.tick();
  }

  close() {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  list() {
    return this.alerts;
  }

  replace(next: ListAlert[]) {
    const ids = new Set(next.map((a) => a.id));
    for (const key of this.seen.keys()) {
      if (!ids.has(key.slice(0, key.indexOf('|')))) {
        this.seen.delete(key);
      }
    }
    // Paused, edited or newly added to the list: it starts afresh, rather than reporting from before it asked.
    const was = new Map(this.alerts.map((a) => [a.id, a]));
    for (const a of next) {
      const old = was.get(a.id);
      const edited = !old || JSON.stringify(old.rule) !== JSON.stringify(a.rule) || old.interval !== a.interval;
      for (const symbol of a.symbols) {
        if (!a.active || edited || !old.symbols.includes(symbol)) {
          this.seen.delete(`${a.id}|${symbol}`);
        }
      }
    }
    for (const id of this.due.keys()) {
      if (!ids.has(id)) {
        this.due.delete(id);
      }
    }
    this.alerts = next;
    void this.file.write(next);
    void this.tick();
    return next;
  }

  // A device sends what it changed, so one that hasn't seen another's alert can't erase it.
  change(set: ListAlert[], remove: string[]) {
    const gone = new Set([...remove, ...set.map((a) => a.id)]);
    return this.replace([...this.alerts.filter((a) => !gone.has(a.id)), ...set]);
  }

  flush() {
    return Promise.all([this.file.write(this.alerts), this.seenFile.write(Object.fromEntries(this.seen))]);
  }

  // A tick asked for while one runs (an alert just edited) runs once more after it; either way the promise settles
  // when the alerts are idle again.
  tick(): Promise<void> {
    if (this.run) {
      this.again = true;
      return this.run;
    }
    this.run = (async () => {
      do {
        this.again = false;
        await this.pass();
      } while (this.again);
    })().finally(() => (this.run = null));
    return this.run;
  }

  private async pass() {
    for (const alert of this.alerts) {
      const now = this.now();
      if (!alert.active || now < (this.due.get(alert.id) ?? 0)) {
        continue;
      }
      const step = Math.min(intervalMs(alert.interval), MAX_STEP);
      this.due.set(alert.id, Math.ceil((now + 1) / step) * step + SETTLE_MS);
      await this.check(alert);
      this.checked.set(alert.id, this.now());
      void this.seenFile.write(Object.fromEntries(this.seen));
    }
  }

  private async check(alert: ListAlert) {
    const queue = [...alert.symbols];
    const worker = async () => {
      for (let symbol = queue.shift(); symbol; symbol = queue.shift()) {
        await this.checkSymbol(alert, symbol).catch(() => {});
      }
    };
    await Promise.all(Array.from({ length: FETCHES_AT_ONCE }, worker));
  }

  private async checkSymbol(alert: ListAlert, symbol: string) {
    const ms = intervalMs(alert.interval);
    const now = this.now();
    const key = `${alert.id}|${symbol}`;
    const before = this.seen.get(key);
    const missed = before === undefined ? 0 : Math.min(MAX_MISSED_BARS, Math.ceil((now - before) / ms));
    const limit = barsFor([alert.rule]) + 2 + missed;
    const candles = await this.bars().fetchCandles(symbol, alert.interval, { limit, regularHours: true });
    while (candles.length && !closed(symbol, candles[candles.length - 1], ms, now, alert.interval)) {
      candles.pop();
    }
    const last = candles[candles.length - 1];
    if (!last || candles.length < 3) {
      return;
    }
    if (!this.alerts.includes(alert) || (before !== undefined && last.time <= before)) {
      return;
    }
    this.seen.set(key, last.time);
    if (before === undefined) {
      return;
    }
    const ctx = ruleContext(ms);
    const passes = (bars: Candle[]) => !!evaluateRule(alert.rule, bars, lastOutputs([alert.rule], bars, ctx))?.pass;
    // Newest first: however many bars closed while the server was off, one alert says so.
    for (let end = candles.length; end >= 3 && candles[end - 1].time > before; end--) {
      const bars = candles.slice(0, end);
      if (passes(bars) && (crosses(alert.rule) || !passes(bars.slice(0, -1)))) {
        const bar = candles[end - 1];
        const when = end === candles.length ? '' : `, on the bar of ${new Date(bar.time).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
        void this.seenFile.write(Object.fromEntries(this.seen));
        this.onEvent({
          alertId: alert.id,
          symbol,
          text: `${tickerOf(symbol)} ${describeRule(alert.rule)} · ${intervalLabel(alert.interval)} (${alert.listName})${when}`,
          price: bar.close,
          time: now,
          ...(alert.message ? { message: alert.message } : {}),
        });
        return;
      }
    }
  }
}

export function createListAlertsApi(service: ListAlertService): Handler {
  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/list-alerts') {
      return false;
    }
    try {
      if (req.method === 'GET') {
        return sendJson(res, 200, service.list());
      }
      if (req.method === 'POST') {
        const { set, remove } = ((await readJson(req)) ?? {}) as { set?: unknown; remove?: unknown };
        if (!Array.isArray(remove) || !remove.every((id) => typeof id === 'string')) {
          throw new HttpError(400, 'Invalid watchlist alerts');
        }
        return sendJson(res, 200, service.change(parseListAlerts(set), remove));
      }
      throw new HttpError(405, 'Method not allowed');
    } catch (e) {
      return sendError(res, e);
    }
  };
}
