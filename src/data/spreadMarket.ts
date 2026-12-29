import { isTicks } from './intervals.ts';
import { spreadOf } from './spreadFormula.ts';
import { parseSymbol } from './symbols.ts';
import type { DataFeed, Interval } from './types.ts';

export type LegFeed = Pick<DataFeed, 'fetchCandles' | 'subscribeCandles'> & Partial<DataFeed>;

/** What a chart asks of a formula at once, before the code that works its prices out is loaded. */
export function spreadMarket(feed: () => LegFeed) {
  const ownLeg = (symbol: string) => {
    const legs = spreadOf(symbol)?.legs ?? [];
    return new Set(legs.map((leg) => parseSymbol(leg).market)).size === 1 ? legs[0] : null;
  };
  return {
    supportsInterval(symbol: string, interval: Interval) {
      const spread = spreadOf(symbol);
      return !!spread && !isTicks(interval) && spread.legs.every((leg) => feed().supportsInterval?.(leg, interval) ?? true);
    },
    exchangeZone(symbol: string) {
      const leg = ownLeg(symbol);
      return leg ? (feed().exchangeZone?.(leg) ?? 'utc') : 'utc';
    },
    sessions(symbol: string, from: number, to: number) {
      const leg = ownLeg(symbol);
      return (leg && feed().sessions?.(leg, from, to)) || Promise.resolve(null);
    },
  };
}
