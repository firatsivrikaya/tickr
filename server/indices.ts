import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { IndexStatus, WireIndexCandle } from '../shared/indices.ts';
import type { WireBar, WireQuote } from '../shared/stocks.ts';
import { isPerpIndex, PERP_PROFILE, type HyperliquidStream } from '../src/data/hyperliquid.ts';
import { INDICES, indexEtf, indexFred } from '../src/data/indices.ts';
import { usStocksTrade } from '../src/data/marketSessions.ts';
import { tickerOf } from '../src/data/symbols.ts';
import {
  FeedError,
  type Candle,
  type CandleRequest,
  type ConnectionState,
  type DataFeed,
  type Interval,
} from '../src/data/types.ts';
import { HttpError, sendError, sendJson, type Handler } from './http.ts';
import type { StockHub } from './hub.ts';
import { JsonFile } from './jsonFile.ts';
import { HubPrices, type PriceListener, type PriceSource } from './prices.ts';
import { PerpHistory } from './perpHistory.ts';

const FLUSH_MS = 100;
const FRED_URL = 'https://fred.stlouisfed.org/graph/fredgraph.csv?id=';
// FRED publishes a series once a day; an hour old is fresh enough, and a stale copy beats none when it is down.
const FRED_TTL = 60 * 60_000;
// Older than the TTL but within this, a chart's series is answered at once and refreshed behind the answer. Alerts
// still wait, so a value published since reaches them on time.
const FRED_STALE = 24 * 60 * 60_000;
const FRED_SERIES = new Set(INDICES.flatMap((i) => (i.fred ? [i.fred] : [])));
const MAX_INTERESTS = 64;
const INTEREST = /^([A-Z0-9]{1,12})(?:@(\w{1,4}))?$/;

const validInterest = (key: string) => {
  const m = INTEREST.exec(key);
  return !!m && isPerpIndex(m[1]) && (m[2] === undefined || PERP_PROFILE.natives.includes(m[2]));
};

// A tab's index interests: "NDX" for quotes, "NDX@1h" for the forming 1h bar.
export function indexInterests(url: URL) {
  const raw = (url.searchParams.get('index') ?? '').split(',');
  return [...new Set(raw.filter(validInterest))].slice(0, MAX_INTERESTS);
}

// A busy contract ticks many times a second, so updates are coalesced per symbol and sent at most every FLUSH_MS.
export function streamIndex(stream: HyperliquidStream, interests: string[], send: (event: string, data: unknown) => void) {
  const quotes = new Map<string, WireQuote>();
  const candles = new Map<string, WireIndexCandle>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    timer = undefined;
    if (quotes.size) {
      send('index-quotes', [...quotes.values()]);
    }
    if (candles.size) {
      send('index-candles', [...candles.values()]);
    }
    quotes.clear();
    candles.clear();
  };
  const queue = () => {
    timer ??= setTimeout(flush, FLUSH_MS);
  };
  const stops = interests.map((key) => {
    const [s, i] = key.split('@');
    if (!i) {
      return stream.quotes(s, (q) => {
        quotes.set(s, q);
        queue();
      });
    }
    return stream.candles(s, i, (c) => {
      candles.set(key, { s, i, t: c.time, o: c.open, h: c.high, l: c.low, c: c.close, v: c.volume });
      queue();
    });
  });
  return () => {
    stops.forEach((stop) => stop());
    clearTimeout(timer);
  };
}

// FRED has values for some days these markets were shut. Left in, each adds a bar and shifts every long average past it.
const US_STOCK_INDEX_SERIES = new Set(['NASDAQ100', 'SP500']);

// One FRED row per day: "2026-10-15,5.10"; days without a value (holidays) are blank or ".". Each day opens at the
// previous close so candles show the day's move instead of a flat dash.
export function parseFred(csv: string, trades: (t: number) => boolean = () => true): WireBar[] {
  const out: WireBar[] = [];
  let prev = NaN;
  for (const line of csv.split('\n').slice(1)) {
    const [date, raw] = line.trim().split(',');
    const c = Number(raw);
    const t = Date.parse(`${date}T00:00:00Z`);
    if (!raw || raw === '.' || !Number.isFinite(c) || !Number.isFinite(t) || !trades(t)) {
      continue;
    }
    const o = Number.isNaN(prev) ? c : prev;
    out.push({ t, o, h: Math.max(o, c), l: Math.min(o, c), c, v: 0 });
    prev = c;
  }
  return out;
}

// A source of daily series other than FRED, named by a prefix: "bist:XU100", "cboe:VIX", "ecb:DXY".
export interface DailySource {
  bars(series: string): Promise<WireBar[]>;
  // How long its bars stay current, when sooner than FRED's hour.
  ttl?: number;
  // Minute bars, for a source that has them.
  minutes?(series: string): Promise<WireBar[]>;
}

interface Held {
  at: number;
  bars: WireBar[];
}

// Daily series by name: FRED's, and the other sources' by their prefix.
export class FredRates {
  private readonly cache = new Map<string, Held>();
  private readonly pending = new Map<string, Promise<WireBar[]>>();
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly sources: Record<string, DailySource>;
  private readonly dir: string | undefined;

  // `dir` keeps each series' last copy, which a restart during an outage would otherwise lose.
  constructor(fetchFn: typeof fetch = (u, i) => fetch(u, i), now = () => Date.now(), sources: Record<string, DailySource> = {}, dir?: string) {
    this.fetchFn = fetchFn;
    this.now = now;
    this.sources = sources;
    this.dir = dir;
  }

  private path(series: string) {
    return join(this.dir!, `${encodeURIComponent(series)}.json`);
  }

  private async saved(series: string) {
    if (!this.dir) {
      return undefined;
    }
    const saved = await readFile(this.path(series), 'utf8')
      .then((text) => JSON.parse(text) as Held)
      .catch(() => undefined);
    if (saved && !this.cache.has(series)) {
      this.cache.set(series, saved);
    }
    return this.cache.get(series);
  }

  private keep(series: string, bars: WireBar[]) {
    const copy = { at: this.now(), bars };
    this.cache.set(series, copy);
    if (this.dir) {
      void new JsonFile<Held>(this.path(series)).write(copy);
    }
    return bars;
  }

  private sourceOf(series: string) {
    const colon = series.indexOf(':');
    const prefix = colon < 0 ? '' : series.slice(0, colon);
    return Object.hasOwn(this.sources, prefix) ? this.sources[prefix] : null;
  }

  ttl(series: string) {
    return this.sourceOf(series)?.ttl ?? FRED_TTL;
  }

  async minutes(series: string): Promise<WireBar[]> {
    const source = this.sourceOf(series);
    if (!source?.minutes) {
      throw new HttpError(404, 'No minute bars for this series');
    }
    return source.minutes(series.slice(series.indexOf(':') + 1));
  }

  async bars(series: string, staleOk = false): Promise<WireBar[]> {
    const cached = this.cache.get(series) ?? (await this.saved(series));
    const age = cached ? this.now() - cached.at : Infinity;
    if (age < this.ttl(series)) {
      return cached!.bars;
    }
    let request = this.pending.get(series);
    if (!request) {
      request = this.load(series).finally(() => this.pending.delete(series));
      this.pending.set(series, request);
    }
    if (staleOk && age < FRED_STALE) {
      request.catch(() => {});
      return cached!.bars;
    }
    try {
      return await request;
    } catch (e) {
      if (cached) {
        return cached.bars;
      }
      throw e;
    }
  }

  private async load(series: string) {
    const colon = series.indexOf(':');
    if (colon >= 0) {
      const source = this.sourceOf(series);
      if (!source) {
        throw new HttpError(404, 'Unknown series');
      }
      return this.keep(series, await source.bars(series.slice(colon + 1)));
    }
    const res = await this.fetchFn(FRED_URL + encodeURIComponent(series));
    if (!res.ok) {
      throw new HttpError(502, `FRED: ${res.status} ${res.statusText}`);
    }
    const bars = parseFred(await res.text(), US_STOCK_INDEX_SERIES.has(series) ? usStocksTrade : undefined);
    if (bars.length === 0) {
      throw new HttpError(502, 'FRED returned no data');
    }
    return this.keep(series, bars);
  }
}

const toCandle = (b: WireBar): Candle => ({ time: b.t, open: b.o, high: b.h, low: b.l, close: b.c, volume: b.v });

export class FredBars implements DataFeed {
  private readonly rates: FredRates;

  constructor(rates: FredRates) {
    this.rates = rates;
  }

  private series(symbol: string) {
    const series = indexFred(symbol);
    if (!series) {
      throw new FeedError('not-found', `No daily series for ${symbol}.`);
    }
    return series;
  }

  async fetchCandles(symbol: string, interval: Interval, opts: CandleRequest = {}) {
    if (interval !== '1d') {
      throw new FeedError('not-found', 'Only daily values are published for this rate.');
    }
    const end = opts.endTime ?? Infinity;
    const bars = (await this.rates.bars(this.series(symbol))).filter((b) => b.t <= end);
    return bars.slice(-(opts.limit ?? 1000)).map(toCandle);
  }

  supportsInterval(_symbol: string, interval: Interval) {
    return interval === '1d';
  }

  subscribeCandles(
    symbol: string,
    interval: Interval,
    onCandle: (c: Candle) => void,
    onState?: (s: ConnectionState) => void,
  ) {
    onState?.('open');
    if (interval !== '1d') {
      return () => {};
    }
    let last: WireBar | undefined;
    const poll = () =>
      void this.rates
        .bars(this.series(symbol))
        .then((bars) => {
          const bar = bars[bars.length - 1];
          if (last && (bar.t !== last.t || bar.c !== last.c)) {
            onCandle(toCandle(bar));
          }
          last = bar;
        })
        .catch(() => {});
    poll();
    const timer = setInterval(poll, this.rates.ttl(this.series(symbol)));
    return () => clearInterval(timer);
  }

  subscribeTickers() {
    return () => {};
  }

  async searchSymbols() {
    return [];
  }
}

export function createIndexApi(fetchFn?: typeof fetch, rates = new FredRates(fetchFn), history = new PerpHistory(fetchFn)): Handler {
  return async function handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/index/')) {
      return false;
    }
    const route = url.pathname.slice('/api/index/'.length);
    try {
      if (req.method !== 'GET') {
        throw new HttpError(405, 'Method not allowed');
      }
      if (route === 'status') {
        return sendJson(res, 200, { live: true } satisfies IndexStatus);
      }
      if (route === 'rates') {
        const series = url.searchParams.get('series') ?? '';
        if (!FRED_SERIES.has(series)) {
          throw new HttpError(404, 'Unknown series');
        }
        const end = url.searchParams.has('end') ? Number(url.searchParams.get('end')) : Infinity;
        if (!Number.isFinite(end) && end !== Infinity) {
          throw new HttpError(400, 'Invalid end');
        }
        const limit = Math.max(1, Math.min(20_000, Number(url.searchParams.get('limit')) || 1000));
        const interval = url.searchParams.get('interval') ?? '1d';
        if (interval !== '1d' && interval !== '1m') {
          throw new HttpError(400, 'Invalid interval');
        }
        const bars = (interval === '1m' ? await rates.minutes(series) : await rates.bars(series, true)).filter((b) => b.t <= end);
        return sendJson(res, 200, bars.slice(-limit));
      }
      if (route === 'bars') {
        const ticker = url.searchParams.get('symbol') ?? '';
        const interval = url.searchParams.get('interval') ?? '';
        if (!isPerpIndex(ticker)) {
          throw new HttpError(404, 'Unknown index');
        }
        if (!PERP_PROFILE.natives.includes(interval)) {
          throw new HttpError(400, 'Invalid interval');
        }
        const end = url.searchParams.has('end') ? Number(url.searchParams.get('end')) : undefined;
        if (end !== undefined && !Number.isFinite(end)) {
          throw new HttpError(400, 'Invalid end');
        }
        const limit = Math.max(1, Math.min(5000, Number(url.searchParams.get('limit')) || 1000));
        const request = history.candles(ticker, interval, { endTime: end, limit, background: url.searchParams.get('background') === '1' });
        if (!request) {
          res.writeHead(204).end();
          return true;
        }
        const bars = await request;
        return sendJson(
          res,
          200,
          bars.map((b) => ({ t: b.time, o: b.open, h: b.high, l: b.low, c: b.close, v: b.volume })),
        );
      }
      throw new HttpError(404, 'Not found');
    } catch (e) {
      return sendError(res, e);
    }
  };
}

export class IndexPrices implements PriceSource {
  private readonly stream: HyperliquidStream;
  private readonly hub: StockHub | null;
  private readonly onPrice: PriceListener;
  private readonly rates: FredRates;
  private stops: (() => void)[] = [];
  private etfs: HubPrices | null = null;
  private key = '';

  constructor(stream: HyperliquidStream, hub: StockHub | null, onPrice: PriceListener, rates = new FredRates()) {
    this.stream = stream;
    this.hub = hub;
    this.onPrice = onPrice;
    this.rates = rates;
  }

  private pollFred(id: string, series: string) {
    const poll = () =>
      void this.rates
        .bars(series)
        .then((bars) => this.onPrice(id, bars[bars.length - 1].c))
        .catch(() => {});
    poll();
    const timer = setInterval(poll, this.rates.ttl(series));
    return () => clearInterval(timer);
  }

  setSymbols(ids: string[]) {
    const key = [...ids].sort().join(',');
    if (key === this.key) {
      return;
    }
    this.close();
    this.key = key;
    const etfs = new Map<string, { id: string; scale: number }>();
    for (const id of ids) {
      const etf = indexEtf(id);
      const series = indexFred(id);
      if (etf) {
        etfs.set(etf.symbol, { id, scale: etf.scale });
      } else if (isPerpIndex(tickerOf(id))) {
        this.stops.push(this.stream.quotes(tickerOf(id), (q) => this.onPrice(id, q.p)));
      } else if (series) {
        this.stops.push(this.pollFred(id, series));
      }
    }
    if (etfs.size && this.hub) {
      this.etfs = new HubPrices(this.hub, (etfId, price) => {
        const index = etfs.get(etfId);
        if (index) {
          this.onPrice(index.id, price * index.scale);
        }
      });
      this.etfs.setSymbols([...etfs.keys()]);
    }
  }

  close() {
    this.stops.forEach((stop) => stop());
    this.stops = [];
    this.etfs?.close();
    this.etfs = null;
    this.key = '';
  }
}
