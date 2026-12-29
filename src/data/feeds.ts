import { TIMEFRAMES } from '../../shared/stocks';
import { BINANCE_INTERVALS, BinanceFeed } from './binance';
import { CompositeFeed } from './composite';
import { binanceWithBackup } from './cryptoFeed';
import { DeferredFeed } from './deferredFeed';
import { FredFeed } from './fred';
import { perpIndexFeed } from './indexClient';
import { PERP_PROFILE } from './perpProfile';
import { IndexFeed } from './indexFeed';
import { NEW_YORK_CALENDAR, UTC_CALENDAR } from './intervals';
import { okxInstrument } from './okxInstrument';
import { ResamplingFeed, type FeedProfile } from './resample';
import { spreadMarket } from './spreadMarket';
import { dividendAdjusted, StocksFeed } from './stocks';

export function createFeeds() {
  const binance = new BinanceFeed();
  const okx = new DeferredFeed(async () => new (await import('./okx')).OkxFeed());
  const crypto = binanceWithBackup(binance, Object.assign(okx, { covers: (symbol: string) => okxInstrument(symbol) !== null }));
  const stocks = new StocksFeed();
  const profile: FeedProfile = {
    natives: Object.keys(TIMEFRAMES),
    calendar: NEW_YORK_CALENDAR,
    zone: 'new-york',
    liveAnyInterval: true,
    page: 5000,
  };
  const us = new ResamplingFeed(stocks, profile);
  const spreads = async () => new (await import('./spread')).SpreadFeed(() => feed);
  const feed: CompositeFeed = new CompositeFeed({
    crypto: new ResamplingFeed(crypto, { natives: BINANCE_INTERVALS, calendar: UTC_CALENDAR, zone: 'utc' }),
    us,
    index: new IndexFeed(
      new ResamplingFeed(perpIndexFeed(), PERP_PROFILE),
      us,
      new ResamplingFeed(new FredFeed(), {
        natives: ['1d'],
        calendar: UTC_CALENDAR,
        zone: 'utc',
      }),
    ),
    spread: Object.assign(new DeferredFeed(spreads), spreadMarket(() => feed), {
      searchSymbols: async (query: string) => (/[-+*/()]/.test(query) ? (await spreads()).searchSymbols(query) : []),
    }),
  }, { crypto: binance, us: stocks }, { us: new ResamplingFeed(dividendAdjusted(stocks), profile) }, {
    crypto: new DeferredFeed(async () => new (await import('./binanceTicks')).TickFeed((symbol) => binance.trades(symbol))),
  });
  return { feed, stocks, crypto };
}
