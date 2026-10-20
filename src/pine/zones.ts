import type { Runtime } from './runtime.ts';

const HOUR = 3_600_000;
const FIXED = /^(?:UTC|GMT)\s*(?:([+-])(\d{1,2})(?::?(\d{2}))?)?$/i;

// The zone a script's dates are in when it names none: the chart's exchange, as `syminfo.timezone` reports it.
export const exchangeZone = (rt: Runtime) => (rt.ctx.zone === 'new-york' ? 'America/New_York' : 'Etc/UTC');

const formatters = new Map<string, Intl.DateTimeFormat | null>();
const offsets = new Map<string, number>();

function formatter(zone: string) {
  let f = formatters.get(zone);
  if (f === undefined) {
    try {
      f = new Intl.DateTimeFormat('en-US', {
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
      f = null;
    }
    formatters.set(zone, f);
  }
  return f;
}

// How far a zone runs ahead of UTC at an instant, in ms: fixed for `UTC+3` or `GMT-05:30`, from the IANA database for
// `America/New_York`, and 0 for a zone it doesn't know. Offsets only change on the hour, so they're cached per hour.
export function zoneOffset(time: number, zone: string) {
  const fixed = FIXED.exec(zone.trim());
  if (fixed) {
    return fixed[1] ? (fixed[1] === '-' ? -1 : 1) * (Number(fixed[2]) * 60 + Number(fixed[3] ?? 0)) * 60_000 : 0;
  }
  const hour = Math.floor(time / HOUR);
  const key = `${zone}|${hour}`;
  let offset = offsets.get(key);
  if (offset === undefined) {
    const f = formatter(zone);
    offset = 0;
    if (f) {
      const at = hour * HOUR;
      const p: Record<string, number> = {};
      for (const part of f.formatToParts(at)) {
        p[part.type] = Number(part.value);
      }
      offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - at;
    }
    if (offsets.size > 50_000) {
      offsets.clear();
    }
    offsets.set(key, offset);
  }
  return offset;
}

// The instant as a Date whose UTC fields read as the wall clock in the zone.
export const wallClock = (time: number, zone: string) => new Date(time + zoneOffset(time, zone));

// The instant a wall-clock time in the zone names, given as if it were UTC.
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

// `0930-1600`, `1700-0900` (overnight), `0930-1200,1300-1600`, each optionally `:23456` for its days (1 is Sunday),
// or `24x7`. Null when the text isn't a session.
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

// Whether a bar opening at `time` falls in the session, on the zone's wall clock. A range that ends at or before it
// starts runs overnight, and belongs to the day it starts on.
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

// The instant on the zone's wall clock, written with Java date pattern letters as str.format_time takes them.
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
