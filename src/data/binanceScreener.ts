import { rangePosition, splitPair, type ScreenerListener, type ScreenerRow } from './screener.ts';
import { CRYPTO_EXCHANGE, symbolId } from './symbols.ts';
import type { ConnectionState } from './types.ts';

export const SCREENER_QUOTES = [
  'USDT', 'USDC', 'FDUSD', 'TUSD', 'BUSD', 'USDP', 'USD1', 'DAI', 'BTC', 'ETH', 'BNB', 'SOL', 'XRP', 'DOGE', 'TRX',
  'EUR', 'EURI', 'TRY', 'BRL', 'ARS', 'MXN', 'COP', 'JPY', 'GBP', 'AUD', 'PLN', 'RON', 'CZK', 'UAH', 'ZAR', 'IDR',
];
const DOLLARS = new Set(['USDT', 'USDC', 'FDUSD', 'TUSD', 'BUSD', 'USDP', 'USD1', 'DAI']);

export interface RestTicker {
  symbol: string;
  lastPrice: string;
  openPrice: string;
  highPrice: string;
  lowPrice: string;
  quoteVolume: string;
}

export interface MiniTicker {
  s: string;
  c: string;
  o: string;
  h: string;
  l: string;
  q: string;
}

// `ticker` names the pair's symbol on its venue: the pair itself on spot, BTCUSDT.P for a perpetual.
export function screenerRow(
  pair: string,
  price: number,
  open: number,
  high: number,
  low: number,
  quoteVolume: number,
  ticker = pair,
): ScreenerRow | null {
  if (!(price > 0)) {
    return null;
  }
  const { base, quote } = splitPair(pair, SCREENER_QUOTES);
  return {
    id: symbolId(CRYPTO_EXCHANGE, ticker),
    ticker,
    base,
    quote,
    price,
    change: price - open,
    changePct: open > 0 ? ((price - open) / open) * 100 : 0,
    high,
    low,
    quoteVolume,
    volumeUsd: NaN,
    range: rangePosition(price, low, high),
  };
}

export const fromRest = (t: RestTicker, ticker = t.symbol) =>
  screenerRow(t.symbol, +t.lastPrice, +t.openPrice, +t.highPrice, +t.lowPrice, +t.quoteVolume, ticker);
export const fromMini = (m: MiniTicker, ticker = m.s) => screenerRow(m.s, +m.c, +m.o, +m.h, +m.l, +m.q, ticker);

// Values each quote currency in dollars from the market itself: dollar stablecoins at 1, others through their
// USDT pair, or its inverse for fiat listed the other way round (USDTTRY).
export function fillUsdVolumes(rows: Map<string, ScreenerRow>) {
  const rates = new Map<string, number>();
  const rate = (quote: string) => {
    let r = rates.get(quote);
    if (r === undefined) {
      const direct = rows.get(symbolId(CRYPTO_EXCHANGE, `${quote}USDT`))?.price;
      const inverse = rows.get(symbolId(CRYPTO_EXCHANGE, `USDT${quote}`))?.price;
      r = DOLLARS.has(quote) ? 1 : direct ? direct : inverse ? 1 / inverse : NaN;
      rates.set(quote, r);
    }
    return r;
  };
  for (const row of rows.values()) {
    row.volumeUsd = row.quote ? row.quoteVolume * rate(row.quote) : NaN;
  }
}

export interface BinanceScreenerDeps {
  fetch: (url: string) => Promise<Response>;
  stream: (name: string, onMessage: (msg: MiniTicker[]) => void, onState?: (s: ConnectionState) => void) => () => void;
  rest: string;
  // The symbol a pair trades as on this venue; the pair itself when left out.
  ticker?: (pair: string) => string;
  // The pairs this venue still trades, each marked when it is a stock, commodity or index rather than a coin; every
  // pair in the tickers when left out.
  contracts?: () => Promise<Map<string, { tradfi: boolean }>>;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (id: unknown) => void;
}

const RETRY_MIN_MS = 2000;
const RETRY_MAX_MS = 60_000;

// One REST snapshot of every pair, then the all-market mini-ticker stream (one message a second with the pairs
// that changed). Stream messages that arrive before the snapshot are held and applied on top of it.
export function startBinanceScreener(deps: BinanceScreenerDeps, onRows: ScreenerListener, onState?: (s: ConnectionState) => void) {
  const later = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const cancel = deps.clearTimeout ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  const rows = new Map<string, ScreenerRow>();
  let pending: MiniTicker[][] = [];
  let ready = false;
  let closed = false;
  let retry: unknown;
  let delay = RETRY_MIN_MS;
  let streamState: ConnectionState = 'connecting';

  const tickerOf = deps.ticker ?? ((pair: string) => pair);
  let contracts: Map<string, { tradfi: boolean }> | null = null;
  const keep = (row: ScreenerRow | null, pair: string) => {
    if (!row || (contracts && !contracts.has(pair))) {
      return null;
    }
    if (contracts?.get(pair)?.tradfi) {
      row.tradfi = true;
    }
    return row;
  };

  const apply = (batch: MiniTicker[], changed: Set<string> | null) => {
    for (const m of batch) {
      const row = keep(fromMini(m, tickerOf(m.s)), m.s);
      if (!row) {
        continue;
      }
      rows.set(row.id, row);
      changed?.add(row.id);
    }
  };

  const emit = (changed: Set<string> | null) => {
    fillUsdVolumes(rows);
    onRows([...rows.values()], changed);
  };

  const snapshot = async () => {
    try {
      const [res, known] = await Promise.all([deps.fetch(`${deps.rest}/ticker/24hr`), deps.contracts?.()]);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const list = (await res.json()) as RestTicker[];
      if (closed) {
        return;
      }
      contracts = known ?? null;
      for (const t of list) {
        const row = keep(fromRest(t, tickerOf(t.symbol)), t.symbol);
        if (row) {
          rows.set(row.id, row);
        }
      }
      for (const batch of pending) {
        apply(batch, null);
      }
      pending = [];
      ready = true;
      emit(null);
      onState?.(streamState);
    } catch {
      if (closed) {
        return;
      }
      onState?.('closed');
      retry = later(() => void snapshot(), delay);
      delay = Math.min(delay * 2, RETRY_MAX_MS);
    }
  };

  onState?.('connecting');
  const unsubscribe = deps.stream(
    '!miniTicker@arr',
    (batch) => {
      if (!Array.isArray(batch)) {
        return;
      }
      if (!ready) {
        pending.push(batch);
        return;
      }
      const changed = new Set<string>();
      apply(batch, changed);
      if (changed.size) {
        emit(changed);
      }
    },
    (state) => {
      streamState = state;
      if (ready) {
        onState?.(state);
      }
    },
  );
  void snapshot();

  return () => {
    closed = true;
    cancel(retry);
    unsubscribe();
  };
}
