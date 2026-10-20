import { TIMEFRAMES } from '../../shared/stocks';
import { BINANCE_INTERVALS, BinanceFeed } from './binance';
import { CompositeFeed } from './composite';
import { DeferredFeed } from './deferredFeed';
import { PERP_PROFILE } from './perpProfile';
import { IndexFeed } from './indexFeed';
import { NEW_YORK_CALENDAR, UTC_CALENDAR } from './intervals';
import { ResamplingFeed } from './resample';
import { LazySpreadFeed } from './lazySpread';
import { StocksFeed } from './stocks';

export function createFeeds() {
  const stocks = new StocksFeed();
  const us = new ResamplingFeed(stocks, {
    natives: Object.keys(TIMEFRAMES),
    calendar: NEW_YORK_CALENDAR,
    zone: 'new-york',
    liveAnyInterval: true,
    page: 5000,
  });
  const feed: CompositeFeed = new CompositeFeed({
    crypto: new ResamplingFeed(new BinanceFeed(), { natives: BINANCE_INTERVALS, calendar: UTC_CALENDAR, zone: 'utc' }),
    us,
    index: new IndexFeed(
      new ResamplingFeed(new DeferredFeed(() => import('./indexClient').then((m) => m.perpIndexFeed())), PERP_PROFILE),
      us,
      new ResamplingFeed(new DeferredFeed(() => import('./fred').then((m) => new m.FredFeed())), {
        natives: ['1d'],
        calendar: UTC_CALENDAR,
        zone: 'utc',
      }),
    ),
    spread: new LazySpreadFeed(() => feed),
  });
  return { feed, stocks };
}
