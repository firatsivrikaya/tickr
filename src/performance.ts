import type { Candle } from './data/types.ts';

const DAY = 86_400_000;

export function closeOn(daily: readonly Candle[], date: string) {
  const end = Date.parse(date) + DAY;
  let close: number | undefined;
  for (const c of daily) {
    if (c.time >= end) {
      break;
    }
    close = c.close;
  }
  return close;
}

const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);
const monthsBefore = (now: number, months: number) => {
  const d = new Date(now);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - months);
  d.setUTCDate(Math.min(day, new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()));
  return isoDay(d.getTime());
};
export const SPANS: [label: string, since: (now: number) => string][] = [
  ['1W', (now) => isoDay(now - 7 * DAY)],
  ['1M', (now) => monthsBefore(now, 1)],
  ['3M', (now) => monthsBefore(now, 3)],
  ['6M', (now) => monthsBefore(now, 6)],
  ['YTD', (now) => `${new Date(now).getUTCFullYear() - 1}-12-31`],
  ['1Y', (now) => monthsBefore(now, 12)],
];

export interface Performance {
  spans: { label: string; change: number | null }[];
  low: number;
  high: number;
}

export const basesOf = (daily: readonly Candle[], now = Date.now()) => SPANS.map(([, since]) => closeOn(daily, since(now)) ?? null);

export const changeSince = (price: number, base: number | null) => (base ? price / base - 1 : null);

export function yearRange(daily: readonly Candle[], now = Date.now()) {
  let low = Infinity;
  let high = -Infinity;
  for (const c of daily) {
    if (c.time >= now - 365 * DAY) {
      low = Math.min(low, c.low);
      high = Math.max(high, c.high);
    }
  }
  return { low, high };
}

export function performanceOf(daily: readonly Candle[], price: number, now = Date.now()): Performance {
  const { low, high } = yearRange(daily, now);
  const spans = basesOf(daily, now).map((base, k) => ({ label: SPANS[k][0], change: changeSince(price, base) }));
  return { spans, low: Math.min(price, low), high: Math.max(price, high) };
}

const RECENT_DAYS = 30;

const finished = (daily: readonly Candle[], now: number) => (daily.length && daily[daily.length - 1].time + DAY > now ? daily.slice(0, -1) : daily);

// How far a day's close usually is from the last one's, over 30 days, as a yearly figure.
export function volatilityOf(daily: readonly Candle[], daysPerYear: number, now = Date.now()) {
  const closes = finished(daily, now).slice(-RECENT_DAYS - 1).map((c) => c.close);
  if (closes.length <= RECENT_DAYS || closes.some((c) => !(c > 0))) {
    return null;
  }
  const moves = closes.slice(1).map((c, i) => Math.log(c / closes[i]));
  const mean = moves.reduce((sum, m) => sum + m, 0) / moves.length;
  return Math.sqrt((moves.reduce((sum, m) => sum + (m - mean) ** 2, 0) / (moves.length - 1)) * daysPerYear);
}

export function tradedPerDay(daily: readonly Candle[], now = Date.now()) {
  const days = finished(daily, now).slice(-RECENT_DAYS);
  const total = days.reduce((sum, c) => sum + c.close * c.volume, 0);
  return total > 0 ? total / days.length : null;
}
