import { TIMEFRAMES } from '../../shared/stocks';
import { BINANCE_INTERVALS, BinanceFeed } from './binance';
import { CompositeFeed } from './composite';
import { NEW_YORK_CALENDAR, UTC_CALENDAR } from './intervals';
import { ResamplingFeed } from './resample';
import { StocksFeed } from './stocks';

export function createFeeds() {
  const stocks = new StocksFeed();
  const feed = new CompositeFeed({
    crypto: new ResamplingFeed(new BinanceFeed(), { natives: BINANCE_INTERVALS, calendar: UTC_CALENDAR, zone: 'utc' }),
    us: new ResamplingFeed(stocks, {
      natives: Object.keys(TIMEFRAMES),
      calendar: NEW_YORK_CALENDAR,
      zone: 'new-york',
      liveAnyInterval: true,
    }),
  });
  return { feed, stocks };
}
