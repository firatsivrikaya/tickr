import { newYorkDayStart, newYorkMonthStart, newYorkWeekStart } from './sessions.ts';

export type Interval = string;
// T counts trades rather than time.
type Unit = 'T' | 's' | 'm' | 'h' | 'd' | 'w' | 'M';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const UNIT_MS: Record<Unit, number> = { T: SECOND, s: SECOND, m: MINUTE, h: HOUR, d: DAY, w: WEEK, M: 30 * DAY };
const MAX_COUNT: Record<Unit, number> = { T: 10_000, s: 86_400, m: 10_080, h: 8_760, d: 3_650, w: 520, M: 120 };
const FIRST_MONDAY = 4 * DAY;

const UNIT_WORDS: Record<string, Unit> = {
  t: 'T', tick: 'T', ticks: 'T',
  s: 's', sec: 's', secs: 's', second: 's', seconds: 's',
  min: 'm', mins: 'm', minute: 'm', minutes: 'm',
  h: 'h', hr: 'h', hrs: 'h', hour: 'h', hours: 'h',
  d: 'd', day: 'd', days: 'd',
  w: 'w', wk: 'w', week: 'w', weeks: 'w',
  mo: 'M', mon: 'M', month: 'M', months: 'M',
};

const unitOf = (suffix: string): Unit | undefined =>
  suffix === '' || suffix === 'm' ? 'm' : suffix === 'M' ? 'M' : UNIT_WORDS[suffix.toLowerCase()];

function split(interval: Interval): { count: number; unit: Unit } {
  const unit = interval.slice(-1) as Unit;
  return { count: Number(interval.slice(0, -1)), unit };
}

const canonical = (count: number, unit: Unit): Interval => {
  if (unit === 's' && count % 60 === 0) {
    return canonical(count / 60, 'm');
  }
  if (unit === 'm' && count % 60 === 0) {
    return canonical(count / 60, 'h');
  }
  if (unit === 'h' && count % 24 === 0) {
    return canonical(count / 24, 'd');
  }
  return `${count}${unit}`;
};

// Lowercase "m" is minutes and uppercase "M" is months, as on most charting platforms.
export function parseInterval(text: string): Interval | null {
  const match = /^\s*(\d*)\s*([a-z]*)\s*$/i.exec(text);
  if (!match) {
    return null;
  }
  const [, digits, suffix] = match;
  if (!digits && !suffix) {
    return null;
  }
  const count = digits ? Number(digits) : 1;
  const unit = unitOf(suffix);
  if (!unit || !Number.isInteger(count) || count < 1 || count > MAX_COUNT[unit]) {
    return null;
  }
  return canonical(count, unit);
}

export const isInterval = (value: unknown): value is Interval => typeof value === 'string' && parseInterval(value) === value;

export function pineInterval(tf: string): Interval | null {
  const m = /^(\d*)([SDWM]?)$/.exec(tf.trim());
  if (!m) {
    return null;
  }
  const n = Number(m[1] || 1);
  const unit = m[2];
  const name = unit === 'S' ? `${n}s` : unit === 'D' ? `${n}d` : unit === 'W' ? `${n}w` : unit === 'M' ? `${n}M` : n % 60 === 0 ? `${n / 60}h` : `${n}m`;
  return isInterval(name) ? name : null;
}

export const isTicks = (interval: Interval) => interval.endsWith('T');
export const intervalCount = (interval: Interval) => split(interval).count;

// Bars of trades have no length; they count as a second, the shortest there is.
export function intervalMs(interval: Interval) {
  const { count, unit } = split(interval);
  return unit === 'T' ? SECOND : count * UNIT_MS[unit];
}

export const intervalUnit = (interval: Interval) => split(interval).unit;

export function intervalLabel(interval: Interval) {
  const { count, unit } = split(interval);
  return unit === 'd' || unit === 'w' ? `${count}${unit.toUpperCase()}` : interval;
}

export function intervalName(interval: Interval) {
  const { count, unit } = split(interval);
  const names: Record<Unit, string> = { T: 'trade', s: 'second', m: 'minute', h: 'hour', d: 'day', w: 'week', M: 'month' };
  return `${count} ${names[unit]}${count === 1 ? '' : 's'}`;
}

export interface Calendar {
  dayStart(t: number): number;
  weekStart(t: number): number;
  monthStart(t: number): number;
}

export const UTC_CALENDAR: Calendar = {
  dayStart: (t) => Math.floor(t / DAY) * DAY,
  weekStart: (t) => Math.floor((t - FIRST_MONDAY) / WEEK) * WEEK + FIRST_MONDAY,
  monthStart: (t) => {
    const d = new Date(t);
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
  },
};

export const NEW_YORK_CALENDAR: Calendar = {
  dayStart: newYorkDayStart,
  weekStart: newYorkWeekStart,
  monthStart: newYorkMonthStart,
};

// Midday UTC falls on the same calendar date in every market we serve, so it identifies a day unambiguously.
const middayOf = (start: number) => Math.floor(start / DAY) * DAY + DAY / 2;

export function periodStart(t: number, interval: Interval, calendar: Calendar) {
  const { count, unit } = split(interval);
  const ms = count * UNIT_MS[unit];
  if (unit === 's' || unit === 'm' || unit === 'h') {
    if (ms > DAY) {
      return Math.floor(t / ms) * ms;
    }
    const day = calendar.dayStart(t);
    return day + Math.floor((t - day) / ms) * ms;
  }
  if (unit === 'd') {
    const day = Math.floor(middayOf(calendar.dayStart(t)) / DAY);
    return calendar.dayStart((day - (day % count)) * DAY + DAY / 2);
  }
  if (unit === 'w') {
    const week = Math.floor((middayOf(calendar.weekStart(t)) - FIRST_MONDAY) / WEEK);
    return calendar.weekStart((week - (week % count)) * WEEK + FIRST_MONDAY + DAY / 2);
  }
  const first = new Date(middayOf(calendar.monthStart(t)));
  const month = first.getUTCFullYear() * 12 + first.getUTCMonth();
  const start = month - (month % count);
  return calendar.monthStart(Date.UTC(Math.floor(start / 12), start % 12, 1, 12));
}

// The largest native interval that tiles `interval` exactly. Day, week and month bars only build on their own
// one-unit native, because providers anchor multi-day natives (e.g. 3-day bars) to dates we can't rely on. Weeks and
// months fall back to days for providers whose own weekly and monthly bars start on arbitrary dates.
export function baseInterval(interval: Interval, natives: readonly Interval[]): Interval | null {
  if (natives.includes(interval)) {
    return interval;
  }
  const { unit } = split(interval);
  if (unit === 'T') {
    return null;
  }
  if (unit === 'd' || unit === 'w' || unit === 'M') {
    if (natives.includes(`1${unit}`)) {
      return `1${unit}`;
    }
    return unit !== 'd' && natives.includes('1d') ? '1d' : null;
  }
  const ms = intervalMs(interval);
  const candidates = natives.filter((n) => 'smh'.includes(intervalUnit(n)) && ms % intervalMs(n) === 0 && DAY % intervalMs(n) === 0);
  return candidates.sort((a, b) => intervalMs(b) - intervalMs(a))[0] ?? null;
}

// A day alone means its middle, so the day's own bar is the one centred whatever time zone its bars start in.
export function parseMoment(text: string) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?$/.exec(text.trim());
  if (!m) {
    return null;
  }
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(year, month - 1, day, m[4] ? Number(m[4]) : 12, m[5] ? Number(m[5]) : 0);
  return d.getMonth() === month - 1 && d.getDate() === day ? d.getTime() : null;
}
