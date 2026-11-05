import { TIMEFRAMES } from '../../shared/stocks';
import { BINANCE_INTERVALS, BinanceFeed } from './binance';
import { CompositeFeed } from './composite';
import { binanceWithBackup } from './cryptoFeed';
import { FredFeed } from './fred';
import { perpIndexFeed } from './indexClient';
import { PERP_PROFILE } from './perpProfile';
import { IndexFeed } from './indexFeed';
import { NEW_YORK_CALENDAR, UTC_CALENDAR } from './intervals';
import { ResamplingFeed } from './resample';
import { SpreadFeed } from './spread';
import { StocksFeed } from './stocks';

export function createFeeds() {
  const binance = new BinanceFeed();
  const crypto = binanceWithBackup(binance);
  const stocks = new StocksFeed();
  const us = new ResamplingFeed(stocks, {
    natives: Object.keys(TIMEFRAMES),
    calendar: NEW_YORK_CALENDAR,
    zone: 'new-york',
    liveAnyInterval: true,
    page: 5000,
  });
  const feed: CompositeFeed = new CompositeFeed({
    crypto: new ResamplingFeed(crypto, { natives: BINANCE_INTERVALS, calendar: UTC_CALENDAR, zone: 'utc' }),
    us,
    index: new IndexFeed(
      new ResamplingFeed(perpIndexFeed(), PERP_PROFILE),
      us,
      new ResamplingFeed(new FredFeed(), {
        natives: ['1m', '1d'],
        calendar: UTC_CALENDAR,
        zone: 'utc',
      }),
    ),
    spread: new SpreadFeed(() => feed),
  }, { crypto: binance, us: stocks });
  return { feed, stocks, crypto };
}
