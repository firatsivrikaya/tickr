import { newYorkDay, newYorkOffset } from './sessions.ts';
import type { TradingSession } from './types.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Times are minutes after midnight in New York; a session belongs to the day it closes on.
export interface MarketHours {
  open: number;
  close: number;
  // The cash session inside the futures one, where the market has one; extended hours are the rest.
  regular?: { open: number; close: number };
  // The sessions of a year that close early (the minute they close at) or not at all (null), by trading day.
  holidays: (year: number) => ReadonlyMap<number, number | null>;
}

const weekday = (day: number) => (day + 4) % 7;
const trades = (day: number) => weekday(day) !== 0 && weekday(day) !== 6;
const dateDay = (year: number, month: number, date: number) => Date.UTC(year, month, date) / DAY;

// The nth given weekday (0 is Sunday) of a month, or its last one for n = -1.
function nthWeekday(year: number, month: number, wanted: number, n: number) {
  if (n < 0) {
    const last = dateDay(year, month + 1, 0);
    return last - ((weekday(last) - wanted + 7) % 7);
  }
  const first = dateDay(year, month, 1);
  return first + ((wanted - weekday(first) + 7) % 7) + 7 * (n - 1);
}

// A holiday on a Saturday is kept the Friday before, one on a Sunday the Monday after.
const observed = (day: number) => (weekday(day) === 6 ? day - 1 : weekday(day) === 0 ? day + 1 : day);

// Easter Sunday by the anonymous Gregorian algorithm.
function easter(year: number) {
  const a = year % 19;
  const [b, c] = [Math.floor(year / 100), year % 100];
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((8 * b + 13) / 25) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  return dateDay(year, month - 1, ((h + l - 7 * m + 114) % 31) + 1);
}

const byYear = (holidays: (year: number) => Map<number, number | null>) => {
  const cache = new Map<number, ReadonlyMap<number, number | null>>();
  return (year: number) => {
    let found = cache.get(year);
    if (!found) {
      found = holidays(year);
      cache.set(year, found);
    }
    return found;
  };
};

const EARLY_CLOSE = 13 * 60;
const LATE_EARLY_CLOSE = 13 * 60 + 15;

// New Year's Day on a Saturday isn't moved to the Friday before.
const usFuturesHolidays = byYear((year) => {
  const days = new Map<number, number | null>();
  const thanksgiving = nthWeekday(year, 10, 4, 4);
  const early = [nthWeekday(year, 0, 1, 3), nthWeekday(year, 1, 1, 3), nthWeekday(year, 4, 1, -1), observed(dateDay(year, 6, 4))];
  early.push(nthWeekday(year, 8, 1, 1), thanksgiving);
  if (year >= 2022) {
    early.push(observed(dateDay(year, 5, 19)));
  }
  for (const day of early) {
    days.set(day, EARLY_CLOSE);
  }
  days.set(thanksgiving + 1, LATE_EARLY_CLOSE);
  const christmas = observed(dateDay(year, 11, 25));
  const eve = dateDay(year, 11, 24);
  if (trades(eve) && eve !== christmas) {
    days.set(eve, LATE_EARLY_CLOSE);
  }
  const newYear = dateDay(year, 0, 1);
  for (const day of [christmas, easter(year) - 2, weekday(newYear) === 6 ? NaN : observed(newYear)]) {
    days.set(day, null);
  }
  return days;
});

const forexHolidays = byYear((year) => new Map<number, number | null>([[dateDay(year, 11, 25), null], [dateDay(year, 0, 1), null]]));

// New Year's Day on a Saturday isn't moved to the Friday before.
const usStockHolidays = byYear((year) => {
  const days = new Map<number, number | null>();
  const newYear = dateDay(year, 0, 1);
  const closed = [
    weekday(newYear) === 6 ? NaN : observed(newYear),
    nthWeekday(year, 1, 1, 3),
    easter(year) - 2,
    nthWeekday(year, 4, 1, -1),
    observed(dateDay(year, 6, 4)),
    nthWeekday(year, 8, 1, 1),
    nthWeekday(year, 10, 4, 4),
    observed(dateDay(year, 11, 25)),
  ];
  if (year >= 1998) {
    closed.push(nthWeekday(year, 0, 1, 3));
  }
  if (year >= 2022) {
    closed.push(observed(dateDay(year, 5, 19)));
  }
  for (const day of closed) {
    days.set(day, null);
  }
  return days;
});

export function usStocksTrade(t: number) {
  const day = Math.floor(t / DAY);
  return trades(day) && !usStockHolidays(new Date(t).getUTCFullYear()).has(day);
}

export function usStockHoliday(now: number) {
  const day = newYorkDay(now);
  return trades(day) && usStockHolidays(new Date(day * DAY).getUTCFullYear()).has(day);
}

export const FUTURES_HOURS: MarketHours = { open: 18 * 60, close: 17 * 60, holidays: usFuturesHolidays };
export const FOREX_HOURS: MarketHours = { open: 17 * 60, close: 17 * 60, holidays: forexHolidays };
export const EQUITY_FUTURES_HOURS: MarketHours = { ...FUTURES_HOURS, regular: { open: 9 * 60 + 30, close: 16 * 60 + 15 } };
export const BRENT_HOURS: MarketHours = { open: 20 * 60, close: 18 * 60, holidays: usFuturesHolidays };

const newYorkWall = (day: number, minutes: number) => {
  const local = day * DAY + minutes * MINUTE;
  return local - newYorkOffset(local + 4 * HOUR);
};

function sessionOn(hours: MarketHours, day: number): TradingSession | null {
  if (!trades(day)) {
    return null;
  }
  const holiday = hours.holidays(new Date(day * DAY).getUTCFullYear()).get(day);
  if (holiday === null) {
    return null;
  }
  const preOpen = newYorkWall(day - 1, hours.open);
  const postClose = newYorkWall(day, holiday ?? hours.close);
  const { regular } = hours;
  if (!regular) {
    return { nightOpen: preOpen, preOpen, open: preOpen, close: postClose, postClose };
  }
  const open = newYorkWall(day, regular.open);
  return { nightOpen: preOpen, preOpen, open, close: Math.min(newYorkWall(day, regular.close), postClose), postClose };
}

export function marketSessions(hours: MarketHours, from: number, to: number): TradingSession[] {
  const sessions: TradingSession[] = [];
  for (let day = newYorkDay(from) - 1; day <= newYorkDay(to) + 1; day++) {
    const session = sessionOn(hours, day);
    if (session) {
      sessions.push(session);
    }
  }
  return sessions;
}

export const tradingDay = (hours: MarketHours, t: number) => newYorkDay(t + DAY - hours.open * MINUTE);

export function sessionDay(hours: MarketHours, t: number) {
  const day = tradingDay(hours, t);
  const session = sessionOn(hours, day);
  return session && t >= session.preOpen && t < session.postClose ? day : NaN;
}
