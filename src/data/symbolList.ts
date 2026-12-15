import type { StockStatus, WireAsset } from '../../shared/stocks';
import { TICKER_PATTERN } from '../../shared/stocks';
import { resolvePineSymbol } from './pineSymbol';
import { isSpread, spreadId, spreadOf } from './spreadFormula';
import { CRYPTO_EXCHANGE, INDEX_EXCHANGE, parseSymbol, SPREAD_EXCHANGE, symbolId, type SymbolInfo } from './symbols';

export interface SymbolSection {
  name: string | null;
  symbols: string[];
}

// Null when the market couldn't be asked.
export interface SymbolLookup {
  stocks(tickers: string[]): Promise<Map<string, string> | null>;
  crypto(pair: string): Promise<boolean | null>;
}

export interface ResolvedSymbols {
  ids: Map<string, string>;
  unknown: string[];
  unchecked: string[];
}

const SECTION = '###';

// A section's name keeps its spaces; between symbols, a space separates as a comma does.
export function parseSymbolList(text: string): SymbolSection[] {
  const sections: SymbolSection[] = [{ name: null, symbols: [] }];
  for (const part of text.replace(/^﻿/, '').split(/[,;\t\r\n]+/)) {
    const entry = part.trim();
    if (entry.startsWith(SECTION)) {
      sections.push({ name: entry.slice(SECTION.length).trim() || null, symbols: [] });
      continue;
    }
    const { symbols } = sections.at(-1)!;
    for (const s of entry.toUpperCase().split(/\s+/)) {
      if (s && !symbols.includes(s)) {
        symbols.push(s);
      }
    }
  }
  return sections.filter((s) => s.symbols.length);
}

export function formatSymbolList(lists: { name: string; symbols: string[] }[]) {
  const one = lists.length === 1;
  return lists
    .filter((l) => l.symbols.length)
    .map((l) => [...(one ? [] : [`${SECTION}${l.name.replace(/[,;\s]+/g, ' ')}`]), ...l.symbols].join(','))
    .join('\n');
}

export async function resolveSymbols(entries: string[], lookup: SymbolLookup): Promise<ResolvedSymbols> {
  const wanted = [...new Set(entries)];
  const readings = new Map(wanted.map((entry) => [entry, read(entry)]));
  const parts = [...new Set([...readings.values()].flatMap((ids) => ids.flatMap((id) => spreadOf(id)?.legs ?? [id])))];
  const tickers = parts.filter((id) => parseSymbol(id).market === 'us').map((id) => parseSymbol(id).ticker);
  const pairs = [...new Set(parts.filter((id) => parseSymbol(id).market === 'crypto').map((id) => parseSymbol(id).ticker))];
  const stocks = tickers.length ? await lookup.stocks([...new Set(tickers)]) : null;
  const crypto = new Map(await Promise.all(pairs.map(async (pair) => [pair, await lookup.crypto(pair)] as const)));

  // The id as tickr lists it, null when there's no such symbol, undefined when its market couldn't be asked.
  const listed = (id: string): string | null | undefined => {
    const { market, ticker } = parseSymbol(id);
    if (market === 'us') {
      const exchange = stocks?.get(ticker);
      return stocks ? (exchange ? symbolId(exchange, ticker) : null) : undefined;
    }
    const known = market === 'crypto' ? crypto.get(ticker) : true;
    return known ? id : known === false ? null : undefined;
  };
  const whole = (id: string) => {
    const spread = spreadOf(id);
    if (!spread) {
      return listed(id);
    }
    const legs = spread.legs.map(listed);
    return legs.includes(null) ? null : legs.includes(undefined) ? undefined : spreadId({ ...spread, legs: legs as string[] });
  };

  const out: ResolvedSymbols = { ids: new Map(), unknown: [], unchecked: [] };
  for (const [entry, ids] of readings) {
    const answers = ids.map(whole);
    const found = answers.find((id) => id);
    // With its exchange named, a symbol is taken at its word while that market can't be asked.
    const trusted = ids.length === 1 && answers[0] === undefined && entry.includes(':') ? ids[0] : undefined;
    if (found || trusted) {
      out.ids.set(entry, (found ?? trusted)!);
    } else {
      (answers.includes(undefined) ? out.unchecked : out.unknown).push(entry);
    }
  }
  return out;
}

// What an entry may mean, likeliest first. A bare ticker is a stock before it's an index or a coin's pair.
function read(entry: string): string[] {
  const at = entry.startsWith(`${SPREAD_EXCHANGE}:`) ? SPREAD_EXCHANGE.length + 1 : 0;
  const id = resolvePineSymbol(entry.slice(at));
  if (!id) {
    return [];
  }
  if (isSpread(id) || entry.includes(':')) {
    const { market, ticker } = parseSymbol(id);
    return market === 'us' && !TICKER_PATTERN.test(ticker) ? [] : [id];
  }
  const pair = resolvePineSymbol(symbolId(CRYPTO_EXCHANGE, entry))!;
  return [
    ...(TICKER_PATTERN.test(entry) ? [symbolId('NASDAQ', entry)] : []),
    ...(parseSymbol(id).exchange === INDEX_EXCHANGE ? [id] : []),
    ...(/USD|BTC|ETH|BNB/.test(entry) ? [pair] : []),
  ];
}

const LOOKUP_BATCH = 500;

export function symbolLookup(searchCrypto: (pair: string) => Promise<SymbolInfo[]>): SymbolLookup {
  return {
    async stocks(tickers) {
      const found = new Map<string, string>();
      try {
        const status = (await (await fetch('/api/us/status')).json()) as StockStatus;
        if (!status.configured) {
          return null;
        }
        for (let i = 0; i < tickers.length; i += LOOKUP_BATCH) {
          const res = await fetch(`/api/us/assets?symbols=${encodeURIComponent(tickers.slice(i, i + LOOKUP_BATCH).join(','))}`);
          if (!res.ok) {
            return null;
          }
          for (const a of (await res.json()) as WireAsset[]) {
            found.set(a.s, a.x);
          }
        }
      } catch {
        return null;
      }
      return found;
    },
    crypto: (pair) =>
      searchCrypto(pair).then(
        (list) => list.some((s) => s.ticker === pair),
        () => null,
      ),
  };
}
