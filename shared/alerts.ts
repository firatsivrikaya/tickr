export type AlertCondition = 'cross' | 'crossUp' | 'crossDown' | 'above' | 'below' | 'enterChannel' | 'exitChannel';

export type LineReach = 'segment' | 'ray' | 'extended';

// A drawn line an alert follows. Its level is interpolated in trading time between the two points, the way the
// chart lays bars out evenly, so it matches the line on screen across nights and weekends.
export interface AlertLine {
  t1: number;
  p1: number;
  t2: number;
  p2: number;
  reach: LineReach;
  // Parallel channels: the second line runs through p1 + offset and p2 + offset.
  offset?: number;
  // The chart was on a log scale, where a straight line is linear in log price.
  log?: boolean;
  // Which hours the chart counted bars in, and whether each bar was a whole trading day.
  hours?: 'regular' | 'extended';
  daily?: boolean;
  drawingId?: string;
  label: string;
}

export interface Alert {
  id: string;
  symbol: string;
  condition: AlertCondition;
  price: number;
  repeat: boolean;
  active: boolean;
  message?: string;
  created: number;
  fired?: number;
  line?: AlertLine;
}

export interface AlertEvent {
  alertId: string;
  symbol: string;
  text: string;
  price: number;
  time: number;
  message?: string;
}

export const CONDITIONS: Record<AlertCondition, string> = {
  cross: 'Crossing',
  crossUp: 'Crossing up',
  crossDown: 'Crossing down',
  above: 'Greater than',
  below: 'Less than',
  enterChannel: 'Entering',
  exitChannel: 'Exiting',
};

export const LINE_CONDITIONS: AlertCondition[] = ['cross', 'crossUp', 'crossDown', 'above', 'below'];
export const CHANNEL_CONDITIONS: AlertCondition[] = ['exitChannel', 'enterChannel'];
const LINE_LABEL = /^[\w ,.()-]{1,40}$/;

// Measures how far apart two moments are in trading time, the axis a chart lays bars out on.
export interface TradingClock {
  elapsed(from: number, to: number): number;
}

export const CONTINUOUS: TradingClock = { elapsed: (from, to) => to - from };

// Trading time over a calendar of sessions: milliseconds inside sessions, or whole sessions when every bar is a
// trading day. Outside the calendar it falls back to wall time, so a line still has a level.
export function sessionClock(sessions: { start: number; end: number }[], daily: boolean): TradingClock {
  const cum = [0];
  for (const s of sessions) cum.push(cum[cum.length - 1] + (daily ? 1 : s.end - s.start));
  const position = (t: number) => {
    if (sessions.length === 0) return t;
    const first = sessions[0];
    const last = sessions[sessions.length - 1];
    if (t < first.start) return (t - first.start) / (daily ? first.end - first.start : 1);
    if (t >= last.end) return cum[sessions.length] + (t - last.end) / (daily ? last.end - last.start : 1);
    let lo = 0;
    let hi = sessions.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (sessions[mid].start <= t) lo = mid;
      else hi = mid - 1;
    }
    const s = sessions[lo];
    const into = Math.min(t, s.end) - s.start;
    return cum[lo] + (daily ? into / (s.end - s.start) : into);
  };
  return { elapsed: (from, to) => position(to) - position(from) };
}

export function lineLevel(line: AlertLine, t: number, clock: TradingClock, shift = 0) {
  const span = clock.elapsed(line.t1, line.t2);
  if (span === 0) return NaN;
  const s = clock.elapsed(line.t1, t) / span;
  if (s < 0 && line.reach !== 'extended') return NaN;
  if (s > 1 && line.reach === 'segment') return NaN;
  const [a, b] = [line.p1 + shift, line.p2 + shift];
  if (!line.log) return a + s * (b - a);
  return a > 0 && b > 0 ? Math.exp(Math.log(a) + s * (Math.log(b) - Math.log(a))) : NaN;
}

export function alertLevel(alert: Alert, t: number, clock: TradingClock) {
  return alert.line ? lineLevel(alert.line, t, clock) : alert.price;
}

export const REPEAT_COOLDOWN_MS = 60_000;
export const ALERT_LOG_LIMIT = 100;

const SYMBOL_ID = /^[A-Z0-9]{1,12}:[A-Z0-9][A-Z0-9.\-]{0,19}$/;

export function triggered(condition: AlertCondition, level: number, prev: number | undefined, price: number) {
  if (condition === 'above') return price > level;
  if (condition === 'below') return price < level;
  if (prev === undefined) return false;
  const up = prev < level && price >= level;
  const down = prev > level && price <= level;
  if (condition === 'crossUp') return up;
  if (condition === 'crossDown') return down;
  return up || down;
}

export function alertTriggered(alert: Alert, prev: number | undefined, price: number, now: number, clock: TradingClock) {
  const { line } = alert;
  if (!line) return triggered(alert.condition, alert.price, prev, price);
  const level = lineLevel(line, now, clock);
  if (!Number.isFinite(level)) return false;
  if (alert.condition !== 'enterChannel' && alert.condition !== 'exitChannel') {
    return triggered(alert.condition, level, prev, price);
  }
  const other = lineLevel(line, now, clock, line.offset ?? 0);
  if (prev === undefined || !Number.isFinite(other)) return false;
  const [lo, hi] = level < other ? [level, other] : [other, level];
  const was = prev >= lo && prev <= hi;
  const is = price >= lo && price <= hi;
  return alert.condition === 'enterChannel' ? !was && is : was && !is;
}

export function describeAlert(alert: Alert, ticker: string, level: string) {
  const verb = CONDITIONS[alert.condition].toLowerCase();
  if (!alert.line) return `${ticker} ${verb} ${level}`;
  if (alert.condition === 'enterChannel' || alert.condition === 'exitChannel') return `${ticker} ${verb} ${alert.line.label}`;
  return `${ticker} ${verb} ${alert.line.label} (${level})`;
}

export function fireAlert(
  alert: Alert,
  price: number,
  now: number,
  ticker: string,
  format: (price: number) => string,
  level = alert.price,
) {
  const event: AlertEvent = {
    alertId: alert.id,
    symbol: alert.symbol,
    text: describeAlert(alert, ticker, format(level)),
    price,
    time: now,
    message: alert.message,
  };
  return { alert: { ...alert, fired: now, active: alert.repeat }, event };
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function isAlertLine(value: unknown): value is AlertLine {
  if (!value || typeof value !== 'object') return false;
  const l = value as Record<string, unknown>;
  return (
    finite(l.t1) &&
    finite(l.p1) &&
    finite(l.t2) &&
    finite(l.p2) &&
    (l.reach === 'segment' || l.reach === 'ray' || l.reach === 'extended') &&
    (l.offset === undefined || finite(l.offset)) &&
    (l.log === undefined || typeof l.log === 'boolean') &&
    (l.hours === undefined || l.hours === 'regular' || l.hours === 'extended') &&
    (l.daily === undefined || typeof l.daily === 'boolean') &&
    (l.drawingId === undefined || (typeof l.drawingId === 'string' && l.drawingId.length <= 64)) &&
    typeof l.label === 'string' &&
    LINE_LABEL.test(l.label)
  );
}

export function isAlert(value: unknown): value is Alert {
  if (!value || typeof value !== 'object') return false;
  const a = value as Record<string, unknown>;
  const channel = a.condition === 'enterChannel' || a.condition === 'exitChannel';
  if (a.line !== undefined && !isAlertLine(a.line)) return false;
  if (channel && (a.line as AlertLine | undefined)?.offset === undefined) return false;
  return (
    typeof a.id === 'string' &&
    a.id.length > 0 &&
    a.id.length <= 64 &&
    typeof a.symbol === 'string' &&
    SYMBOL_ID.test(a.symbol) &&
    typeof a.condition === 'string' &&
    a.condition in CONDITIONS &&
    typeof a.price === 'number' &&
    Number.isFinite(a.price) &&
    a.price > 0 &&
    typeof a.repeat === 'boolean' &&
    typeof a.active === 'boolean' &&
    typeof a.created === 'number' &&
    (a.message === undefined || (typeof a.message === 'string' && a.message.length <= 500)) &&
    (a.fired === undefined || typeof a.fired === 'number')
  );
}

export class AlertEngine {
  private readonly last = new Map<string, number>();
  private readonly onFire: (alert: Alert, price: number, now: number, level: number) => void;

  constructor(onFire: (alert: Alert, price: number, now: number, level: number) => void) {
    this.onFire = onFire;
  }

  // `clockFor` gives the trading clock a line alert is measured on, or null while it isn't known yet (a calendar
  // still loading), in which case that alert waits for a later price.
  check(
    alerts: Alert[],
    symbol: string,
    price: number,
    now = Date.now(),
    clockFor: (alert: Alert) => TradingClock | null = () => CONTINUOUS,
  ) {
    const prev = this.last.get(symbol);
    this.last.set(symbol, price);
    for (const alert of alerts) {
      if (!alert.active || alert.symbol !== symbol) continue;
      if (alert.repeat && alert.fired !== undefined && now - alert.fired < REPEAT_COOLDOWN_MS) continue;
      const clock = alert.line ? clockFor(alert) : CONTINUOUS;
      if (clock && alertTriggered(alert, prev, price, now, clock)) this.onFire(alert, price, now, alertLevel(alert, now, clock));
    }
  }

  forget(symbol: string) {
    this.last.delete(symbol);
  }
}

export interface SessionWindow {
  preOpen: number;
  open: number;
  close: number;
  postClose: number;
}

const WEEK = 7 * 86_400_000;

// Loads a symbol's sessions; a market that never closes answers null right away, so its alerts need no wait.
export type SessionLoader = (symbol: string, from: number, to: number) => Promise<SessionWindow[] | null> | null;

// Trading clocks for line alerts, built from each symbol's session calendar. A clock is rebuilt in the background
// when a line or the present moves outside the loaded range; until the first one arrives, clockFor returns null.
export class TradingClocks {
  private readonly cache = new Map<string, { from: number; to: number; clock: TradingClock | null; loading: boolean }>();
  private readonly load: SessionLoader;

  constructor(load: SessionLoader) {
    this.load = load;
  }

  clockFor(alert: Alert, now = Date.now()): TradingClock | null {
    const line = alert.line;
    if (!line) return CONTINUOUS;
    const regular = line.hours === 'regular';
    const key = `${alert.symbol}|${regular}|${!!line.daily}`;
    const need = Math.min(line.t1, line.t2);
    const entry = this.cache.get(key);
    if (entry && entry.from <= need && entry.to >= now) return entry.clock;
    if (!entry?.loading) {
      const from = need - 4 * WEEK;
      const to = now + 8 * WEEK;
      const pending = this.load(alert.symbol, from, to);
      if (!pending) {
        this.cache.set(key, { from: -Infinity, to: Infinity, clock: CONTINUOUS, loading: false });
        return CONTINUOUS;
      }
      this.cache.set(key, { from: entry?.from ?? 0, to: entry?.to ?? 0, clock: entry?.clock ?? null, loading: true });
      pending
        .then((sessions) => {
          const windows = sessions?.map((s) => (regular ? { start: s.open, end: s.close } : { start: s.preOpen, end: s.postClose }));
          const clock = windows ? sessionClock(windows, !!line.daily) : CONTINUOUS;
          this.cache.set(key, { from, to, clock, loading: false });
        })
        .catch(() => {
          setTimeout(() => {
            const failed = this.cache.get(key);
            if (failed) failed.loading = false;
          }, 60_000);
        });
    }
    return entry?.clock ?? null;
  }
}
