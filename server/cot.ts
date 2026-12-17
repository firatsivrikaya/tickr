import type { WireBar } from '../shared/stocks.ts';
import { HttpError } from './http.ts';
import type { DailySource } from './indices.ts';

const REPORTS = {
  '': { futures: '6dca-aqww', combined: 'jun7-fc8e' },
  '2': { futures: '72hh-3qpy', combined: 'kh3c-gbw2' },
  '3': { futures: 'gpe5-46if', combined: 'yw9f-hn96' },
} as const;

type Report = keyof typeof REPORTS;

// Each metric's name in the CFTC's column titles, and the reports that have it.
const POSITIONS: Record<string, [title: string, reports: Report[]]> = {
  OI: ['Open_Interest', ['', '2', '3']],
  NCP: ['NonComm', ['']],
  CP: ['Comm', ['']],
  TRP: ['Tot_Rept', ['', '2', '3']],
  NRP: ['NonRept', ['', '2', '3']],
  PMR: ['Prod_Merc', ['2']],
  SP: ['Swap', ['2']],
  MMP: ['M_Money', ['2']],
  ORP: ['Other_Rept', ['2', '3']],
  DP: ['Dealer', ['3']],
  AMP: ['Asset_Mgr', ['3']],
  LMP: ['Lev_Money', ['3']],
};
const TRADERS: Record<string, [title: string, reports: Report[]]> = {
  TT: ['Tot', ['', '2', '3']],
  TNC: ['NonComm', ['']],
  TC: ['Comm', ['']],
  TTR: ['Tot_Rept', ['', '2', '3']],
  TPM: ['Prod_Merc', ['2']],
  TS: ['Swap', ['2']],
  TMM: ['M_Money', ['2']],
  TOR: ['Other_Rept', ['2', '3']],
  TD: ['Dealer', ['3']],
  TAM: ['Asset_Mgr', ['3']],
  TLM: ['Lev_Money', ['3']],
};
const DIRECTIONS: Record<string, string> = { L: 'Long', S: 'Short', SPREAD: 'Spread' };
const TYPES: Record<string, string> = { '': 'All', OLD: 'Old', OTHER: 'Other' };

const TICKER = /^COT([23]?)_([0-9A-Z]{6})_(FO|F)_([A-Z0-9_]+?)(?:_(L|S|SPREAD))?(?:_(OLD|OTHER))?$/;
// The Legacy report counts the largest traders "4 or less", as the others do; TradingView's names for it say LT.
const CONCENTRATION = /^CON_(GROSS|NET)_L[TE]_([48])$/;

export interface CotSeries {
  dataset: string;
  code: string;
  // The column's title as the CFTC writes it, lower case.
  title: string;
}

const lower = (s: string) => s.toLowerCase();

function titleOf(report: Report, metric: string, direction: string | undefined, type: string): string | null {
  const dir = direction === undefined ? null : DIRECTIONS[direction];
  const concentration = CONCENTRATION.exec(metric);
  if (concentration) {
    const [, kind, n] = concentration;
    return dir && direction !== 'SPREAD' ? `Conc_${kind === 'GROSS' ? 'Gross' : 'Net'}_LE_${n}_TDR_${dir}_${type}` : null;
  }
  if (metric === 'OI' || metric === 'TT') {
    return dir ? null : `${metric === 'OI' ? 'Open_Interest' : 'Traders_Tot'}_${type}`;
  }
  const positions = Object.hasOwn(POSITIONS, metric) ? POSITIONS[metric] : null;
  const traders = Object.hasOwn(TRADERS, metric) ? TRADERS[metric] : null;
  const [name, reports] = positions ?? traders ?? [null, []];
  if (!name || !dir || !reports.includes(report)) {
    return null;
  }
  return positions ? `${name}_Positions_${dir}_${type}` : `Traders_${name}_${dir}_${type}`;
}

// tickr's name for a COT ticker: "COT2_088691_F_MMP_L" is TradingView's "COT2:088691_F_MMP_L".
export function cotSeries(ticker: string): CotSeries | null {
  const m = TICKER.exec(ticker);
  if (!m) {
    return null;
  }
  const [, , code, options, metric, direction, type = ''] = m;
  const report = m[1] as Report;
  const { futures, combined } = REPORTS[report];
  // The Financial report has no Old and Other crop years, which only commodities have.
  if (report === '3' && type !== '') {
    return null;
  }
  const title = titleOf(report, metric, direction, TYPES[type]);
  return title ? { dataset: options === 'F' ? futures : combined, code, title: lower(title) } : null;
}

// The CFTC's titles spell two of their columns "Postions" and "Spead", and some "Swap__".
export const normalTitle = (title: string) => lower(title).replace(/postions/g, 'positions').replace(/spead/g, 'spread').replace(/_+/g, '_');

const DAY = 86_400_000;
// Positions are as of a Tuesday and published the Friday after at 3:30 pm New York time, so a daily bar shows a report
// from its publication day on, never before it was public.
const RELEASE_DAYS = 3;
export const releaseDay = (asOf: string) => Date.parse(`${asOf.slice(0, 10)}T00:00:00Z`) + RELEASE_DAYS * DAY;

const BASE = 'https://publicreporting.cftc.gov';
const ROWS = 50_000;

// Reads the CFTC's Commitments of Traders reports from its public reporting service, one column of one contract at a
// time. Columns are found by their titles, which follow one pattern, rather than by field names, which don't.
export class CotDaily implements DailySource {
  private readonly fetchFn: typeof fetch;
  private readonly columns = new Map<string, Promise<Map<string, string>>>();

  constructor(fetchFn: typeof fetch = (u, i) => fetch(u, i)) {
    this.fetchFn = fetchFn;
  }

  private async json<T>(path: string): Promise<T> {
    const res = await this.fetchFn(BASE + path, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) {
      throw new HttpError(502, `CFTC: ${res.status} ${res.statusText}`);
    }
    return (await res.json()) as T;
  }

  private fields(dataset: string) {
    let request = this.columns.get(dataset);
    if (!request) {
      request = this.json<{ columns?: { fieldName: string; name: string }[] }>(`/api/views/${dataset}.json`).then(
        (view) => new Map((view.columns ?? []).map((c) => [normalTitle(c.name), c.fieldName])),
      );
      request.catch(() => this.columns.delete(dataset));
      this.columns.set(dataset, request);
    }
    return request;
  }

  async bars(ticker: string): Promise<WireBar[]> {
    const series = cotSeries(ticker);
    if (!series) {
      throw new HttpError(404, 'Unknown COT series');
    }
    const field = (await this.fields(series.dataset)).get(series.title);
    if (!field) {
      throw new HttpError(404, `The CFTC report has no ${series.title} column`);
    }
    const query = new URLSearchParams({
      $select: `report_date_as_yyyy_mm_dd,${field}`,
      $where: `cftc_contract_market_code='${series.code}'`,
      $order: 'report_date_as_yyyy_mm_dd',
      $limit: String(ROWS),
    });
    const rows = await this.json<Record<string, string | undefined>[]>(`/resource/${series.dataset}.json?${query}`);
    const out: WireBar[] = [];
    for (const row of rows) {
      const c = Number(row[field]);
      const t = releaseDay(row.report_date_as_yyyy_mm_dd ?? '');
      if (row[field] !== undefined && Number.isFinite(c) && Number.isFinite(t) && t > (out.at(-1)?.t ?? -Infinity)) {
        out.push({ t, o: c, h: c, l: c, c, v: 0 });
      }
    }
    if (!out.length) {
      throw new HttpError(404, `The CFTC has no ${series.title} for code ${series.code}`);
    }
    return out;
  }
}
