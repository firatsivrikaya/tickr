import { spreadOf } from '../src/data/spreadFormula.ts';
import { intervalLabel } from '../src/data/intervals.ts';
import { SCRIPT_HASH } from './scripts.ts';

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
  offset?: number;
  // The chart was on a log scale, where a straight line is linear in log price.
  log?: boolean;
  hours?: 'regular' | 'extended';
  daily?: boolean;
  drawingId?: string;
  part?: string;
  label: string;
}

export interface AlertTerm {
  condition: AlertCondition;
  price: number;
  line?: AlertLine;
  study?: AlertStudy;
}

export interface Alert extends AlertTerm {
  id: string;
  symbol: string;
  repeat: boolean;
  active: boolean;
  message?: string;
  created: number;
  fired?: number;
  expires?: number;
  // Conditions that must hold together with the alert's own.
  also?: AlertTerm[];
}

export const termsOf = (alert: Alert): AlertTerm[] => (alert.also ? [alert, ...alert.also] : [alert]);

export const studiesOf = (alert: Alert) => termsOf(alert).flatMap((t) => t.study ?? []);

// One with an indicator among its conditions is judged on bars, and any other on each price.
export const onBars = (alert: Alert) => termsOf(alert).some((t) => t.study);

// What a tab changed: the alerts it created or edited, and the ids it deleted. The server keeps every other alert as
// it has it, so a tab that missed a firing can't turn that alert back on by saving another one.
export interface AlertChange {
  set: Alert[];
  remove: string[];
}

export interface AlertStudy {
  id: string;
  params: Record<string, number>;
  texts?: Record<string, string>;
  label: string;
  series: string[];
  // The series index the condition is about, or -1 for the close price.
  subject: number;
  // The series index it is compared with, or -1 for `value`.
  target: number;
  value?: number;
  interval: string;
  hours?: 'regular' | 'extended';
  onClose: boolean;
  // For a user script: the hash of its source. The subject is one of its alertcondition() series, which is 1 on
  // bars where the condition holds, and the alert fires when it turns on.
  script?: string;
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
const LINE_PART = /^[\w.:-]{1,24}$/;

export interface TradingClock {
  elapsed(from: number, to: number): number;
}

export const CONTINUOUS: TradingClock = { elapsed: (from, to) => to - from };

// Trading time over a calendar of sessions: milliseconds inside sessions, or whole sessions when every bar is a
// trading day. Outside the calendar it falls back to wall time, so a line still has a level.
export function sessionClock(sessions: { start: number; end: number }[], daily: boolean): TradingClock {
  const cum = [0];
  for (const s of sessions) {
    cum.push(cum[cum.length - 1] + (daily ? 1 : s.end - s.start));
  }
  const position = (t: number) => {
    if (sessions.length === 0) {
      return t;
    }
    const first = sessions[0];
    const last = sessions[sessions.length - 1];
    if (t < first.start) {
      return (t - first.start) / (daily ? first.end - first.start : 1);
    }
    if (t >= last.end) {
      return cum[sessions.length] + (t - last.end) / (daily ? last.end - last.start : 1);
    }
    let lo = 0;
    let hi = sessions.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (sessions[mid].start <= t) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    const s = sessions[lo];
    const into = Math.min(t, s.end) - s.start;
    return cum[lo] + (daily ? into / (s.end - s.start) : into);
  };
  return { elapsed: (from, to) => position(to) - position(from) };
}

export function lineLevel(line: AlertLine, t: number, clock: TradingClock, shift = 0) {
  const span = clock.elapsed(line.t1, line.t2);
  if (span === 0) {
    return NaN;
  }
  const s = clock.elapsed(line.t1, t) / span;
  if (s < 0 && line.reach !== 'extended') {
    return NaN;
  }
  if (s > 1 && line.reach === 'segment') {
    return NaN;
  }
  const [a, b] = [line.p1 + shift, line.p2 + shift];
  if (!line.log) {
    return a + s * (b - a);
  }
  return a > 0 && b > 0 ? Math.exp(Math.log(a) + s * (Math.log(b) - Math.log(a))) : NaN;
}

export function alertLevel(alert: AlertTerm, t: number, clock: TradingClock) {
  return alert.line ? lineLevel(alert.line, t, clock) : alert.price;
}

export const REPEAT_COOLDOWN_MS = 60_000;

export const expired = (alert: Alert, now: number) => alert.expires !== undefined && now >= alert.expires;

// Turns off the alerts whose time is up; the same array when there are none.
export function expire(alerts: Alert[], now: number) {
  return alerts.some((a) => a.active && expired(a, now))
    ? alerts.map((a) => (a.active && expired(a, now) ? { ...a, active: false } : a))
    : alerts;
}

export function nextExpiry(alerts: Alert[]) {
  let next = Infinity;
  for (const a of alerts) {
    if (a.active && a.expires !== undefined && a.expires < next) {
      next = a.expires;
    }
  }
  return next;
}
export const ALERT_LOG_LIMIT = 100;

const SYMBOL_ID = /^[A-Z0-9]{1,12}:[A-Z0-9][A-Z0-9.\-]{0,19}$/;

export function triggered(condition: AlertCondition, level: number, prev: number | undefined, price: number) {
  if (condition === 'above') {
    return price > level;
  }
  if (condition === 'below') {
    return price < level;
  }
  if (prev === undefined) {
    return false;
  }
  const up = prev < level && price >= level;
  const down = prev > level && price <= level;
  if (condition === 'crossUp') {
    return up;
  }
  if (condition === 'crossDown') {
    return down;
  }
  return up || down;
}

export function alertTriggered(alert: AlertTerm, prev: number | undefined, price: number, now: number, clock: TradingClock) {
  const { line } = alert;
  if (!line) {
    return triggered(alert.condition, alert.price, prev, price);
  }
  const level = lineLevel(line, now, clock);
  if (!Number.isFinite(level)) {
    return false;
  }
  if (alert.condition !== 'enterChannel' && alert.condition !== 'exitChannel') {
    return triggered(alert.condition, level, prev, price);
  }
  const other = lineLevel(line, now, clock, line.offset ?? 0);
  if (prev === undefined || !Number.isFinite(other)) {
    return false;
  }
  const [lo, hi] = level < other ? [level, other] : [other, level];
  const was = prev >= lo && prev <= hi;
  const is = price >= lo && price <= hi;
  return alert.condition === 'enterChannel' ? !was && is : was && !is;
}

// Touching counts as crossing, as for prices.
export function seriesTriggered(condition: AlertCondition, a0: number, b0: number, a1: number, b1: number) {
  if (!Number.isFinite(a1) || !Number.isFinite(b1)) {
    return false;
  }
  if (condition === 'above') {
    return a1 > b1;
  }
  if (condition === 'below') {
    return a1 < b1;
  }
  if (!Number.isFinite(a0) || !Number.isFinite(b0)) {
    return false;
  }
  const up = a0 < b0 && a1 >= b1;
  const down = a0 > b0 && a1 <= b1;
  if (condition === 'crossUp') {
    return up;
  }
  if (condition === 'crossDown') {
    return down;
  }
  return condition === 'cross' && (up || down);
}

export interface BarClose {
  time: number;
  close: number;
}

// A price or line condition over two bars: a cross holds for the whole bar that closed, or stands, on the other side.
export function barTriggered(term: AlertTerm, prev: BarClose, cur: BarClose, clock: TradingClock) {
  const { line, condition } = term;
  if (!line) {
    return seriesTriggered(condition, prev.close, term.price, cur.close, term.price);
  }
  const [was, is] = [lineLevel(line, prev.time, clock), lineLevel(line, cur.time, clock)];
  if (condition !== 'enterChannel' && condition !== 'exitChannel') {
    return seriesTriggered(condition, prev.close, was, cur.close, is);
  }
  const inside = (bar: BarClose, level: number) => {
    const other = lineLevel(line, bar.time, clock, line.offset ?? 0);
    return Number.isFinite(level + other) ? bar.close >= Math.min(level, other) && bar.close <= Math.max(level, other) : null;
  };
  const [before, now] = [inside(prev, was), inside(cur, is)];
  return before !== null && now !== null && before !== now && now === (condition === 'enterChannel');
}

// "MACD 12 26 9" already names its MACD series, so only add a series name the label doesn't start with.
function seriesName(study: AlertStudy, index: number) {
  if (index < 0 || study.series.length < 2) {
    return study.label;
  }
  const name = study.series[index];
  return study.label.toLowerCase().startsWith(name.toLowerCase()) ? study.label : `${study.label} ${name}`;
}

const formatLevel = (v: number) => (Number.isInteger(v) ? v.toFixed(2) : String(Number(v.toPrecision(6))));

function studyTargetText(study: AlertStudy) {
  if (study.target < 0) {
    return formatLevel(study.value ?? NaN);
  }
  return study.subject < 0 ? seriesName(study, study.target) : study.series[study.target];
}

function termText(term: AlertTerm, level: string | null) {
  const verb = CONDITIONS[term.condition].toLowerCase();
  const { study, line } = term;
  if (study?.script) {
    return `${study.label}: ${study.series[study.subject]}`;
  }
  if (study) {
    const target = studyTargetText(study);
    return study.subject < 0 ? `${verb} ${target}` : `${seriesName(study, study.subject)} ${verb} ${target}`;
  }
  if (!line) {
    return `${verb} ${level ?? formatLevel(term.price)}`;
  }
  const channel = term.condition === 'enterChannel' || term.condition === 'exitChannel';
  return channel || level === null ? `${verb} ${line.label}` : `${verb} ${line.label} (${level})`;
}

const onPrice = ({ study }: AlertTerm) => !study || (study.subject < 0 && !study.script);

export function describeTerm(term: AlertTerm) {
  const text = `${onPrice(term) ? 'price ' : ''}${termText(term, null)}`;
  return term.study ? `${text} (${intervalLabel(term.study.interval)})` : text;
}

export function describeAlert(alert: Alert, ticker: string, level: string) {
  const own = `${ticker} ${termText(alert, level)}`;
  if (!alert.also) {
    return own;
  }
  const first = alert.study ? `${own} (${intervalLabel(alert.study.interval)})` : own;
  return [first, ...alert.also.map(describeTerm)].join(' and ');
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
  if (!value || typeof value !== 'object') {
    return false;
  }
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
    (l.part === undefined || (typeof l.part === 'string' && LINE_PART.test(l.part))) &&
    typeof l.label === 'string' &&
    LINE_LABEL.test(l.label)
  );
}

const STUDY_ID = /^[a-z0-9]{1,24}$/;
const SCRIPT_ID = /^script:[a-z0-9]{1,24}$/;
const MAX_SERIES = 64;
// Scripts can have many settings: VuManChu Cipher B has 66.
const MAX_PARAMS = 256;
const MAX_TEXT = 500;
const STUDY_TEXT = /^[\w %.,()+\-\u2212/]{1,40}$/;

export function studyText(name: string, fallback = 'Alert') {
  const text = name.replace(/[^\w %.,()+\-\u2212/]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40).trim();
  return text || fallback;
}

const INTERVAL = /^[1-9]\d{0,5}[smhdwM]$/;
const index = (v: unknown, max: number): v is number => Number.isInteger(v) && (v as number) >= -1 && (v as number) < max;

function isAlertStudy(value: unknown): value is AlertStudy {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const s = value as Record<string, unknown>;
  const series = s.series;
  if (!Array.isArray(series) || series.length === 0 || series.length > MAX_SERIES || !series.every((n) => typeof n === 'string' && STUDY_TEXT.test(n))) {
    return false;
  }
  const script = s.script === undefined ? STUDY_ID.test(String(s.id)) : SCRIPT_ID.test(String(s.id)) && SCRIPT_HASH.test(String(s.script));
  const params = s.params;
  if (!params || typeof params !== 'object' || Array.isArray(params)) {
    return false;
  }
  const entries = Object.entries(params);
  const texts = s.texts === undefined ? [] : s.texts && typeof s.texts === 'object' && !Array.isArray(s.texts) ? Object.entries(s.texts) : null;
  return (
    texts !== null &&
    texts.length <= MAX_PARAMS &&
    texts.every(([k, v]) => /^\w{1,24}$/.test(k) && typeof v === 'string' && v.length <= MAX_TEXT) &&
    typeof s.id === 'string' &&
    script &&
    (s.script === undefined || (Number(s.subject) >= 0 && s.target === -1)) &&
    entries.length <= MAX_PARAMS &&
    entries.every(([k, v]) => /^\w{1,24}$/.test(k) && finite(v)) &&
    typeof s.label === 'string' &&
    STUDY_TEXT.test(s.label) &&
    index(s.subject, series.length) &&
    index(s.target, series.length) &&
    s.subject !== s.target &&
    !(s.subject === -1 && s.target === -1) &&
    (s.target !== -1 || finite(s.value)) &&
    (s.value === undefined || finite(s.value)) &&
    typeof s.interval === 'string' &&
    INTERVAL.test(s.interval) &&
    (s.hours === undefined || s.hours === 'regular' || s.hours === 'extended') &&
    typeof s.onClose === 'boolean'
  );
}

function isAlertTerm(value: unknown): value is AlertTerm {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const a = value as Record<string, unknown>;
  const channel = a.condition === 'enterChannel' || a.condition === 'exitChannel';
  if (a.line !== undefined && !isAlertLine(a.line)) {
    return false;
  }
  if (channel && (a.line as AlertLine | undefined)?.offset === undefined) {
    return false;
  }
  if (a.study !== undefined && (!isAlertStudy(a.study) || channel || a.line !== undefined)) {
    return false;
  }
  return (
    typeof a.condition === 'string' &&
    Object.hasOwn(CONDITIONS, a.condition) &&
    typeof a.price === 'number' &&
    Number.isFinite(a.price) &&
    (a.price > 0 || a.study !== undefined)
  );
}

export function isAlert(value: unknown): value is Alert {
  if (!isAlertTerm(value)) {
    return false;
  }
  const a = value as unknown as Record<string, unknown>;
  return (
    typeof a.id === 'string' &&
    a.id.length > 0 &&
    a.id.length <= 64 &&
    typeof a.symbol === 'string' &&
    (SYMBOL_ID.test(a.symbol) || spreadOf(a.symbol) !== null) &&
    typeof a.repeat === 'boolean' &&
    typeof a.active === 'boolean' &&
    typeof a.created === 'number' &&
    (a.message === undefined || (typeof a.message === 'string' && a.message.length <= 500)) &&
    (a.fired === undefined || typeof a.fired === 'number') &&
    (a.expires === undefined || finite(a.expires)) &&
    (a.also === undefined || (Array.isArray(a.also) && a.also.length > 0 && a.also.every(isAlertTerm)))
  );
}

// The trading clock a line is measured on, or null while it isn't known yet (a calendar still loading), in which case
// the alert waits.
export type ClockFor = (symbol: string, line: AlertLine) => TradingClock | null;

export class AlertEngine {
  private readonly last: Map<string, number>;
  private readonly onFire: (alert: Alert, price: number, now: number, level: number) => void;

  // `seen` is what each symbol last traded at, so a cross while nothing was watching still counts.
  constructor(onFire: (alert: Alert, price: number, now: number, level: number) => void, seen: Record<string, number> = {}) {
    this.onFire = onFire;
    this.last = new Map(Object.entries(seen));
  }

  get seen() {
    return Object.fromEntries(this.last);
  }

  check(
    alerts: Alert[],
    symbol: string,
    price: number,
    now = Date.now(),
    clockFor: ClockFor = () => CONTINUOUS,
  ) {
    const prev = this.last.get(symbol);
    this.last.set(symbol, price);
    const clockOf = (t: AlertTerm) => (t.line ? clockFor(symbol, t.line) : CONTINUOUS);
    const holds = (t: AlertTerm) => {
      const clock = clockOf(t);
      return clock !== null && alertTriggered(t, prev, price, now, clock);
    };
    for (const alert of alerts) {
      if (!alert.active || alert.symbol !== symbol || onBars(alert) || expired(alert, now)) {
        continue;
      }
      if (alert.repeat && alert.fired !== undefined && now - alert.fired < REPEAT_COOLDOWN_MS) {
        continue;
      }
      if (termsOf(alert).every(holds)) {
        this.onFire(alert, price, now, alertLevel(alert, now, clockOf(alert) ?? CONTINUOUS));
      }
    }
  }

  forget(symbol: string) {
    this.last.delete(symbol);
  }
}

export interface SessionWindow {
  nightOpen: number;
  preOpen: number;
  open: number;
  close: number;
  postClose: number;
}

const WEEK = 7 * 86_400_000;

// Loads a symbol's sessions; a market that never closes answers null right away, so its alerts need no wait.
export type SessionLoader = (symbol: string, from: number, to: number) => Promise<SessionWindow[] | null> | null;

export class TradingClocks {
  private readonly cache = new Map<string, { from: number; to: number; clock: TradingClock | null; loading: boolean }>();
  private readonly load: SessionLoader;

  constructor(load: SessionLoader) {
    this.load = load;
  }

  clockFor(symbol: string, line: AlertLine, now = Date.now()): TradingClock | null {
    const regular = line.hours === 'regular';
    const key = `${symbol}|${regular}|${!!line.daily}`;
    const need = Math.min(line.t1, line.t2);
    const entry = this.cache.get(key);
    if (entry && entry.from <= need && entry.to >= now) {
      return entry.clock;
    }
    if (!entry?.loading) {
      const from = need - 4 * WEEK;
      const to = now + 8 * WEEK;
      const pending = this.load(symbol, from, to);
      if (!pending) {
        this.cache.set(key, { from: -Infinity, to: Infinity, clock: CONTINUOUS, loading: false });
        return CONTINUOUS;
      }
      this.cache.set(key, { from: entry?.from ?? 0, to: entry?.to ?? 0, clock: entry?.clock ?? null, loading: true });
      pending
        .then((sessions) => {
          const windows = sessions?.map((s) => (regular ? { start: s.open, end: s.close } : { start: s.nightOpen, end: s.postClose }));
          const clock = windows ? sessionClock(windows, !!line.daily) : CONTINUOUS;
          this.cache.set(key, { from, to, clock, loading: false });
        })
        .catch(() => {
          setTimeout(() => {
            const failed = this.cache.get(key);
            if (failed) {
              failed.loading = false;
            }
          }, 60_000);
        });
    }
    return entry?.clock ?? null;
  }
}
