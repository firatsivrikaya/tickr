import { indexInfo } from './indices';
import { foreignQuote } from './quote';
import type { ScreenerListener, ScreenerRow } from './screener';
import { parseSymbol } from './symbols';
import type { ConnectionState, DataFeed, Ticker } from './types';

const FLUSH_MS = 250;

export function listRow(t: Ticker): ScreenerRow {
  const { ticker, exchange, market } = parseSymbol(t.symbol);
  const volume = t.volume === undefined ? NaN : t.volume * t.price;
  return {
    id: t.symbol,
    ticker,
    base: indexInfo(t.symbol)?.alias ?? ticker,
    quote: market === 'us' ? exchange : '',
    price: t.price,
    change: t.change,
    changePct: t.changePct,
    high: NaN,
    low: NaN,
    quoteVolume: volume,
    volumeUsd: market === 'index' || foreignQuote(t.symbol) ? NaN : volume,
    range: NaN,
  };
}

// The symbols of a watchlist as screener rows, from the prices the watchlist itself follows.
export function startListScreener(
  subscribe: DataFeed['subscribeTickers'],
  symbols: string[],
  onRows: ScreenerListener,
  onState: (s: ConnectionState) => void,
) {
  const rows = new Map<string, ScreenerRow>();
  let changed = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const flush = () => {
    timer = undefined;
    onState('open');
    onRows([...rows.values()], changed);
    changed = new Set();
  };
  const stop = subscribe(symbols, (t) => {
    rows.set(t.symbol, listRow(t));
    changed.add(t.symbol);
    timer ??= setTimeout(flush, FLUSH_MS);
  });
  return () => {
    clearTimeout(timer);
    stop();
  };
}
