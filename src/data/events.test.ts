import { describe, expect, it } from 'vitest';
import { marketEvents } from './events';
import { newYorkTime } from './sessions';

describe('company events', () => {
  it('describes earnings, dividends and splits, oldest first', () => {
    const events = marketEvents(
      { earnings: [{ t: Date.parse('2026-07-30T20:30:00Z'), quarter: { end: '2026-06-27', revenue: 94.04e9, netIncome: 23.4e9, eps: 1.57 } }] },
      {
        dividends: [{ d: '2026-08-11', a: 0.26, pay: '2026-08-14' }],
        splits: [
          { d: '2020-08-31', from: 1, to: 4 },
          { d: '2024-01-02', from: 10, to: 1 },
        ],
      },
    );
    expect(events.map((e) => e.kind)).toEqual(['split', 'split', 'earnings', 'dividend']);
    expect(events[0]).toEqual({ time: newYorkTime('2020-08-31', '09:30'), kind: 'split', lines: ['Split 4-for-1', 'Ex-date Aug 31, 2020'] });
    expect(events[1].lines[0]).toBe('Reverse split 1-for-10');
    expect(events[2].lines).toEqual([
      'Earnings reported Jul 30, 2026',
      'Quarter ending Jun 2026',
      'EPS $1.57',
      'Revenue $94.04B',
      'Net income $23.40B',
      'From SEC filings',
    ]);
    expect(events[3].lines).toEqual(['Dividend $0.26 per share', 'Ex-date Aug 11, 2026', 'Paid Aug 14, 2026']);
  });

  it('shows what it has when a source is missing', () => {
    expect(marketEvents(null, null)).toEqual([]);
    expect(marketEvents({ earnings: [{ t: 0, quarter: null }] }, null)[0].lines).toEqual(['Earnings reported Dec 31, 1969', 'From SEC filings']);
  });
});
