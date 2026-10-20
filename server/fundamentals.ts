import type { EarningsRelease, Filing, Fundamentals, Period } from '../shared/fundamentals.ts';
import { parseSymbol } from '../src/data/symbols.ts';
import { HttpError, sendError, sendJson, type Handler } from './http.ts';

// One reported value of an XBRL concept: a duration (start to end) or an instant (end only).
export interface Fact {
  start?: string;
  end: string;
  val: number;
  form?: string;
  filed?: string;
  fp?: string;
  accn?: string;
}

type Facts = Record<string, { units?: Record<string, Fact[]> } | undefined>;

const DAY = 86_400_000;
const days = (f: Fact) => (f.start ? (Date.parse(f.end) - Date.parse(f.start)) / DAY : 0);
const isYear = (f: Fact) => days(f) >= 350 && days(f) <= 380;
const isQuarter = (f: Fact) => days(f) >= 80 && days(f) <= 100;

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

// The first of `names` the company reports in `unit`, preferring whichever has the most recent figure: companies
// switch concepts over the years (Revenues to RevenueFromContractWithCustomer…).
export function series(facts: Facts, names: string[], unit = 'USD'): Fact[] {
  let best: Fact[] = [];
  for (const name of names) {
    const list = facts[name]?.units?.[unit];
    if (!list?.length) {
      continue;
    }
    const clean = latestByPeriod(list.filter((f) => Number.isFinite(f.val)));
    if (!best.length || (clean.at(-1)?.end ?? '') > (best.at(-1)?.end ?? '')) {
      best = clean;
    }
  }
  return best;
}

// Trailing twelve months: the last annual figure, plus the year-to-date filed since, less the same stretch a year
// before. With nothing filed since the annual report, the annual figure itself.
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

// Quarters as filed, with fourth quarters (rarely filed alone) worked out as the year less its first nine months.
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

// The figures tickr shows, from a company's SEC facts and submissions.
export function extract(symbol: string, facts: { facts?: { 'us-gaap'?: Facts; dei?: Facts } }, sub: Submissions): Fundamentals {
  const gaap = facts.facts?.['us-gaap'] ?? {};
  const dei = facts.facts?.dei ?? {};
  const revenue = series(gaap, [
    'RevenueFromContractWithCustomerExcludingAssessedTax',
    'Revenues',
    'SalesRevenueNet',
    'RevenueFromContractWithCustomerIncludingAssessedTax',
  ]);
  const netIncome = series(gaap, ['NetIncomeLoss', 'ProfitLoss', 'NetIncomeLossAvailableToCommonStockholdersBasic']);
  const eps = series(gaap, ['EarningsPerShareDiluted', 'EarningsPerShareBasic'], 'USD/shares');
  const instant = (names: string[]) => latest(series(gaap, names).filter((f) => !f.start));
  const assets = instant(['Assets']);
  // Several share classes are each reported on the same date; together they are the company's shares.
  const shareFacts = (dei.EntityCommonStockSharesOutstanding?.units?.shares ?? []).filter((f) => Number.isFinite(f.val));
  const lastShares = shareFacts.reduce<Fact | null>((a, f) => (!a || f.end > a.end || (f.end === a.end && (f.filed ?? '') > (a.filed ?? '')) ? f : a), null);
  const shares = lastShares
    ? shareFacts.filter((f) => f.end === lastShares.end && f.accn === lastShares.accn).reduce((a, f) => a + f.val, 0)
    : null;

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
  const yearEnds = [...new Set([...yRevenue.keys(), ...yIncome.keys()])].sort().slice(-5);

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
    },
    shares,
    balance: {
      asOf: assets?.end ?? null,
      assets: assets?.val ?? null,
      liabilities: instant(['Liabilities'])?.val ?? null,
      equity: instant(['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest'])?.val ?? null,
      cash: instant(['CashAndCashEquivalentsAtCarryingValue', 'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents'])?.val ?? null,
      debt: instant(['LongTermDebt', 'LongTermDebtNoncurrent'])?.val ?? null,
    },
    quarters: quarterEnds.map((end) => period(end, qRevenue, qIncome, qEps)),
    years: yearEnds.map((end) => period(end, yRevenue, yIncome, yEps)),
    filings: filingsOf(sub),
    earnings: earningsOf(sub, (end) => period(end, qRevenue, qIncome, qEps), [...new Set([...qRevenue.keys(), ...qEps.keys()])]),
  };
}

// Releases are filed a few weeks after the quarter they report; the latest quarter ended 2 to 100 days before counts.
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
      return gap >= 2 && gap <= 100;
    });
    out.push({ t, quarter: end ? period(end) : null });
  }
  return out.sort((a, b) => a.t - b.t);
}

export interface Submissions {
  cik: string;
  name?: string;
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
const TICKERS_TTL_MS = 24 * 3600_000;
const MAX_CACHED = 200;

// Fetches from SEC EDGAR, which asks every client to name itself and give a contact in the User-Agent and allows ten
// requests a second, and caches what it extracts.
export class FundamentalsService {
  private tickers: { at: number; map: Map<string, number> } | null = null;
  private readonly cache = new Map<string, { at: number; value: Fundamentals | null }>();
  private readonly inflight = new Map<string, Promise<Fundamentals | null>>();
  private readonly agent: string;
  private readonly send: typeof fetch;

  constructor(contact: string | undefined, send: typeof fetch = fetch) {
    const email = contact?.replace(/^mailto:/, '');
    this.agent = `tickr/1.0 (self-hosted charting app; ${email || 'contact not set'})`;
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

  private async cikOf(ticker: string) {
    if (!this.tickers || Date.now() - this.tickers.at > TICKERS_TTL_MS) {
      const rows = await this.json<Record<string, { cik_str: number; ticker: string }>>('https://www.sec.gov/files/company_tickers.json');
      if (!rows) {
        throw new HttpError(502, 'SEC EDGAR has no ticker list right now.');
      }
      this.tickers = { at: Date.now(), map: new Map(Object.values(rows).map((r) => [r.ticker.toUpperCase(), r.cik_str])) };
    }
    return this.tickers.map.get(ticker.toUpperCase().replace(/\./g, '-')) ?? null;
  }

  get(symbol: string): Promise<Fundamentals | null> {
    const cached = this.cache.get(symbol);
    if (cached && Date.now() - cached.at < TTL_MS) {
      return Promise.resolve(cached.value);
    }
    let pending = this.inflight.get(symbol);
    if (!pending) {
      pending = this.load(symbol).finally(() => this.inflight.delete(symbol));
      this.inflight.set(symbol, pending);
    }
    return pending;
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
    if (this.cache.size >= MAX_CACHED) {
      this.cache.delete(this.cache.keys().next().value!);
    }
    this.cache.set(symbol, { at: Date.now(), value });
    return value;
  }
}

export function createFundamentalsApi(service: FundamentalsService): Handler {
  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/fundamentals') {
      return false;
    }
    try {
      if (req.method !== 'GET') {
        throw new HttpError(405, 'Method not allowed');
      }
      const symbol = url.searchParams.get('symbol') ?? '';
      if (parseSymbol(symbol).market !== 'us') {
        throw new HttpError(400, 'Fundamentals are for US stocks.');
      }
      const value = await service.get(symbol);
      if (!value) {
        throw new HttpError(404, 'SEC EDGAR has no filings for this symbol.');
      }
      return sendJson(res, 200, value);
    } catch (e) {
      return sendError(res, e);
    }
  };
}
