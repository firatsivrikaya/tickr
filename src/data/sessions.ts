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

export function newYorkMonthStart(t: number) {
  const local = new Date(t + newYorkOffset(t));
  const first = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1);
  return first - newYorkOffset(first + 4 * HOUR);
}
