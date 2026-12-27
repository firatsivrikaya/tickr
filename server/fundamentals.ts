import type { EarningsRelease, Filing, FundamentalSummary, Fundamentals, Known, Period } from '../shared/fundamentals.ts';
import { parseSymbol } from '../src/data/symbols.ts';
import { HttpError, sendError, sendJson, type Handler } from './http.ts';
import { PromiseCache } from './cache.ts';
import { scoresOf } from './scores.ts';

export interface Fact {
  start?: string;
  end: string;
  val: number;
  form?: string;
  filed?: string;
  fp?: string;
  accn?: string;
}

export type Facts = Record<string, { units?: Record<string, Fact[]> } | undefined>;

const DAY = 86_400_000;
const days = (f: Fact) => (f.start ? (Date.parse(f.end) - Date.parse(f.start)) / DAY : 0);
export const isYear = (f: Fact) => days(f) >= 350 && days(f) <= 380;
export const isQuarter = (f: Fact) => days(f) >= 80 && days(f) <= 100;

// Each period once, as last filed: later filings restate earlier ones.
function latestByPeriod(facts: Fact[]) {
  const map = new Map<string, Fact>();
  for (const f of facts) {
    const key = `${f.start ?? ''}|${f.end}`;
    const had = map.get(key);
    if (!had || (f.filed ?? '') >= (had.filed ?? '')) {
      map.set(key, f);
    }
  }
  return [...map.values()].sort((a, b) => a.end.localeCompare(b.end));
}

// Whichever of `names` has the most recent figure (the earlier name on a tie): companies switch concepts over the
// years (Revenues to RevenueFromContractWithCustomer…). With `filedBy`, only what had been filed by that day.
export function series(facts: Facts, names: string[], unit = 'USD', filedBy?: string): Fact[] {
  let best: Fact[] = [];
  for (const name of names) {
    const list = facts[name]?.units?.[unit];
    if (!list?.length) {
      continue;
    }
    const clean = latestByPeriod(list.filter((f) => Number.isFinite(f.val) && (filedBy === undefined || (f.filed ?? '') <= filedBy)));
    if (!best.length || (clean.at(-1)?.end ?? '') > (best.at(-1)?.end ?? '')) {
      best = clean;
    }
  }
  return best;
}

// The days fiscal years ended on. Some companies (Amazon) also give the twelve months to each quarter's end in their
// quarterly reports, which are as long as a year and aren't one.
export function yearEnds(facts: Facts, names: string[]): string[] {
  const years = names.flatMap((name) => Object.values(facts[name]?.units ?? {}).flat()).filter((f) => isYear(f) && !f.form?.startsWith('10-Q'));
  return [...new Set(years.map((f) => f.end))].sort();
}

export function trailing(list: Fact[]): number | null {
  const years = list.filter(isYear);
  const year = years.at(-1);
  if (!year) {
    return null;
  }
  // Year-to-date figures start the day after the fiscal year ends; a lone quarter ending the same day doesn't.
  const startsAfter = (f: Fact) => {
    const gap = (Date.parse(f.start!) - Date.parse(year.end)) / DAY;
    return gap > 0 && gap < 8;
  };
  const ytd = list.filter((f) => f.start && !isYear(f) && f.end > year.end && startsAfter(f)).at(-1);
  if (!ytd) {
    return year.val;
  }
  const length = days(ytd);
  const before = list.find(
    (f) => Math.abs(days(f) - length) < 8 && Math.abs(Date.parse(f.end) - (Date.parse(ytd.end) - 365 * DAY)) < 8 * DAY,
  );
  return before ? Number((year.val + ytd.val - before.val).toPrecision(12)) : year.val;
}

export function quarters(list: Fact[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const f of list) {
    if (isQuarter(f)) {
      out.set(f.end, f.val);
    }
  }
  for (const year of list.filter(isYear)) {
    if (out.has(year.end)) {
      continue;
    }
    const nine = list.find((f) => f.start === year.start && days(f) >= 255 && days(f) <= 285);
    if (nine) {
      out.set(year.end, Number((year.val - nine.val).toPrecision(12)));
    }
  }
  return out;
}

const latest = (list: Fact[]) => list.at(-1) ?? null;

export const REVENUE = [
  'RevenueFromContractWithCustomerExcludingAssessedTax',
  'Revenues',
  'SalesRevenueNet',
  'RevenueFromContractWithCustomerIncludingAssessedTax',
];
export const NET_INCOME = ['NetIncomeLoss', 'ProfitLoss', 'NetIncomeLossAvailableToCommonStockholdersBasic'];
const EPS = ['EarningsPerShareDiluted', 'EarningsPerShareBasic'];
const EQUITY = ['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'];

// The cover page's count, its share classes summed when each is reported on the same date. A company reporting them
// only by class (Alphabet, Meta) is left out of SEC's facts there, so the balance sheet's count stands in, or else
// the latest quarter's diluted average.
function sharesOf(gaap: Facts, dei: Facts, filedBy?: string) {
  const facts = (dei.EntityCommonStockSharesOutstanding?.units?.shares ?? []).filter(
    (f) => Number.isFinite(f.val) && (filedBy === undefined || (f.filed ?? '') <= filedBy),
  );
  const last = facts.reduce<Fact | null>((a, f) => (!a || f.end > a.end || (f.end === a.end && (f.filed ?? '') > (a.filed ?? '')) ? f : a), null);
  if (last) {
    return facts.filter((f) => f.end === last.end && f.accn === last.accn).reduce((a, f) => a + f.val, 0);
  }
  const outstanding = latest(series(gaap, ['CommonStockSharesOutstanding'], 'shares', filedBy).filter((f) => !f.start));
  const diluted = latest(series(gaap, ['WeightedAverageNumberOfDilutedSharesOutstanding'], 'shares', filedBy).filter(isQuarter));
  return outstanding?.val ?? diluted?.val ?? null;
}

function knownByFiling(gaap: Facts, dei: Facts, filed: string[]): Known[] {
  const out: Known[] = [];
  let before = '';
  for (const day of filed) {
    const figures = {
      revenue: trailing(series(gaap, REVENUE, 'USD', day)),
      netIncome: trailing(series(gaap, NET_INCOME, 'USD', day)),
      eps: trailing(series(gaap, EPS, 'USD/shares', day)),
      shares: sharesOf(gaap, dei, day),
      equity: latest(series(gaap, EQUITY, 'USD', day).filter((f) => !f.start))?.val ?? null,
    };
    const key = JSON.stringify(figures);
    if (key !== before) {
      out.push({ filed: day, ...figures });
      before = key;
    }
  }
  return out;
}

export function extract(symbol: string, facts: { facts?: { 'us-gaap'?: Facts; dei?: Facts } }, sub: Submissions): Fundamentals {
  const gaap = facts.facts?.['us-gaap'] ?? {};
  const dei = facts.facts?.dei ?? {};
  const revenue = series(gaap, REVENUE);
  const netIncome = series(gaap, NET_INCOME);
  const eps = series(gaap, EPS, 'USD/shares');
  const instant = (names: string[]) => latest(series(gaap, names).filter((f) => !f.start));
  const assets = instant(['Assets']);
  const filed = [
    ...new Set(
      [...REVENUE, ...NET_INCOME, ...EPS].flatMap((name) => Object.values(gaap[name]?.units ?? {}).flatMap((list) => list.flatMap((f) => (f.filed ? [f.filed] : [])))),
    ),
  ].sort();

  const qRevenue = quarters(revenue);
  const qIncome = quarters(netIncome);
  const qEps = quarters(eps);
  const quarterEnds = [...new Set([...qRevenue.keys(), ...qIncome.keys()])].sort().slice(-8);
  const period = (end: string, r: Map<string, number>, n: Map<string, number>, e: Map<string, number>): Period => ({
    end,
    revenue: r.get(end) ?? null,
    netIncome: n.get(end) ?? null,
    eps: e.get(end) ?? null,
  });
  const annual = (list: Fact[]) => new Map(list.filter(isYear).map((f) => [f.end, f.val]));
  const [yRevenue, yIncome, yEps] = [annual(revenue), annual(netIncome), annual(eps)];
  const fiscalYears = yearEnds(gaap, [...REVENUE, ...NET_INCOME]).filter((end) => yRevenue.has(end) || yIncome.has(end)).slice(-5);

  return {
    symbol,
    cik: Number(sub.cik),
    name: sub.name ?? symbol,
    industry: sub.sicDescription ?? '',
    category: sub.category ?? '',
    fiscalYearEnd: sub.fiscalYearEnd ?? '',
    ttm: {
      revenue: trailing(revenue),
      grossProfit: trailing(series(gaap, ['GrossProfit'])),
      operatingIncome: trailing(series(gaap, ['OperatingIncomeLoss'])),
      netIncome: trailing(netIncome),
      eps: trailing(eps),
      dividendPerShare: trailing(series(gaap, ['CommonStockDividendsPerShareDeclared', 'CommonStockDividendsPerShareCashPaid'], 'USD/shares')),
      operatingCashFlow: trailing(series(gaap, ['NetCashProvidedByUsedInOperatingActivities'])),
      capex: trailing(series(gaap, ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets'])),
    },
    shares: sharesOf(gaap, dei),
    balance: {
      asOf: assets?.end ?? null,
      assets: assets?.val ?? null,
      liabilities: instant(['Liabilities'])?.val ?? null,
      equity: instant(EQUITY)?.val ?? null,
      cash: instant(['CashAndCashEquivalentsAtCarryingValue', 'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents'])?.val ?? null,
      debt: instant(['LongTermDebt', 'LongTermDebtNoncurrent'])?.val ?? null,
    },
    quarters: quarterEnds.map((end) => period(end, qRevenue, qIncome, qEps)),
    years: fiscalYears.map((end) => period(end, yRevenue, yIncome, yEps)),
    filings: filingsOf(sub),
    scores: scoresOf(gaap, Number(sub.sic)),
    known: knownByFiling(gaap, dei, filed),
    earnings: earningsOf(sub, (end) => period(end, qRevenue, qIncome, qEps), [...new Set([...qRevenue.keys(), ...qEps.keys()])]),
  };
}

function earningsOf(sub: Submissions, period: (end: string) => Period, ends: string[]): EarningsRelease[] {
  const r = sub.filings?.recent;
  if (!r?.items || !r.acceptanceDateTime) {
    return [];
  }
  const sorted = [...ends].sort();
  const out: EarningsRelease[] = [];
  for (let i = 0; i < r.form.length; i++) {
    if (r.form[i] !== '8-K' || !r.items[i]?.split(',').includes('2.02')) {
      continue;
    }
    const t = Date.parse(r.acceptanceDateTime[i]);
    if (!Number.isFinite(t)) {
      continue;
    }
    const end = sorted.findLast((e) => {
      const gap = (t - Date.parse(`${e}T00:00:00Z`)) / DAY;
      return gap >= 2 && gap <= RESULTS_WITHIN_DAYS;
    });
    out.push({ t, quarter: end ? period(end) : null });
  }
  out.sort((a, b) => a.t - b.t);
  return out.map((e, i) => (e.quarter && out[i + 1]?.quarter?.end === e.quarter.end ? { t: e.t, quarter: null, early: true } : e));
}

export interface Submissions {
  cik: string;
  name?: string;
  sic?: string;
  sicDescription?: string;
  category?: string;
  fiscalYearEnd?: string;
  filings?: {
    recent?: {
      form: string[];
      filingDate: string[];
      accessionNumber: string[];
      primaryDocument: string[];
      items?: string[];
      acceptanceDateTime?: string[];
    };
  };
}

const FORMS = new Set(['10-K', '10-Q', '8-K', '20-F', '6-K', '40-F', 'DEF 14A', 'S-1', '10-K/A', '10-Q/A']);

function filingsOf(sub: Submissions): Filing[] {
  const r = sub.filings?.recent;
  if (!r) {
    return [];
  }
  const out: Filing[] = [];
  for (let i = 0; i < r.form.length && out.length < 12; i++) {
    if (!FORMS.has(r.form[i])) {
      continue;
    }
    const accession = r.accessionNumber[i].replace(/-/g, '');
    out.push({
      form: r.form[i],
      date: r.filingDate[i],
      url: `https://www.sec.gov/Archives/edgar/data/${Number(sub.cik)}/${accession}/${r.primaryDocument[i]}`,
    });
  }
  return out;
}

const TTL_MS = 12 * 3600_000;
const MAX_SUMMARY = 100;
const EARNINGS_DAYS = 100;
const RESULTS_WITHIN_DAYS = 75;
// SEC allows 10 requests a second, and each company takes two.
const SUMMARY_PARALLEL = 4;
const TICKERS_TTL_MS = 24 * 3600_000;
const MAX_CACHED = 200;

// SEC EDGAR asks every client to name itself and give a contact in the User-Agent.
export const secAgent = (contact: string | undefined) =>
  `tickr/1.0 (self-hosted charting app; ${contact?.replace(/^mailto:/, '') || 'contact not set'})`;

export class FundamentalsService {
  private readonly tickers = new PromiseCache<Map<string, number>>(1);
  private readonly cache = new PromiseCache<Fundamentals | null>(MAX_CACHED);
  private readonly agent: string;
  private readonly send: typeof fetch;

  constructor(contact: string | undefined, send: typeof fetch = fetch) {
    this.agent = secAgent(contact);
    this.send = send;
  }

  private async json<T>(url: string): Promise<T | null> {
    const res = await this.send(url, { headers: { 'User-Agent': this.agent, Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
    if (res.status === 404) {
      return null;
    }
    if (!res.ok) {
      throw new HttpError(502, `SEC EDGAR answered ${res.status}.`);
    }
    return (await res.json()) as T;
  }

  company(symbol: string) {
    return this.cikOf(parseSymbol(symbol).ticker);
  }

  // Every company's newest 8-K reports, newest first. The search for companies has no JSON.
  async newestReports(start: number) {
    const url = `https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent&type=8-K&owner=include&start=${start}&count=100&output=atom`;
    const res = await this.send(url, { headers: { 'User-Agent': this.agent }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) {
      throw new HttpError(502, `SEC EDGAR answered ${res.status}.`);
    }
    return res.text();
  }

  private async cikOf(ticker: string) {
    const ciks = await this.tickers.get('', TICKERS_TTL_MS, async () => {
      const rows = await this.json<Record<string, { cik_str: number; ticker: string }>>('https://www.sec.gov/files/company_tickers.json');
      if (!rows) {
        throw new HttpError(502, 'SEC EDGAR has no ticker list right now.');
      }
      return new Map(Object.values(rows).map((r) => [r.ticker.toUpperCase(), r.cik_str]));
    });
    return ciks.get(ticker.toUpperCase().replace(/\./g, '-')) ?? null;
  }

  get(symbol: string): Promise<Fundamentals | null> {
    return this.cache.get(symbol, TTL_MS, () => this.load(symbol));
  }

  summaries(symbols: string[]): Promise<Record<string, FundamentalSummary>> {
    return this.each(symbols, (f) =>
      f.known.length > 0 ? { shares: f.shares, eps: f.ttm.eps, dividendPerShare: f.ttm.dividendPerShare } : undefined,
    );
  }

  earnings(symbols: string[]): Promise<Record<string, EarningsRelease[]>> {
    const since = Date.now() - EARNINGS_DAYS * DAY;
    return this.each(symbols, (f) => f.earnings.filter((e) => e.t >= since));
  }

  private async each<T>(symbols: string[], read: (f: Fundamentals) => T | undefined): Promise<Record<string, T>> {
    const out: Record<string, T> = {};
    let next = 0;
    const work = async () => {
      while (next < symbols.length) {
        const symbol = symbols[next++];
        const f = await this.get(symbol).catch(() => null);
        const found = f ? read(f) : undefined;
        if (found !== undefined) {
          out[symbol] = found;
        }
      }
    };
    await Promise.all(Array.from({ length: SUMMARY_PARALLEL }, work));
    return out;
  }

  private async load(symbol: string) {
    const cik = await this.cikOf(parseSymbol(symbol).ticker);
    let value: Fundamentals | null = null;
    if (cik !== null) {
      const id = String(cik).padStart(10, '0');
      const [sub, facts] = await Promise.all([
        this.json<Submissions>(`https://data.sec.gov/submissions/CIK${id}.json`),
        this.json<{ facts?: { 'us-gaap'?: Facts; dei?: Facts } }>(`https://data.sec.gov/api/xbrl/companyfacts/CIK${id}.json`),
      ]);
      if (sub) {
        value = extract(symbol, facts ?? {}, sub);
      }
    }
    return value;
  }
}

export function createFundamentalsApi(service: FundamentalsService): Handler {
  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const many = url.pathname === '/api/fundamentals/summary' || url.pathname === '/api/fundamentals/earnings';
    if (url.pathname !== '/api/fundamentals' && !many) {
      return false;
    }
    try {
      if (req.method !== 'GET') {
        throw new HttpError(405, 'Method not allowed');
      }
      if (many) {
        const symbols = [...new Set((url.searchParams.get('symbols') ?? '').split(',').filter((s) => parseSymbol(s).market === 'us'))];
        if (symbols.length > MAX_SUMMARY) {
          throw new HttpError(400, `At most ${MAX_SUMMARY} symbols.`);
        }
        return sendJson(res, 200, await (url.pathname.endsWith('/earnings') ? service.earnings(symbols) : service.summaries(symbols)));
      }
      const symbol = url.searchParams.get('symbol') ?? '';
      if (parseSymbol(symbol).market !== 'us') {
        throw new HttpError(400, 'Fundamentals are for US stocks.');
      }
      const value = await service.get(symbol);
      if (!value || value.known.length === 0) {
        res.writeHead(204).end();
        return true;
      }
      return sendJson(res, 200, value);
    } catch (e) {
      return sendError(res, e);
    }
  };
}
