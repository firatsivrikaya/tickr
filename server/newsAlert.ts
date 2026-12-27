import { join } from 'node:path';
import type { AlertEvent } from '../shared/alerts.ts';
import type { AlertCheck } from '../shared/health.ts';
import { EVERYTHING, hasWord, HOLDINGS, parseNewsAlert, wordsIn, type NewsAlert } from '../shared/newsAlert.ts';
import type { WireNews } from '../shared/stocks.ts';
import { newYorkDayStart } from '../src/data/sessions.ts';
import { newsTicker, parseSymbol, tickerOf } from '../src/data/symbols.ts';
import { HttpError, readJson, sendError, sendJson, type Handler } from './http.ts';
import { JsonFile } from './jsonFile.ts';

export interface NewsAlertOptions {
  dataDir: string;
  lists: () => { id: string; symbols: string[] }[];
  holdings: () => string[];
  // The newest 8-K reports of every company, as SEC's Atom feed, a page of a hundred at a time.
  filings: (start: number) => Promise<string>;
  companyOf: (symbol: string) => Promise<number | null>;
  news: (tickers: string[], since: number) => Promise<WireNews[]>;
  price: (symbol: string) => Promise<number>;
  onEvent: (event: AlertEvent) => void;
  now?: () => number;
}

interface Seen {
  from: number;
  filings: number;
  news: number;
  told: string[];
}

export interface Filing {
  id: string;
  company: number;
  time: number;
  url: string;
  isEarnings: boolean;
}

const HOUR = 3_600_000;
const TICK_MS = 60_000;
const PAGE = 100;
const MAX_PAGES = 10;
// Filings and stories can turn up a while after the time they carry, so each look goes back over the last one.
const FILING_OVERLAP = 10 * 60_000;
const NEWS_OVERLAP = HOUR;
const NEWS_CATCH_UP = 3 * HOUR;
const LATE = 30 * 60_000;
const MAX_TOLD = 2000;
// A story on more companies than this is a roundup.
const MOST_COMPANIES = 8;

export function readFilings(atom: string): Filing[] {
  return [...atom.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].flatMap(([, entry]) => {
    const company = Number(/\((\d{10})\) \(Filer\)/.exec(entry)?.[1]);
    const time = Date.parse(/<updated>([^<]+)</.exec(entry)?.[1] ?? '');
    const id = /accession-number=([\d-]+)/.exec(entry)?.[1];
    const url = /<link[^>]* href="(https:\/\/www\.sec\.gov\/[^"]+)"/.exec(entry)?.[1] ?? '';
    const form = /<category[^>]* term="([^"]*)"/.exec(entry)?.[1];
    return company && Number.isFinite(time) && id && form === '8-K' ? [{ id, company, time, url, isEarnings: /Item 2\.02\b/.test(entry) }] : [];
  });
}

// EDGAR takes filings from 6 am to 10 pm in New York on weekdays, and shows the last of them a little later.
export function isFilingTime(t: number) {
  const day = newYorkDayStart(t);
  const weekday = new Date(day + 12 * HOUR).getUTCDay();
  return weekday > 0 && weekday < 6 && t >= day + 6 * HOUR && t < day + 22.25 * HOUR;
}

const clock = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export class NewsAlertService {
  private rule: NewsAlert | null;
  private seen: Seen;
  private checked: number | null = null;
  private readonly file: JsonFile<NewsAlert | null>;
  private readonly seenFile: JsonFile<Seen | null>;
  private readonly options: NewsAlertOptions;
  private readonly now: () => number;
  private timer: ReturnType<typeof setInterval> | undefined;
  private run: Promise<void> | null = null;
  private hasLooked = false;

  constructor(options: NewsAlertOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.file = new JsonFile(join(options.dataDir, 'news-alert.json'));
    this.seenFile = new JsonFile(join(options.dataDir, 'news-alert-seen.json'));
    const saved = this.file.read(null);
    this.rule = parseNewsAlert(saved);
    if (saved !== null && !this.rule) {
      console.error(`[alerts] news-alert.json holds an invalid rule; ${this.file.keepCopy('invalid')}`);
    }
    const seen = this.seenFile.read(null);
    const isWhole = seen && [seen.from, seen.filings, seen.news].every(Number.isFinite) && Array.isArray(seen.told);
    this.seen = isWhole ? seen : this.fresh();
  }

  private fresh(): Seen {
    const now = this.now();
    return { from: now, filings: now, news: now, told: [] };
  }

  checks(): AlertCheck[] {
    return this.rule?.active ? [{ id: 'news', kind: 'news', subject: this.rule.name, checked: this.checked }] : [];
  }

  start() {
    this.timer ??= setInterval(() => void this.tick(), TICK_MS);
    void this.tick();
  }

  close() {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  current() {
    return this.rule;
  }

  save(rule: NewsAlert | null) {
    if (rule?.active && !this.rule?.active) {
      this.seen = this.fresh();
      void this.seenFile.write(this.seen);
    }
    this.rule = rule;
    void this.file.write(rule);
    void this.tick();
    return rule;
  }

  flush() {
    return Promise.all([this.file.write(this.rule), this.seenFile.write(this.seen)]);
  }

  tick(): Promise<void> {
    this.run ??= this.look().finally(() => (this.run = null));
    return this.run;
  }

  private symbols({ list }: NewsAlert) {
    const lists = this.options.lists();
    const from =
      list === HOLDINGS
        ? this.options.holdings()
        : list === EVERYTHING
          ? [...lists.flatMap((l) => l.symbols), ...this.options.holdings()]
          : (lists.find((l) => l.id === list)?.symbols ?? []);
    return [...new Set(from)];
  }

  private async look() {
    const { rule } = this;
    if (!rule?.active) {
      return;
    }
    const symbols = this.symbols(rule);
    // The first look after a start also covers what was filed while the server was off.
    const looksForFilings = rule.earnings && (!this.hasLooked || isFilingTime(this.now()));
    const done = await Promise.allSettled([
      looksForFilings ? this.lookAtFilings(rule, symbols).then(() => (this.hasLooked = true)) : null,
      rule.news ? this.lookAtNews(rule, symbols) : null,
    ]);
    if (this.rule !== rule) {
      return;
    }
    if (done.every((d) => d.status === 'fulfilled')) {
      this.checked = this.now();
    }
    this.seen.told = this.seen.told.slice(-MAX_TOLD);
    void this.seenFile.write(this.seen);
  }

  private async lookAtFilings(rule: NewsAlert, symbols: string[]) {
    const stocks = symbols.filter((s) => parseSymbol(s).market === 'us');
    if (!stocks.length) {
      return;
    }
    const until = this.seen.filings - FILING_OVERLAP;
    const found: Filing[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const filings = readFilings(await this.options.filings(page * PAGE));
      found.push(...filings);
      if (!filings.length || filings[filings.length - 1].time < until) {
        break;
      }
    }
    const reports = found.filter((f) => f.isEarnings && f.time > this.seen.from);
    const companies = new Map<number, string[]>();
    if (reports.length) {
      for (const symbol of stocks) {
        const company = await this.options.companyOf(symbol);
        if (company !== null) {
          companies.set(company, [...(companies.get(company) ?? []), symbol]);
        }
      }
    }
    for (const f of reports.sort((a, b) => a.time - b.time)) {
      const own = companies.get(f.company);
      if (own && this.isNew(rule, f.id)) {
        const when = this.now() - f.time > LATE ? `, filed ${clock.format(f.time)} in New York` : '';
        await this.tell(own, `${own.map(tickerOf).join(', ')} reported earnings${when}`, `Results filed with the SEC: ${f.url}`);
      }
    }
    this.seen.filings = Math.max(this.seen.filings, ...found.map((f) => f.time));
  }

  private async lookAtNews(rule: NewsAlert, symbols: string[]) {
    const byTicker = new Map<string, string[]>();
    for (const symbol of symbols) {
      const ticker = newsTicker(symbol);
      if (ticker) {
        byTicker.set(ticker, [...(byTicker.get(ticker) ?? []), symbol]);
      }
    }
    if (!byTicker.size) {
      return;
    }
    const now = this.now();
    const since = Math.max(this.seen.from, this.seen.news - NEWS_OVERLAP, now - NEWS_CATCH_UP);
    const stories = await this.options.news([...byTicker.keys()], since);
    const words = wordsIn(rule.words);
    for (const s of stories.sort((a, b) => a.t - b.t)) {
      const own = s.symbols.flatMap((t) => byTicker.get(t) ?? []);
      const isWanted = own.length > 0 && s.t > this.seen.from && s.symbols.length <= MOST_COMPANIES;
      if (isWanted && (!words.length || hasWord(`${s.headline} ${s.summary}`, words)) && this.isNew(rule, `n${s.id}`)) {
        const names = [...new Set(own.map(tickerOf))];
        await this.tell(own, `${names.join(', ')}: ${s.headline}`, [s.source, s.url].filter(Boolean).join(' · '));
      }
    }
    this.seen.news = now;
  }

  private isNew(rule: NewsAlert, id: string) {
    if (this.rule !== rule || this.seen.told.includes(id)) {
      return false;
    }
    this.seen.told.push(id);
    return true;
  }

  private async tell([symbol]: string[], text: string, message: string) {
    const price = await this.options.price(symbol).catch(() => 0);
    this.options.onEvent({ alertId: 'news', symbol, text, price, time: this.now(), message });
  }
}

export function createNewsAlertApi(service: NewsAlertService): Handler {
  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/news-alert') {
      return false;
    }
    try {
      if (req.method === 'GET') {
        return sendJson(res, 200, service.current());
      }
      if (req.method === 'PUT') {
        const rule = parseNewsAlert(await readJson(req, 4096));
        if (!rule) {
          throw new HttpError(400, 'Invalid earnings and news alert');
        }
        return sendJson(res, 200, service.save(rule));
      }
      if (req.method === 'DELETE') {
        return sendJson(res, 200, service.save(null));
      }
      throw new HttpError(405, 'Method not allowed');
    } catch (e) {
      return sendError(res, e);
    }
  };
}
