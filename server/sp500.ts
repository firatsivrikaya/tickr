import { join } from 'node:path';
import type { WireAsset, WireSector, WireSectorRow } from '../shared/stocks.ts';
import { SPANS } from '../src/performance.ts';
import { previousClose, type AlpacaClient } from './alpaca.ts';
import { PromiseCache } from './cache.ts';
import type { FundamentalsService } from './fundamentals.ts';
import { companyKey, type FundService, type Holding } from './funds.ts';
import { HttpError, sendError, sendJson, type Handler } from './http.ts';
import { JsonFile } from './jsonFile.ts';
import { isShare } from './market.ts';

const DAY = 86_400_000;
const TTL_MS = 30_000;
// The funds report each quarter, two months after it.
const MEMBERS_KEPT = 7 * DAY;
const REPORTS_AT_ONCE = 3;

// Eleven funds hold the S&P 500 between them, one for each of its sectors, and another holds all of it by weight.
const SECTORS: Record<string, string> = {
  XLK: 'Technology',
  XLF: 'Financials',
  XLV: 'Health care',
  XLY: 'Consumer discretionary',
  XLC: 'Communication services',
  XLI: 'Industrials',
  XLP: 'Consumer staples',
  XLE: 'Energy',
  XLU: 'Utilities',
  XLB: 'Materials',
  XLRE: 'Real estate',
};
const WHOLE = 'VOO';

export interface Member {
  s: string;
  x: string;
  n: string;
  sector: string;
  // What the fund held of it on the day of its report.
  value: number;
}

interface Members {
  at: number;
  asOf: string;
  all: Member[];
}

// "D.R. Horton Inc." and "DR Horton Inc" are one company.
const nameKey = (name: string) => companyKey(name.replace(/\./g, '').replace(/\bPublic Limited Company\b/i, '')).replace(/ /g, '');
const stockName = (name: string) => name.replace(/\s*\b(Class [A-Z]|Common Stock|Common Shares?|Ordinary Shares?|Capital Stock)\b.*$/i, '');
const classOf = (name: string) => /\bClass ([A-Z])\b/i.exec(name)?.[1].toUpperCase() ?? /[- ](?:CL )?([A-Z])$/.exec(name)?.[1] ?? null;

// The reports name companies, not tickers. The SEC knows them by their legal names and Alpaca some by newer ones.
export function matchMembers(sectors: Map<string, Holding[]>, whole: Holding[], assets: WireAsset[], legal: Map<string, string>): Member[] {
  const shares = new Map(assets.filter((a) => isShare(a.s)).map((a) => [a.s, a]));
  const byName = new Map<string, WireAsset[]>();
  const know = (name: string, a: WireAsset | undefined) => {
    const known = byName.get(nameKey(name)) ?? [];
    if (a && !known.includes(a)) {
      byName.set(nameKey(name), [...known, a]);
    }
  };
  legal.forEach((name, ticker) => know(name, shares.get(ticker)));
  shares.forEach((a) => know(stockName(a.n), a));
  const held = new Map(whole.filter((h) => h.stock && h.isin).map((h) => [h.isin, h]));
  const out = new Map<string, Member>();
  for (const [sector, holdings] of sectors) {
    for (const h of holdings.filter((h) => h.stock)) {
      const own = held.get(h.isin);
      const found = byName.get(nameKey(h.name)) ?? [];
      const letter = own && classOf(own.title);
      const asset = (found.length > 1 && letter && found.find((a) => classOf(a.n) === letter)) || found[0];
      if (own && asset && !out.has(asset.s)) {
        out.set(asset.s, { s: asset.s, x: asset.x, n: stockName(asset.n), sector, value: own.value });
      }
    }
  }
  return [...out.values()];
}

type Funds = Pick<FundService, 'report'>;
type Companies = Pick<FundamentalsService, 'companies'>;
type Stocks = Pick<AlpacaClient, 'assetList' | 'marketSnapshots' | 'closesOn' | 'delayedMinutes'>;

export class Sp500 {
  private readonly file: JsonFile<Members | null>;
  private members: Members | null;
  private loading: Promise<Members> | null = null;
  private readonly answers = new PromiseCache<WireSector>(10);
  private readonly funds: Funds;
  private readonly companies: Companies;
  private readonly stocks: () => Stocks | null;
  private readonly now: () => number;

  constructor(dataDir: string, funds: Funds, companies: Companies, stocks: () => Stocks | null, now = () => Date.now()) {
    this.file = new JsonFile(join(dataDir, 'sp500.json'));
    const saved = this.file.read(null);
    this.members = saved && Array.isArray(saved.all) && saved.all.length ? saved : null;
    this.funds = funds;
    this.companies = companies;
    this.stocks = stocks;
    this.now = now;
  }

  get(span: string): Promise<WireSector> {
    const stocks = this.stocks();
    if (!stocks) {
      throw new HttpError(503, 'US stocks are not connected. Add your Alpaca keys in tickr.');
    }
    return this.answers.get(span, TTL_MS, () => this.answer(stocks, span));
  }

  private async list(stocks: Stocks) {
    if (this.members && this.now() - this.members.at < MEMBERS_KEPT) {
      return this.members;
    }
    this.loading ??= this.load(stocks).finally(() => (this.loading = null));
    if (this.members) {
      this.loading.catch(() => {});
      return this.members;
    }
    return this.loading;
  }

  private async load(stocks: Stocks): Promise<Members> {
    const [assets, companies] = await Promise.all([stocks.assetList(), this.companies.companies()]);
    const legal = new Map([...companies].map(([ticker, c]) => [ticker, c.name]));
    const waiting = [WHOLE, ...Object.keys(SECTORS)];
    const reports = new Map<string, { asOf: string; holdings: Holding[] }>();
    const lane = async () => {
      for (let ticker = waiting.shift(); ticker; ticker = waiting.shift()) {
        const found = await this.funds.report(ticker);
        if (!found) {
          throw new HttpError(502, `The SEC has no report of ${ticker} right now.`);
        }
        reports.set(ticker, found.report);
      }
    };
    await Promise.all(Array.from({ length: REPORTS_AT_ONCE }, lane));
    const whole = reports.get(WHOLE)!;
    const sectors = new Map(Object.entries(SECTORS).map(([ticker, name]) => [name, reports.get(ticker)!.holdings]));
    this.members = { at: this.now(), asOf: whole.asOf, all: matchMembers(sectors, whole.holdings, assets, legal) };
    void this.file.write(this.members);
    return this.members;
  }

  private async answer(stocks: Stocks, span: string): Promise<WireSector> {
    const { all, asOf: reported } = await this.list(stocks);
    const tickers = all.map((m) => m.s);
    const since = SPANS.find(([label]) => label === span)?.[1](this.now());
    const [snapshots, then, before] = await Promise.all([
      stocks.marketSnapshots(tickers),
      stocks.closesOn(tickers, reported),
      since ? stocks.closesOn(tickers, since) : null,
    ]);
    let asOf = 0;
    const rows = all.flatMap((m): WireSectorRow[] => {
      const snap = snapshots[m.s];
      const p = snap?.latestTrade?.p ?? snap?.dailyBar?.c;
      if (!p) {
        return [];
      }
      const traded = Date.parse(snap.latestTrade?.t ?? snap.dailyBar!.t);
      asOf = Math.max(asOf, traded);
      const base = before ? before.get(m.s) : previousClose(snap, traded);
      const size = m.value * (p / (then.get(m.s) ?? p));
      return [{ s: m.s, x: m.x, n: m.n, sector: m.sector, size, p, ch: base ? (p / base - 1) * 100 : null }];
    });
    return { asOf, delayedMinutes: stocks.delayedMinutes, rows };
  }
}

export function createSp500Api(service: Sp500): Handler {
  return async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== '/api/sp500') {
      return false;
    }
    try {
      if (req.method !== 'GET') {
        throw new HttpError(405, 'Method not allowed');
      }
      const span = url.searchParams.get('span') ?? '1D';
      if (span !== '1D' && !SPANS.some(([label]) => label === span)) {
        throw new HttpError(400, 'Unknown span');
      }
      return sendJson(res, 200, await service.get(span));
    } catch (e) {
      return sendError(res, e);
    }
  };
}
