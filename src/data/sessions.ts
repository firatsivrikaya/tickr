import type { WireSession } from '../../shared/stocks.ts';
import type { TradingSession } from './types.ts';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const utcDay = (t: number) => Math.floor(t / DAY);

const dstCache = new Map<number, [number, number]>();

function nthSunday(year: number, month: number, n: number) {
  const first = new Date(Date.UTC(year, month, 1)).getUTCDay();
  return 1 + ((7 - first) % 7) + 7 * (n - 1);
}

function usDst(year: number): [number, number] {
  let range = dstCache.get(year);
  if (!range) {
    range = [Date.UTC(year, 2, nthSunday(year, 2, 2), 7), Date.UTC(year, 10, nthSunday(year, 10, 1), 6)];
    dstCache.set(year, range);
  }
  return range;
}

export function newYorkOffset(t: number) {
  const [start, end] = usDst(new Date(t).getUTCFullYear());
  return t >= start && t < end ? -4 * HOUR : -5 * HOUR;
}

export const newYorkDay = (t: number) => Math.floor((t + newYorkOffset(t)) / DAY);

export function newYorkDayStart(t: number) {
  const day = newYorkDay(t) * DAY;
  return day - newYorkOffset(day + 4 * HOUR);
}

export function newYorkWeekStart(t: number) {
  const day = newYorkDay(t);
  const mondayBased = (day + 3) % 7;
  const monday = (day - mondayBased) * DAY;
  return monday - newYorkOffset(monday + 4 * HOUR);
}

// A New York wall-clock time on a given date ('2026-11-27', '09:30') as a UTC timestamp.
export function newYorkTime(date: string, hhmm: string) {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  const local = Date.UTC(y, m - 1, d, hh, mm);
  return local - newYorkOffset(local + 4 * HOUR);
}

// A US trading day. Stocks trade overnight on Blue Ocean from 8 pm the evening before.
export function stockSession(day: WireSession): TradingSession {
  const [y, m, d] = day.d.split('-').map(Number);
  const eve = new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
  return {
    nightOpen: newYorkTime(eve, '20:00'),
    preOpen: newYorkTime(day.d, day.pre),
    open: newYorkTime(day.d, day.o),
    close: newYorkTime(day.d, day.c),
    postClose: newYorkTime(day.d, day.post),
  };
}

export function newYorkMonthStart(t: number) {
  const local = new Date(t + newYorkOffset(t));
  const first = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1);
  return first - newYorkOffset(first + 4 * HOUR);
}
