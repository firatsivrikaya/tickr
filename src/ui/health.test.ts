import { describe, expect, it } from 'vitest';
import type { Health } from '../../shared/health';
import { healthSections, since } from './health';

const NOW = Date.UTC(2026, 10, 30, 12);
const health = (over: Partial<Health> = {}): Health => ({
  now: NOW,
  started: NOW - 3 * 3_600_000,
  alerts: [],
  alpaca: null,
  rates: [],
  writes: { failed: 0, last: null },
  ...over,
});
const rows = (h: Health, title: string) => healthSections(h).find((s) => s.title.startsWith(title))!.rows;

describe('server health', () => {
  it('says how long ago in the largest unit that fits', () => {
    expect(since(NOW - 4_000, NOW)).toBe('4s ago');
    expect(since(NOW - 5 * 60_000, NOW)).toBe('5m ago');
    expect(since(NOW - 7 * 3_600_000, NOW)).toBe('7h ago');
  });

  it('lists each alert with when it was last checked', () => {
    const h = health({
      alerts: [
        { id: 'a', kind: 'price', subject: 'NASDAQ:AAPL', checked: NOW - 2_000 },
        { id: 'b', kind: 'watchlist', subject: 'US stocks', checked: null },
      ],
    });
    expect(rows(h, 'Alerts')).toEqual([
      { label: 'AAPL · price', value: 'checked 2s ago' },
      { label: 'US stocks · watchlist', value: 'not checked yet' },
    ]);
  });

  it('marks refused Alpaca calls and failed writes as bad, and nothing else', () => {
    const quiet = health({ alpaca: { lastMinute: 12, limit: 200, refused: 0 } });
    expect(healthSections(quiet).flatMap((s) => s.rows).some((r) => r.bad)).toBe(false);
    const h = health({
      alpaca: { lastMinute: 200, limit: 200, refused: 3 },
      writes: { failed: 2, last: { file: 'data/alerts.json', at: NOW - 60_000, error: 'ENOSPC' } },
    });
    expect(rows(h, 'US stocks')[1]).toEqual({ label: 'Refused, last 10 minutes', value: '3', bad: true });
    expect(rows(h, 'Disk')).toEqual([
      { label: 'Failed writes', value: '2', bad: true },
      { label: 'data/alerts.json', value: 'ENOSPC (1m ago)', bad: true },
    ]);
  });
});
