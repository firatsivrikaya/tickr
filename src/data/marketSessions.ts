import { newYorkDay, newYorkOffset } from './sessions.ts';
import type { TradingSession } from './types.ts';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// A market that opens on one evening in New York and closes the next day, Sunday evening to Friday, as futures and
// spot forex do. Times are minutes after midnight in New York; a session belongs to the day it closes on.
export interface MarketHours {
  open: number;
  close: number;
}

export const FUTURES_HOURS: MarketHours = { open: 18 * 60, close: 17 * 60 };
export const FOREX_HOURS: MarketHours = { open: 17 * 60, close: 17 * 60 };
export const BRENT_HOURS: MarketHours = { open: 20 * 60, close: 18 * 60 };

const newYorkWall = (day: number, minutes: number) => {
  const local = day * DAY + minutes * MINUTE;
  return local - newYorkOffset(local + 4 * HOUR);
};

const weekday = (day: number) => (day + 4) % 7;
const trades = (day: number) => weekday(day) !== 0 && weekday(day) !== 6;

const sessionOn = (hours: MarketHours, day: number): TradingSession => {
  const open = newYorkWall(day - 1, hours.open);
  const close = newYorkWall(day, hours.close);
  return { preOpen: open, open, close, postClose: close };
};

export function marketSessions(hours: MarketHours, from: number, to: number): TradingSession[] {
  const sessions: TradingSession[] = [];
  for (let day = newYorkDay(from) - 1; day <= newYorkDay(to) + 1; day++) {
    if (trades(day)) {
      sessions.push(sessionOn(hours, day));
    }
  }
  return sessions;
}

// The trading day a moment falls in, counted in days since 1970 like `newYorkDay`, whether or not the market is open.
export const tradingDay = (hours: MarketHours, t: number) => newYorkDay(t + DAY - hours.open * MINUTE);

// The trading day of the session trading at `t`, or NaN while the market is closed.
export function sessionDay(hours: MarketHours, t: number) {
  const day = tradingDay(hours, t);
  if (!trades(day)) {
    return NaN;
  }
  const { open, close } = sessionOn(hours, day);
  return t >= open && t < close ? day : NaN;
}
