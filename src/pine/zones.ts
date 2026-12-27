import type { Runtime } from './runtime.ts';

const HOUR = 3_600_000;
const FIXED = /^(?:UTC|GMT)\s*(?:([+-])(\d{1,2})(?::?(\d{2}))?)?$/i;

export const exchangeZone = (rt: Runtime) => (rt.ctx.zone === 'new-york' ? 'America/New_York' : 'Etc/UTC');

const WEEK = 168 * HOUR;

interface Zone {
  // The offset when it never changes, and otherwise what tells it.
  fixed: number | null;
  formatter: Intl.DateTimeFormat | null;
  // Each week's offset, or null for a week the clocks change in, whose hours are told one by one.
  weeks: Map<number, number | null>;
  hours: Map<number, number>;
}

const zones = new Map<string, Zone>();

function fixedOffset(name: string) {
  const m = FIXED.exec(name.trim());
  return m && (m[1] ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) * 60_000 : 0);
}

function formatter(zone: string) {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
  } catch {
    return null;
  }
}

function zoneOf(name: string) {
  let zone = zones.get(name);
  if (!zone) {
    const fixed = fixedOffset(name);
    const told = fixed === null ? formatter(name) : null;
    zone = { fixed: told ? null : (fixed ?? 0), formatter: told, weeks: new Map(), hours: new Map() };
    zones.set(name, zone);
  }
  return zone;
}

function told(zone: Zone, at: number) {
  const p: Record<string, number> = {};
  for (const part of zone.formatter!.formatToParts(at)) {
    p[part.type] = Number(part.value);
  }
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - at;
}

export function zoneOffset(time: number, name: string) {
  const zone = zoneOf(name);
  if (zone.fixed !== null) {
    return zone.fixed;
  }
  const week = Math.floor(time / WEEK);
  let offset = zone.weeks.get(week);
  if (offset === undefined) {
    const start = told(zone, week * WEEK);
    offset = start === told(zone, (week + 1) * WEEK) ? start : null;
    zone.weeks.set(week, offset);
  }
  if (offset !== null) {
    return offset;
  }
  const hour = Math.floor(time / HOUR);
  let exact = zone.hours.get(hour);
  if (exact === undefined) {
    exact = told(zone, hour * HOUR);
    zone.hours.set(hour, exact);
  }
  return exact;
}

export const wallClock = (time: number, zone: string) => new Date(time + zoneOffset(time, zone));

export function fromWallClock(wall: number, zone: string) {
  const first = wall - zoneOffset(wall, zone);
  return wall - zoneOffset(first, zone);
}

// A date string with no zone of its own reads as UTC, not as the computer's local time.
export function parseDate(text: string) {
  const s = text.trim();
  if (/^\d{4}-\d{2}-\d{2}T[\d:.]+$/.test(s)) {
    return Date.parse(`${s}Z`);
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s) || /(Z|[+-]\d{2}:?\d{2}|GMT|UTC)$/i.test(s)) {
    return Date.parse(s);
  }
  return Date.parse(`${s} UTC`);
}

interface SessionRange {
  from: number;
  to: number;
  days: number;
}

const sessions = new Map<string, SessionRange[] | null>();

function parseSession(text: string): SessionRange[] | null {
  let ranges = sessions.get(text);
  if (ranges !== undefined) {
    return ranges;
  }
  ranges = [];
  const [spans, dayList] = text.replace(/\s/g, '').split(':');
  const days = dayList ? [...dayList].reduce((m, d) => m | (1 << (Number(d) - 1)), 0) : 0x7f;
  for (const span of spans.toLowerCase() === '24x7' ? ['0000-0000'] : spans.split(',')) {
    const m = /^(\d{2})(\d{2})-(\d{2})(\d{2})$/.exec(span);
    if (!m) {
      ranges = null;
      break;
    }
    ranges.push({ from: Number(m[1]) * 60 + Number(m[2]), to: Number(m[3]) * 60 + Number(m[4]), days });
  }
  sessions.set(text, ranges);
  return ranges;
}

export function inSession(time: number, session: string, zone: string) {
  const ranges = parseSession(session);
  if (!ranges) {
    return true;
  }
  const d = wallClock(time, zone);
  const minute = d.getUTCHours() * 60 + d.getUTCMinutes();
  const day = d.getUTCDay();
  for (const r of ranges) {
    if (r.from < r.to) {
      if (minute >= r.from && minute < r.to && r.days & (1 << day)) {
        return true;
      }
    } else if ((minute >= r.from && r.days & (1 << day)) || (minute < r.to && r.days & (1 << ((day + 6) % 7)))) {
      return true;
    }
  }
  return false;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const PATTERN = /'[^']*'|y+|M+|d+|E+|H+|h+|m+|s+|S+|a|Z/g;

export function formatTime(time: number, pattern: string, zone: string) {
  const offset = zoneOffset(time, zone);
  const d = new Date(time + offset);
  const pad = (n: number, width: number) => String(n).padStart(width, '0');
  return pattern.replace(PATTERN, (t) => {
    const n = t.length;
    switch (t[0]) {
      case "'":
        return t.length === 2 ? "'" : t.slice(1, -1);
      case 'y':
        return n === 2 ? pad(d.getUTCFullYear() % 100, 2) : pad(d.getUTCFullYear(), n);
      case 'M':
        return n >= 4 ? MONTHS[d.getUTCMonth()] : n === 3 ? MONTHS[d.getUTCMonth()].slice(0, 3) : pad(d.getUTCMonth() + 1, n);
      case 'd':
        return pad(d.getUTCDate(), n);
      case 'E':
        return n >= 4 ? DAYS[d.getUTCDay()] : DAYS[d.getUTCDay()].slice(0, 3);
      case 'H':
        return pad(d.getUTCHours(), n);
      case 'h':
        return pad(d.getUTCHours() % 12 || 12, n);
      case 'm':
        return pad(d.getUTCMinutes(), n);
      case 's':
        return pad(d.getUTCSeconds(), n);
      case 'S':
        return pad(d.getUTCMilliseconds(), 3).slice(0, n);
      case 'a':
        return d.getUTCHours() < 12 ? 'AM' : 'PM';
      default: {
        const minutes = Math.round(offset / 60_000);
        return `${minutes < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(minutes) / 60), 2)}${pad(Math.abs(minutes) % 60, 2)}`;
      }
    }
  });
}
