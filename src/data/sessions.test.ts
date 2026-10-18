import { describe, expect, it } from 'vitest';
import { newYorkDay, newYorkDayStart, newYorkMonthStart, newYorkOffset, newYorkWeekStart } from './sessions';

const utc = (s: string) => Date.parse(s);

describe('New York sessions', () => {
  it('switches offset at the US DST boundaries', () => {
    expect(newYorkOffset(utc('2026-03-08T06:59:00Z'))).toBe(-5 * 3_600_000);
    expect(newYorkOffset(utc('2026-03-08T07:00:00Z'))).toBe(-4 * 3_600_000);
    expect(newYorkOffset(utc('2026-11-01T05:59:00Z'))).toBe(-4 * 3_600_000);
    expect(newYorkOffset(utc('2026-11-01T06:00:00Z'))).toBe(-5 * 3_600_000);
  });

  it('finds local midnight, including on DST change days', () => {
    expect(newYorkDayStart(utc('2026-03-08T15:00:00Z'))).toBe(utc('2026-03-08T05:00:00Z'));
    expect(newYorkDayStart(utc('2026-03-09T15:00:00Z'))).toBe(utc('2026-03-09T04:00:00Z'));
    expect(newYorkDayStart(utc('2026-11-01T15:00:00Z'))).toBe(utc('2026-11-01T04:00:00Z'));
    expect(newYorkDayStart(utc('2026-11-02T15:00:00Z'))).toBe(utc('2026-11-02T05:00:00Z'));
  });

  it('treats late evening New York time as the same trading day', () => {
    expect(newYorkDay(utc('2026-10-17T03:30:00Z'))).toBe(newYorkDay(utc('2026-10-16T14:00:00Z')));
  });

  it('starts weeks on Monday and months on the 1st', () => {
    expect(newYorkWeekStart(utc('2026-10-18T15:00:00Z'))).toBe(utc('2026-10-12T04:00:00Z'));
    expect(newYorkWeekStart(utc('2026-10-19T15:00:00Z'))).toBe(utc('2026-10-19T04:00:00Z'));
    expect(newYorkMonthStart(utc('2026-10-18T15:00:00Z'))).toBe(utc('2026-10-01T04:00:00Z'));
    expect(newYorkMonthStart(utc('2026-12-01T03:00:00Z'))).toBe(utc('2026-11-01T04:00:00Z'));
  });
});
