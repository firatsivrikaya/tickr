import type { IndexStatus, WireIndexCandle } from '../shared/indices.ts';
import type { WireQuote } from '../shared/stocks.ts';
import { isPerpIndex, perpCandles, PERP_PROFILE, type HyperliquidStream } from '../src/data/hyperliquid.ts';
import { indexEtf } from '../src/data/indices.ts';
import { tickerOf } from '../src/data/symbols.ts';
import { HttpError, sendError, sendJson, type Handler } from './http.ts';
import type { StockHub } from './hub.ts';
import { HubPrices, type PriceListener, type PriceSource } from './prices.ts';

const FLUSH_MS = 100;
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

// Joins one tab to the shared upstream stream. A busy contract ticks many times a second, so updates are coalesced
// per symbol and sent at most every FLUSH_MS.
export function streamIndex(stream: HyperliquidStream, interests: string[], send: (event: string, data: unknown) => void) {
  const quotes = new Map<string, WireQuote>();
  const candles = new Map<string, WireIndexCandle>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    timer = undefined;
    if (quotes.size) send('index-quotes', [...quotes.values()]);
    if (candles.size) send('index-candles', [...candles.values()]);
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

export function createIndexApi(fetchFn?: typeof fetch): Handler {
  return async function handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (!url.pathname.startsWith('/api/index/')) return false;
    const route = url.pathname.slice('/api/index/'.length);
    try {
      if (req.method !== 'GET') throw new HttpError(405, 'Method not allowed');
      if (route === 'status') return sendJson(res, 200, { live: true } satisfies IndexStatus);
      if (route === 'bars') {
        const ticker = url.searchParams.get('symbol') ?? '';
        const interval = url.searchParams.get('interval') ?? '';
        if (!isPerpIndex(ticker)) throw new HttpError(404, 'Unknown index');
        if (!PERP_PROFILE.natives.includes(interval)) throw new HttpError(400, 'Invalid interval');
        const end = url.searchParams.has('end') ? Number(url.searchParams.get('end')) : undefined;
        if (end !== undefined && !Number.isFinite(end)) throw new HttpError(400, 'Invalid end');
        const limit = Math.max(1, Math.min(5000, Number(url.searchParams.get('limit')) || 1000));
        const bars = await perpCandles(ticker, interval, { endTime: end, limit }, fetchFn);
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

// Prices for index alerts: perps from the shared stream, ETF-based indices from the stock hub, scaled.
export class IndexPrices implements PriceSource {
  private readonly stream: HyperliquidStream;
  private readonly hub: StockHub | null;
  private readonly onPrice: PriceListener;
  private stops: (() => void)[] = [];
  private etfs: HubPrices | null = null;
  private key = '';

  constructor(stream: HyperliquidStream, hub: StockHub | null, onPrice: PriceListener) {
    this.stream = stream;
    this.hub = hub;
    this.onPrice = onPrice;
  }

  setSymbols(ids: string[]) {
    const key = [...ids].sort().join(',');
    if (key === this.key) return;
    this.close();
    this.key = key;
    const etfs = new Map<string, { id: string; scale: number }>();
    for (const id of ids) {
      const etf = indexEtf(id);
      if (etf) etfs.set(etf.symbol, { id, scale: etf.scale });
      else if (isPerpIndex(tickerOf(id))) this.stops.push(this.stream.quotes(tickerOf(id), (q) => this.onPrice(id, q.p)));
    }
    if (etfs.size && this.hub) {
      this.etfs = new HubPrices(this.hub, (etfId, price) => {
        const index = etfs.get(etfId);
        if (index) this.onPrice(index.id, price * index.scale);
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
