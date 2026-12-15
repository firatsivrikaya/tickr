import { HORIZONS, type OptionChain, type OptionOutlook, type OptionRow, type OptionSide, type StrikeTotals } from '../shared/options.ts';
import { newYorkDay, newYorkTime } from '../src/data/sessions.ts';
import { impliedGreeks } from './blackScholes.ts';
import { PromiseCache } from './cache.ts';
import type { StockConfig } from './config.ts';
import { HttpError } from './http.ts';

const DAY = 86_400_000;
// Open interest is counted once a day, and new expirations are listed weeks ahead.
const CONTRACTS_TTL = 3 * 60 * 60_000;
const QUOTES_TTL = 30_000;
const KEPT = 200;
const STRIKES_EACH_SIDE = 20;

type Side = 'call' | 'put';

interface RawContract {
  expiration_date: string;
  root_symbol: string;
  type: Side;
  strike_price: string;
  open_interest?: string | null;
  open_interest_date?: string | null;
}

interface RawSnapshot {
  dailyBar?: { t: string; v: number };
  latestQuote?: { bp: number; ap: number };
  latestTrade?: { p: number; t: string };
  impliedVolatility?: number;
  greeks?: { delta: number; gamma: number; theta: number; vega: number };
}

// Open interest by strike; a strike is listed whether or not its count is known.
type Listed = Record<Side, Map<number, number | undefined>>;

interface Contracts {
  expiries: Map<string, Listed>;
  openInterestDay: string | null;
}

interface Quoted {
  expiry: string;
  side: Side;
  strike: number;
  raw: RawSnapshot;
  computed?: true;
}

type Get = <T>(url: string, background: boolean) => Promise<T>;

const dayOf = (t: number) => new Date(newYorkDay(t) * DAY).toISOString().slice(0, 10);
const expiresAt = (expiry: string) => newYorkTime(expiry, '16:00');

// "AAPL261218C00330000": the root, the day, call or put, and the strike in thousandths.
export function parseContract(symbol: string) {
  const m = /^([A-Z]+\d?)(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/.exec(symbol);
  return m && { root: m[1], expiry: `20${m[2]}-${m[3]}-${m[4]}`, side: (m[5] === 'C' ? 'call' : 'put') as Side, strike: Number(m[6]) / 1000 };
}

// A split or merger leaves contracts that deliver something other than 100 shares, under the ticker with a digit.
const rootOf = (ticker: string) => ticker.replace(/[^A-Z]/g, '');

const sessionOf = (quoted: Quoted[]) => {
  let latest = '';
  for (const { raw } of quoted) {
    if (raw.dailyBar && raw.dailyBar.t > latest) {
      latest = raw.dailyBar.t;
    }
  }
  return latest ? dayOf(Date.parse(latest)) : null;
};

// A contract's daily bar is from the last day it traded, whichever that was.
const volumeIn = (session: string | null, raw: RawSnapshot) =>
  raw.dailyBar && dayOf(Date.parse(raw.dailyBar.t)) === session ? raw.dailyBar.v : 0;

function nearestIndex(strikes: number[], price: number) {
  let best = 0;
  strikes.forEach((k, i) => {
    if (Math.abs(k - price) < Math.abs(strikes[best] - price)) {
      best = i;
    }
  });
  return best;
}

function atTheMoney(quoted: Quoted[], price: number) {
  const known = quoted.filter((q) => q.raw.impliedVolatility);
  if (!known.length) {
    return undefined;
  }
  const strikes = known.map((q) => q.strike);
  const strike = strikes[nearestIndex(strikes, price)];
  const ivs = known.filter((q) => q.strike === strike).map((q) => q.raw.impliedVolatility!);
  return ivs.reduce((a, b) => a + b, 0) / ivs.length;
}

const middleOf = ({ latestQuote: q }: RawSnapshot) => (q && q.bp > 0 && q.ap >= q.bp ? (q.bp + q.ap) / 2 : undefined);

// A call less the put beside it is worth the stock less the strike, closest to exactly where the two cost the same.
function impliedSpot(quoted: Quoted[]) {
  const puts = new Map(quoted.filter((q) => q.side === 'put').map((q) => [q.strike, middleOf(q.raw)]));
  let best: { gap: number; spot: number } | null = null;
  for (const q of quoted) {
    const call = q.side === 'call' ? middleOf(q.raw) : undefined;
    const put = puts.get(q.strike);
    if (call !== undefined && put !== undefined && (!best || Math.abs(call - put) < best.gap)) {
      best = { gap: Math.abs(call - put), spot: q.strike + call - put };
    }
  }
  return best?.spot;
}

// Alpaca gives no volatility or greeks for options on the day they expire, so those are worked out from the quotes.
function withLastDay(quoted: Quoted[], now: number): Quoted[] {
  const today = dayOf(now);
  const spot = impliedSpot(quoted.filter((q) => q.expiry === today));
  if (spot === undefined) {
    return quoted;
  }
  return quoted.map((q) => {
    const paid = middleOf(q.raw);
    if (q.expiry !== today || q.raw.impliedVolatility || paid === undefined) {
      return q;
    }
    const greeks = impliedGreeks(q.side === 'call', spot, q.strike, expiresAt(today) - now, paid);
    return greeks ? { ...q, computed: true, raw: { ...q.raw, impliedVolatility: greeks.iv, greeks } } : q;
  });
}

export class OptionsDesk {
  private readonly config: Pick<StockConfig, 'dataUrl' | 'tradingUrl'>;
  private readonly get: Get;
  private readonly now: () => number;
  private readonly contracts = new PromiseCache<Contracts>(KEPT);
  private readonly chains = new PromiseCache<OptionChain>(KEPT);
  private readonly outlooks = new PromiseCache<OptionOutlook>(KEPT);

  constructor(config: Pick<StockConfig, 'dataUrl' | 'tradingUrl'>, get: Get, now = () => Date.now()) {
    this.config = config;
    this.get = get;
    this.now = now;
  }

  async chain(ticker: string, wanted: string | null, background = false): Promise<OptionChain> {
    const { expiries, openInterestDay } = await this.listed(ticker, background);
    const days = [...expiries.keys()];
    const today = dayOf(this.now());
    const open = days.filter((d) => d >= today);
    const expiry = wanted ?? open.find((d) => expiresAt(d) > this.now()) ?? open[0];
    if (expiry === undefined) {
      return { expiries: [], expiry: null, rows: [], session: null, openInterestDay: null };
    }
    if (!open.includes(expiry)) {
      throw new HttpError(404, 'No options expire that day');
    }
    const listed = expiries.get(expiry)!;
    return this.chains.get(`${ticker}|${expiry}`, QUOTES_TTL, async () => {
      const quoted = await this.snapshots(ticker, { expiration_date: expiry }, background);
      const session = sessionOf(quoted);
      const rows = new Map<number, OptionRow>();
      for (const { side, strike, raw, computed } of quoted) {
        const row = rows.get(strike) ?? { strike };
        rows.set(strike, row);
        row[side] = {
          bid: raw.latestQuote?.bp ?? 0,
          ask: raw.latestQuote?.ap ?? 0,
          last: raw.latestTrade?.p,
          lastAt: raw.latestTrade && Date.parse(raw.latestTrade.t),
          volume: volumeIn(session, raw),
          openInterest: listed[side].get(strike),
          iv: raw.impliedVolatility || undefined,
          delta: raw.greeks?.delta,
          gamma: raw.greeks?.gamma,
          theta: raw.greeks?.theta,
          vega: raw.greeks?.vega,
          computed,
        } satisfies OptionSide;
      }
      return { expiries: open, expiry, rows: [...rows.values()].sort((a, b) => a.strike - b.strike), session, openInterestDay };
    });
  }

  async outlook(ticker: string, horizon: number, price: number, background = false): Promise<OptionOutlook> {
    if (!HORIZONS.includes(horizon)) {
      throw new HttpError(400, 'Invalid horizon');
    }
    const { expiries, openInterestDay } = await this.listed(ticker, background);
    const now = this.now();
    const live = [...expiries.keys()].filter((d) => expiresAt(d) > now);
    const within = horizon === 0 ? live.slice(0, 1) : live.filter((d) => newYorkDay(expiresAt(d)) - newYorkDay(now) <= horizon);
    if (!within.length) {
      return { points: [], strikes: [], session: null, openInterestDay };
    }
    const all = new Set(within.flatMap((d) => [...expiries.get(d)!.call.keys(), ...expiries.get(d)!.put.keys()]));
    const sorted = [...all].sort((a, b) => a - b);
    const middle = nearestIndex(sorted, price);
    const strikes = sorted.slice(Math.max(0, middle - STRIKES_EACH_SIDE), middle + STRIKES_EACH_SIDE + 1);
    return this.outlooks.get(`${ticker}|${within[0]}|${within.at(-1)}|${sorted[middle]}`, QUOTES_TTL, async () => {
      const quoted = await this.snapshots(
        ticker,
        {
          expiration_date_gte: within[0],
          expiration_date_lte: within.at(-1)!,
          strike_price_gte: String(strikes[0]),
          strike_price_lte: String(strikes.at(-1)),
        },
        background,
      );
      const session = sessionOf(quoted);
      const totals = new Map<number, StrikeTotals>(
        strikes.map((strike) => [strike, { strike, callVolume: 0, putVolume: 0, callInterest: 0, putInterest: 0 }]),
      );
      for (const d of within) {
        const { call, put } = expiries.get(d)!;
        for (const [strike, total] of totals) {
          total.callInterest += call.get(strike) ?? 0;
          total.putInterest += put.get(strike) ?? 0;
        }
      }
      const byExpiry = new Map<string, Quoted[]>();
      for (const q of quoted) {
        const total = totals.get(q.strike);
        if (total) {
          total[q.side === 'call' ? 'callVolume' : 'putVolume'] += volumeIn(session, q.raw);
        }
        const same = byExpiry.get(q.expiry) ?? [];
        byExpiry.set(q.expiry, same);
        same.push(q);
      }
      const points = within.flatMap((expiry) => {
        const same = byExpiry.get(expiry) ?? [];
        const iv = atTheMoney(same, price);
        return iv === undefined ? [] : [{ expiry, iv, computed: same.find((q) => q.computed)?.computed }];
      });
      return { points, strikes: [...totals.values()], session, openInterestDay };
    });
  }

  private listed(ticker: string, background: boolean): Promise<Contracts> {
    return this.contracts.get(`${ticker}|${dayOf(this.now())}`, CONTRACTS_TTL, async () => {
      const expiries = new Map<string, Listed>();
      let openInterestDay: string | null = null;
      const root = rootOf(ticker);
      const params = {
        underlying_symbols: ticker,
        status: 'active',
        expiration_date_gte: dayOf(this.now()),
        // Without an end Alpaca lists only the contracts expiring by the coming weekend.
        expiration_date_lte: dayOf(this.now() + 10 * 365 * DAY),
        limit: '10000',
      };
      const url = `${this.config.tradingUrl}/v2/options/contracts`;
      for await (const page of this.pages<{ option_contracts?: RawContract[] }>(url, params, background)) {
        for (const c of page.option_contracts ?? []) {
          if (c.root_symbol !== root) {
            continue;
          }
          let listed = expiries.get(c.expiration_date);
          if (!listed) {
            listed = { call: new Map(), put: new Map() };
            expiries.set(c.expiration_date, listed);
          }
          listed[c.type].set(Number(c.strike_price), c.open_interest == null ? undefined : Number(c.open_interest));
          if (c.open_interest_date && c.open_interest_date > (openInterestDay ?? '')) {
            openInterestDay = c.open_interest_date;
          }
        }
      }
      return { expiries: new Map([...expiries].sort(([a], [b]) => a.localeCompare(b))), openInterestDay };
    });
  }

  private async snapshots(ticker: string, filter: Record<string, string>, background: boolean): Promise<Quoted[]> {
    const out: Quoted[] = [];
    const root = rootOf(ticker);
    const params = { feed: 'indicative', limit: '1000', ...filter };
    const url = `${this.config.dataUrl}/v1beta1/options/snapshots/${encodeURIComponent(ticker)}`;
    for await (const page of this.pages<{ snapshots?: Record<string, RawSnapshot> }>(url, params, background)) {
      for (const [symbol, raw] of Object.entries(page.snapshots ?? {})) {
        const contract = parseContract(symbol);
        if (contract?.root === root) {
          out.push({ expiry: contract.expiry, side: contract.side, strike: contract.strike, raw });
        }
      }
    }
    return withLastDay(out, this.now());
  }

  private async *pages<T>(url: string, params: Record<string, string>, background: boolean) {
    const query = new URLSearchParams(params);
    for (;;) {
      const page = await this.get<T & { next_page_token?: string | null }>(`${url}?${query}`, background);
      yield page;
      if (!page.next_page_token) {
        return;
      }
      query.set('page_token', page.next_page_token);
    }
  }
}
