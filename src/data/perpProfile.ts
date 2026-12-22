import { indexHours } from './indices.ts';
import { UTC_CALENDAR } from './intervals.ts';
import type { FeedProfile } from './resample.ts';

// Hyperliquid's weekly and monthly candles start on arbitrary dates and its 3-day ones on dates we can't rely on,
// so those are built from days. It keeps only the latest 5,000 candles per interval.
export const PERP_PROFILE: FeedProfile = {
  natives: ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '8h', '12h', '1d'],
  calendar: UTC_CALENDAR,
  zone: 'utc',
  hours: indexHours,
  // One request for all of them costs about half the rate limit of five smaller ones.
  page: 5000,
};
