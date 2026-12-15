import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TENORS, type YieldCurve } from '../shared/yields.ts';
import { HttpError, sendError, sendJson, type Handler } from './http.ts';
import { JsonFile } from './jsonFile.ts';

const FIRST_YEAR = 1990;
const TTL = 60 * 60_000;
// Within a day a copy is shown while it is read again; an older one could be missing a curve, so the new one is waited for.
const STALE = 24 * TTL;
const MAX_DATES = 12;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const COLUMNS: Record<string, (typeof TENORS)[number]> = {
  '1 Mo': '1M',
  '1.5 Month': '1.5M',
  '2 Mo': '2M',
  '3 Mo': '3M',
  '4 Mo': '4M',
  '6 Mo': '6M',
  '1 Yr': '1Y',
  '2 Yr': '2Y',
  '3 Yr': '3Y',
  '5 Yr': '5Y',
  '7 Yr': '7Y',
  '10 Yr': '10Y',
  '20 Yr': '20Y',
  '30 Yr': '30Y',
};

type Day = [day: string, yields: (number | null)[]];
interface Year {
  at: number;
  days: Day[];
}

const yearUrl = (year: number) =>
  `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${year}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${year}&page&_format=csv`;

// Newest first in the file, with the columns Treasury published that year: 'Date,"3 Mo","6 Mo",…'.
export function parseCurves(csv: string): Day[] {
  const [head, ...lines] = csv.split(/\r?\n/);
  const names = head.split(',').map((s) => s.replaceAll('"', '').trim());
  const at = TENORS.map((t) => names.findIndex((n) => Object.hasOwn(COLUMNS, n) && COLUMNS[n] === t));
  const out: Day[] = [];
  for (const line of lines) {
    const fields = line.split(',');
    const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(fields[0]);
    const yields = at.map((i) => (i > 0 && fields[i]?.trim() && Number.isFinite(Number(fields[i])) ? Number(fields[i]) : null));
    if (m && yields.some((y) => y !== null)) {
      out.push([`${m[3]}-${m[1]}-${m[2]}`, yields]);
    }
  }
  return out.sort(([a], [b]) => a.localeCompare(b));
}

export class TreasuryCurves {
  private readonly dir: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly years = new Map<number, Year>();
  private readonly pending = new Map<number, Promise<Year>>();

  constructor(dir: string, fetchFn: typeof fetch = (u, i) => fetch(u, i), now = () => Date.now()) {
    this.dir = dir;
    this.fetchFn = fetchFn;
    this.now = now;
  }

  copies() {
    return [...this.years].map(([year, { at }]) => ({ series: `treasury:${year}`, at }));
  }

  // Null before the first curve, in January 1990.
  async on(day: string): Promise<YieldCurve | null> {
    const newest = new Date(this.now()).getUTCFullYear();
    let year = Math.min(Number(day.slice(0, 4)), newest);
    // New Year's first days fall back on the year before's last curve.
    for (const oldest = Math.max(FIRST_YEAR, year - 1); year >= oldest; year--) {
      const { days } = await this.year(year);
      const found = days.findLast(([d]) => d <= day);
      if (found) {
        return { on: day, day: found[0], yields: found[1] };
      }
    }
    return null;
  }

  private path(year: number) {
    return join(this.dir, `treasury-${year}.json`);
  }

  // A year read after it ended never changes; the current one gains a curve each evening.
  private settled(year: number, held: Year) {
    return held.at > Date.UTC(year + 1, 0, 8) || this.now() - held.at < TTL;
  }

  private async year(year: number): Promise<Year> {
    let held = this.years.get(year);
    if (!held) {
      const saved = await readFile(this.path(year), 'utf8').then((text) => JSON.parse(text) as Year, () => undefined);
      held = this.years.get(year) ?? saved;
      if (held) {
        this.years.set(year, held);
      }
    }
    if (held && this.settled(year, held)) {
      return held;
    }
    let request = this.pending.get(year);
    if (!request) {
      request = this.load(year).finally(() => this.pending.delete(year));
      this.pending.set(year, request);
    }
    if (!held) {
      return request;
    }
    const copy = held;
    const fresh = request.catch(() => copy);
    return this.now() - copy.at < STALE ? copy : fresh;
  }

  private async load(year: number): Promise<Year> {
    const res = await this.fetchFn(yearUrl(year));
    // A new year has no file until its first curve is out.
    const unborn = res.status === 404 && year === new Date(this.now()).getUTCFullYear();
    if (!res.ok && !unborn) {
      throw new HttpError(502, `US Treasury: ${res.status}`);
    }
    const days = unborn ? [] : parseCurves(await res.text());
    if (!days.length && !unborn) {
      throw new HttpError(502, 'US Treasury returned no data');
    }
    const loaded = { at: this.now(), days };
    this.years.set(year, loaded);
    void new JsonFile<Year>(this.path(year)).write(loaded);
    return loaded;
  }
}

export function createYieldsApi(curves: TreasuryCurves): Handler {
  return async function handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/yields') {
      return false;
    }
    try {
      if (req.method !== 'GET') {
        throw new HttpError(405, 'Method not allowed');
      }
      const days = [...new Set((url.searchParams.get('on') ?? '').split(','))];
      if (days.length > MAX_DATES || !days.every((d) => DAY.test(d) && Number.isFinite(Date.parse(d)))) {
        throw new HttpError(400, 'Invalid dates');
      }
      return sendJson(res, 200, (await Promise.all(days.map((d) => curves.on(d)))).filter((c) => c !== null));
    } catch (e) {
      return sendError(res, e);
    }
  };
}
