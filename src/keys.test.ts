import { describe, expect, it } from 'vitest';
import { parseSettingsChange } from '../shared/settings';
import { cacheKeys, drawingsKey, isBackedUp, isHeldByTabs, isSynced, KEYS, scopeOf } from './keys';

const keys = Object.values(KEYS);

describe('the key table', () => {
  it('names every key once', () => {
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('syncs only keys the server accepts', () => {
    for (const key of keys.filter(isSynced)) {
      expect(parseSettingsChange({ base: 0, set: { [key]: '' }, remove: [key] }), key).not.toBeNull();
    }
    expect(isSynced(KEYS.chart)).toBe(false);
    expect(isSynced(KEYS.portfolioCollapsed)).toBe(false);
    expect(isSynced(KEYS.alerts)).toBe(false);
    expect(isSynced(KEYS.settings)).toBe(true);
  });

  it('carries drawings and keys only another version knows as synced, and keeps anything else on the device', () => {
    expect(scopeOf(drawingsKey('BINANCE:BTCUSDT'))).toBe('synced');
    expect(scopeOf('tickr:from-the-future:v9')).toBe('synced');
    expect(scopeOf('tickr-from-the-future')).toBe('state');
    expect(scopeOf('other')).toBe('state');
  });

  it('backs up what was built and what the server owns, and holds in memory what the app reads once', () => {
    expect([KEYS.settings, KEYS.chart, KEYS.alertLog].map(isBackedUp)).toEqual([true, true, true]);
    expect([KEYS.syncState, KEYS.watchlistPrices].map(isBackedUp)).toEqual([false, false]);
    expect([KEYS.settings, KEYS.chart].map(isHeldByTabs)).toEqual([true, true]);
    expect([KEYS.alertLog, KEYS.syncState, KEYS.watchlistPrices].map(isHeldByTabs)).toEqual([false, false, false]);
  });

  it('lists exactly the caches', () => {
    expect(cacheKeys().sort()).toEqual(
      [KEYS.calendar, KEYS.watchlistPrices, KEYS.watchlistFundamentals, KEYS.stockCalendar, KEYS.splits, KEYS.portfolioHistory].sort(),
    );
  });
});
