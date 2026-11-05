import type { Fund } from '../shared/fundamentals.ts';
import { parseSymbol } from '../src/data/symbols.ts';
import { PromiseCache } from './cache.ts';
import { isQuarter, isYear, secAgent, type Fact } from './fundamentals.ts';
import { HttpError, sendError, sendJson, type Handler } from './http.ts';

const DAY = 86_400_000;
const TTL_MS = 12 * 3600_000;
const LIST_TTL_MS = 24 * 3600_000;
const MAX_CACHED = 50;
const TOP = 10;
// Calendar quarters and years of every company's EPS read: enough for each one's last four quarters.
const QUARTERS = 9;
const YEARS = 2;
// A company's last quarter must have ended within this, or its earnings are too old to count.
const RECENT_MS = 200 * DAY;

interface Holding {
  name: string;
  value: number;
  balance: number;
  stock: boolean;
}

export interface Report {
  name: string;
  asOf: string;
  netAssets: number;
  holdings: Holding[];
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) =>
  s.replace(/&(#\d+|[a-z]+);/g, (m, e: string) => (e.startsWith('#') ? String.fromCharCode(Number(e.slice(1))) : Object.hasOwn(ENTITIES, e) ? ENTITIES[e] : m));

const tag = (xml: string, name: string) => {
  const m = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml);
  return m ? decode(m[1].trim()) : '';
};

export function parseReport(xml: string): Report {
  const holdings: Holding[] = [];
  for (const m of xml.matchAll(/<invstOrSec>([\s\S]*?)<\/invstOrSec>/g)) {
    const b = m[1];
    holdings.push({
      name: tag(b, 'name'),
      value: Number(tag(b, 'valUSD')) || 0,
      balance: Number(tag(b, 'balance')) || 0,
      stock: tag(b, 'assetCat') === 'EC' && tag(b, 'units') === 'NS',
    });
  }
  return { name: tag(xml, 'seriesName'), asOf: tag(xml, 'repPdDate'), netAssets: Number(tag(xml, 'netAssets')) || 0, holdings };
}

const SUFFIXES = /\b(INC|INCORPORATED|CORP|CORPORATION|CO|COS|COMPANY|COMPANIES|LTD|LIMITED|PLC|N V|NV|SA|AG|SE|HOLDINGS?|GROUP|THE|LLC|LP|CLASS [A-Z]|CL [A-Z])\b/g;

// Funds name a holding as they like ("Procter & Gamble Co/The") and SEC adds the state ("QUALCOMM INC/DE"), so names
// are compared without punctuation, legal suffixes or anything after a slash.
export const companyKey = (name: string) =>
  name
    .toUpperCase()
    .split('/')[0]
    .replace(/&/g, ' AND ')
    .replace(/[^A-Z0-9 ]/g, ' ')
    .replace(SUFFIXES, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');

const time = (date: string) => Date.parse(date);

// The sum of the last four quarters, a fourth quarter filed only inside its year worked out as the year less the
// other three; null when they don't run back to back to a recent end.
export function lastFourQuarters(facts: Fact[], now: number): number | null {
  const quarters = facts.filter(isQuarter);
  for (const year of facts.filter(isYear)) {
    const inside = quarters.filter((q) => time(q.start!) >= time(year.start!) - 8 * DAY && time(q.end) <= time(year.end) + 8 * DAY);
    if (inside.length === 3 && !inside.some((q) => Math.abs(time(q.end) - time(year.end)) < 8 * DAY)) {
      const last = inside.reduce((a, q) => (q.end > a.end ? q : a));
      quarters.push({ start: last.end, end: year.end, val: year.val - inside.reduce((a, q) => a + q.val, 0) });
    }
  }
  quarters.sort((a, b) => a.end.localeCompare(b.end));
  const four = quarters.slice(-4);
  if (four.length < 4 || now - time(four[3].end) > RECENT_MS) {
    return null;
  }
  for (let i = 1; i < 4; i++) {
    const gap = (time(four[i].end) - time(four[i - 1].end)) / DAY;
    if (gap < 80 || gap > 100) {
      return null;
    }
  }
  return Number(four.reduce((a, q) => a + q.val, 0).toPrecision(12));
}

// The fund's P/E counts each stock's earnings as the shares held times its EPS, against what those shares were worth.
export function summarize(symbol: string, url: string, report: Report, eps: Map<string, number>): Fund {
  let value = 0;
  let earnings = 0;
  const weights = new Map<string, number>();
  for (const h of report.holdings) {
    weights.set(h.name, (weights.get(h.name) ?? 0) + h.value / report.netAssets);
    const e = h.stock && h.balance > 0 ? eps.get(companyKey(h.name)) : undefined;
    // An EPS above the price is another share class's, such as Berkshire's class A against the class B a fund holds.
    if (e === undefined || Math.abs(e) * h.balance >= h.value) {
      continue;
    }
    value += h.value;
    earnings += e * h.balance;
  }
  return {
    symbol,
    name: report.name,
    asOf: report.asOf,
    url,
    count: weights.size,
    top: [...weights]
      .sort((a, b) => b[1] - a[1])
      .slice(0, TOP)
      .map(([name, weight]) => ({ name, weight })),
    pe: earnings > 0 ? value / earnings : null,
    covered: report.netAssets > 0 ? value / report.netAssets : 0,
  };
}

interface Frame {
  cik: number;
  entityName: string;
  start?: string;
  end: string;
  val: number;
}

function periods(now: number) {
  const d = new Date(now);
  const out: string[] = [];
  let year = d.getUTCFullYear();
  let quarter = Math.floor(d.getUTCMonth() / 3) + 1;
  for (let i = 0; i < QUARTERS; i++) {
    out.push(`CY${year}Q${quarter}`);
    quarter--;
    if (quarter === 0) {
      quarter = 4;
      year--;
    }
  }
  for (let i = 0; i < YEARS; i++) {
    out.push(`CY${d.getUTCFullYear() - i}`);
  }
  return out;
}

export class FundService {
  private readonly agent: string;
  private readonly send: typeof fetch;
  private readonly now: () => number;
  private readonly series = new PromiseCache<Map<string, string>>(1);
  private readonly eps = new PromiseCache<Map<string, number>>(1);
  private readonly cache = new PromiseCache<Fund | null>(MAX_CACHED);

  constructor(contact: string | undefined, send: typeof fetch = fetch, now = () => Date.now()) {
    this.agent = secAgent(contact);
    this.send = send;
    this.now = now;
  }

  get(symbol: string): Promise<Fund | null> {
    return this.cache.get(symbol, TTL_MS, () => this.load(symbol));
  }

  private async fetch(url: string): Promise<Response | null> {
    const res = await this.send(url, { headers: { 'User-Agent': this.agent }, signal: AbortSignal.timeout(20_000) });
    if (res.status === 404) {
      return null;
    }
    if (!res.ok) {
      throw new HttpError(502, `SEC EDGAR answered ${res.status}.`);
    }
    return res;
  }

  private async seriesOf(ticker: string) {
    const all = await this.series.get('', LIST_TTL_MS, async () => {
      const list = (await (await this.fetch('https://www.sec.gov/files/company_tickers_mf.json'))?.json()) as { data?: unknown[][] } | undefined;
      if (!list?.data) {
        throw new HttpError(502, 'SEC EDGAR has no fund list right now.');
      }
      return new Map(list.data.map((row) => [String(row[3]).toUpperCase(), String(row[1])]));
    });
    return all.get(ticker.toUpperCase()) ?? null;
  }

  // Every company's EPS over its last four quarters, by name; a name two companies share is left out.
  private earnings() {
    return this.eps.get('', TTL_MS, async () => {
      const frames = await Promise.all(
        periods(this.now()).map(async (p) => {
          const res = await this.fetch(`https://data.sec.gov/api/xbrl/frames/us-gaap/EarningsPerShareDiluted/USD-per-shares/${p}.json`);
          return ((await res?.json()) as { data?: Frame[] } | undefined)?.data ?? [];
        }),
      );
      const companies = new Map<number, { name: string; facts: Fact[] }>();
      for (const f of frames.flat()) {
        const c = companies.get(f.cik) ?? { name: f.entityName, facts: [] };
        c.facts.push({ start: f.start, end: f.end, val: f.val });
        companies.set(f.cik, c);
      }
      const out = new Map<string, number>();
      const shared = new Set<string>();
      for (const c of companies.values()) {
        const key = companyKey(c.name);
        const value = lastFourQuarters(c.facts, this.now());
        if (out.has(key) || shared.has(key)) {
          out.delete(key);
          shared.add(key);
        } else if (value !== null) {
          out.set(key, value);
        }
      }
      return out;
    });
  }

  private async load(symbol: string): Promise<Fund | null> {
    const series = await this.seriesOf(parseSymbol(symbol).ticker);
    if (!series) {
      return null;
    }
    const atom = await (await this.fetch(`https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${series}&type=NPORT-P&owner=include&count=1&output=atom`))?.text();
    const url = atom ? /<filing-href>([^<]+)<\/filing-href>/.exec(atom)?.[1] : undefined;
    if (!url) {
      return null;
    }
    const [xml, eps] = await Promise.all([this.fetch(url.replace(/[^/]+-index\.htm$/, 'primary_doc.xml')).then((r) => r?.text()), this.earnings()]);
    return xml ? summarize(symbol, url, parseReport(xml), eps) : null;
  }
}

export function createFundsApi(service: FundService): Handler {
  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/funds') {
      return false;
    }
    try {
      if (req.method !== 'GET') {
        throw new HttpError(405, 'Method not allowed');
      }
      const symbol = url.searchParams.get('symbol') ?? '';
      if (parseSymbol(symbol).market !== 'us') {
        throw new HttpError(400, 'Fund holdings are for US funds.');
      }
      const fund = await service.get(symbol);
      if (!fund) {
        res.writeHead(204).end();
        return true;
      }
      return sendJson(res, 200, fund);
    } catch (e) {
      return sendError(res, e);
    }
  };
}
