import { join } from 'node:path';
import type { EconomicEvent } from '../shared/calendar.ts';
import { newYorkTime } from '../src/data/sessions.ts';
import { HttpError, sendError, sendJson, type Handler } from './http.ts';
import { JsonFile } from './jsonFile.ts';

// US release schedules, all public: the Bureau of Labor Statistics' and the Bureau of Economic Analysis' calendars,
// and the Fed's page of FOMC meetings. BLS answers only requests that name a contact, so its releases need one
// configured (the same address the SEC asks for). Every event seen is kept on disk, so an outage changes nothing.
const BLS_URL = 'https://www.bls.gov/schedule/news_release/bls.ics';
const BEA_URL = 'https://www.bea.gov/news/schedule/ics/online-calendar-subscription.ics';
const FOMC_URL = 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm';
const TTL = 12 * 60 * 60_000;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

// The releases worth a marker, by the start of their title, with the name and weight tickr gives them.
const BLS_RELEASES: [string, string, EconomicEvent['importance']][] = [
  ['Consumer Price Index', 'CPI', 3],
  ['Employment Situation', 'Jobs report (NFP)', 3],
  ['Producer Price Index', 'PPI', 2],
  ['Job Openings and Labor Turnover Survey', 'JOLTS job openings', 2],
  ['Employment Cost Index', 'Employment cost index', 2],
  ['U.S. Import and Export Price Indexes', 'Import and export prices', 1],
];

interface IcsEvent {
  t: number;
  summary: string;
}

// The VEVENTs of an iCalendar file: folded lines joined, times in UTC ("…Z") or New York ("TZID=US-Eastern").
export function parseIcs(text: string): IcsEvent[] {
  const lines = text.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
  const out: IcsEvent[] = [];
  let summary = '';
  let t = NaN;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      summary = '';
      t = NaN;
    } else if (line.startsWith('SUMMARY')) {
      summary = line.slice(line.indexOf(':') + 1).replace(/\\([,;\\])/g, '$1').trim();
    } else if (line.startsWith('DTSTART')) {
      const m = /:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})\d{2}(Z?)$/.exec(line);
      if (m) {
        const [, y, mo, d, h, mi, z] = m;
        t = z ? Date.UTC(+y, +mo - 1, +d, +h, +mi) : newYorkTime(`${y}-${mo}-${d}`, `${h}:${mi}`);
      }
    } else if (line === 'END:VEVENT' && summary && Number.isFinite(t)) {
      out.push({ t, summary });
    }
  }
  return out;
}

export function blsEvents(ics: string): EconomicEvent[] {
  return parseIcs(ics).flatMap(({ t, summary }) => {
    const known = BLS_RELEASES.find(([prefix]) => summary.startsWith(prefix));
    return known ? [{ t, title: known[1], source: 'BLS' as const, importance: known[2] }] : [];
  });
}

export function beaEvents(ics: string): EconomicEvent[] {
  return parseIcs(ics).flatMap(({ t, summary }): EconomicEvent[] => {
    if (/^(Gross Domestic Product,|GDP \()/.test(summary)) {
      const estimate = /\((Advance|Second|Third)/i.exec(summary)?.[1].toLowerCase();
      return [{ t, title: estimate ? `GDP (${estimate})` : 'GDP', source: 'BEA', importance: 3 }];
    }
    if (summary.startsWith('Personal Income and Outlays')) {
      return [{ t, title: 'PCE inflation and spending', source: 'BEA', importance: 3 }];
    }
    if (summary.startsWith('U.S. International Trade in Goods and Services')) {
      return [{ t, title: 'Trade balance', source: 'BEA', importance: 1 }];
    }
    return [];
  });
}

// Each year's meetings on the Fed's page: a month ("April/May" when a meeting spans two) and its days ("28-29",
// "30-1", "17-18*" with projections). The decision comes at 2 pm New York time on the last day.
export function fomcEvents(html: string): EconomicEvent[] {
  const out: EconomicEvent[] = [];
  for (const year of html.split(/<h4><a id="\d+">/).slice(1)) {
    const y = /^(\d{4}) FOMC Meetings/.exec(year)?.[1];
    if (!y) {
      continue;
    }
    const meeting = /fomc-meeting__month[^>]*><strong>([^<]+)<\/strong>[\s\S]*?fomc-meeting__date[^>]*>([^<]+)</g;
    for (const [, monthText, daysText] of year.matchAll(meeting)) {
      const month = MONTHS.indexOf(monthText.split('/').pop()!.trim().toLowerCase());
      const day = /(\d+)\*?\s*$/.exec(daysText.trim())?.[1];
      if (month < 0 || !day || /notation|unscheduled|cancel/i.test(daysText)) {
        continue;
      }
      const date = `${y}-${String(month + 1).padStart(2, '0')}-${day.padStart(2, '0')}`;
      const projections = daysText.includes('*');
      const title = projections ? 'FOMC rate decision and projections' : 'FOMC rate decision';
      out.push({ t: newYorkTime(date, '14:00'), title, source: 'Fed', importance: 3 });
    }
  }
  return out;
}

interface Saved {
  events: EconomicEvent[];
}

export class EconomicCalendar {
  private readonly file: JsonFile<Saved>;
  private events: EconomicEvent[];
  private loading: { at: number; done: Promise<void> } | null = null;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly contact: string | undefined;

  constructor(dataDir: string, contact?: string, fetchFn: typeof fetch = (u, i) => fetch(u, i), now = () => Date.now()) {
    this.file = new JsonFile(join(dataDir, 'calendar.json'));
    const saved = this.file.read({ events: [] });
    this.events = Array.isArray(saved?.events) ? saved.events : [];
    this.contact = contact;
    this.fetchFn = fetchFn;
    this.now = now;
  }

  // Whether CPI and the jobs report can be had: BLS needs a contact address.
  get hasLabourData() {
    return !!this.contact;
  }

  async list(): Promise<EconomicEvent[]> {
    if (!this.loading || this.now() - this.loading.at >= TTL) {
      this.loading = { at: this.now(), done: this.load() };
    }
    await this.loading.done;
    return this.events;
  }

  private async load() {
    const text = (url: string, agent: string) =>
      this.fetchFn(url, { headers: { 'User-Agent': agent } }).then((r) => {
        if (!r.ok) {
          throw new HttpError(502, `${new URL(url).host}: ${r.status}`);
        }
        return r.text();
      });
    const browser = 'Mozilla/5.0 tickr';
    const sources: [EconomicEvent['source'], Promise<EconomicEvent[]>][] = [
      ['BEA', text(BEA_URL, browser).then(beaEvents)],
      ['Fed', text(FOMC_URL, browser).then(fomcEvents)],
    ];
    if (this.contact) {
      sources.push(['BLS', text(BLS_URL, `tickr/1.0 (${this.contact})`).then(blsEvents)]);
    }
    const settled = await Promise.allSettled(sources.map(([, p]) => p));
    // A source that answered replaces what was kept from it; one that failed keeps its old events.
    const fresh = new Map<string, EconomicEvent[]>();
    sources.forEach(([source], k) => {
      const r = settled[k];
      if (r.status === 'fulfilled' && r.value.length) {
        fresh.set(source, r.value);
      }
    });
    if (!fresh.size) {
      return;
    }
    const kept = this.events.filter((e) => !fresh.has(e.source));
    const next = [...kept, ...[...fresh.values()].flat()].sort((a, b) => a.t - b.t);
    if (JSON.stringify(next) !== JSON.stringify(this.events)) {
      this.events = next;
      void this.file.write({ events: next });
    }
  }
}

export function createCalendarApi(calendar: EconomicCalendar): Handler {
  return async function handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/calendar') {
      return false;
    }
    try {
      if (req.method !== 'GET') {
        throw new HttpError(405, 'Method not allowed');
      }
      return sendJson(res, 200, { events: await calendar.list(), labour: calendar.hasLabourData });
    } catch (e) {
      return sendError(res, e);
    }
  };
}
