import { describe, expect, it } from 'vitest';
import { formatCrosshairTime, formatTimeTick, timeBucket } from './format';
import { NEW_YORK_ZONE, UTC_ZONE } from './timeZone';

const MIN = 60_000;
const DAY = 86_400_000;

describe('time zones', () => {
  it('follows New York across the spring daylight-saving switch', () => {
    // 8 Mar 2026: clocks jump from 02:00 EST to 03:00 EDT at 07:00 UTC.
    expect(formatCrosshairTime(Date.UTC(2026, 2, 8, 6, 59), MIN, NEW_YORK_ZONE)).toBe("Sun 8 Mar '26  01:59");
    expect(formatCrosshairTime(Date.UTC(2026, 2, 8, 7, 0), MIN, NEW_YORK_ZONE)).toBe("Sun 8 Mar '26  03:00");
  });

  it('follows New York across the autumn switch, where 01:30 happens twice', () => {
    // 1 Nov 2026: clocks fall back from 02:00 EDT to 01:00 EST at 06:00 UTC.
    expect(formatCrosshairTime(Date.UTC(2026, 10, 1, 5, 30), MIN, NEW_YORK_ZONE)).toBe("Sun 1 Nov '26  01:30");
    expect(formatCrosshairTime(Date.UTC(2026, 10, 1, 6, 30), MIN, NEW_YORK_ZONE)).toBe("Sun 1 Nov '26  01:30");
  });

  it('labels the axis in the chosen zone', () => {
    const open = Date.UTC(2026, 6, 17, 13, 30);
    expect(formatTimeTick(open, { ms: 30 * MIN }, NEW_YORK_ZONE)).toBe('09:30');
    expect(formatTimeTick(open, { ms: 30 * MIN }, UTC_ZONE)).toBe('13:30');
    expect(formatTimeTick(Date.UTC(2026, 6, 17, 4), { ms: 30 * MIN }, NEW_YORK_ZONE)).toBe('17 Jul');
    // A market that opens at 09:30 has no midnight bar: its first label of the day shows the date instead.
    expect(formatTimeTick(open, { ms: 30 * MIN }, NEW_YORK_ZONE, true)).toBe('17 Jul');
    expect(formatCrosshairTime(Date.UTC(2026, 6, 17, 4), DAY, NEW_YORK_ZONE)).toBe("Fri 17 Jul '26");
  });

  it('starts New York days at New York midnight', () => {
    const day = { ms: DAY };
    const lateOn16th = Date.UTC(2026, 6, 17, 3, 59);
    const midnight = Date.UTC(2026, 6, 17, 4, 0);
    const lateOn17th = Date.UTC(2026, 6, 18, 3, 59);
    expect(timeBucket(lateOn16th, day, NEW_YORK_ZONE)).not.toBe(timeBucket(midnight, day, NEW_YORK_ZONE));
    expect(timeBucket(midnight, day, NEW_YORK_ZONE)).toBe(timeBucket(lateOn17th, day, NEW_YORK_ZONE));
    expect(timeBucket(midnight, day, UTC_ZONE)).toBe(timeBucket(lateOn16th + 2 * MIN, day, UTC_ZONE));
  });

  it('buckets months in the zone without Date objects', () => {
    // 1 Jul 2026 00:30 UTC is still 30 June in New York.
    const t = Date.UTC(2026, 6, 1, 0, 30);
    expect(timeBucket(t, { months: 1 }, NEW_YORK_ZONE)).toBe(2026 * 12 + 5);
    expect(timeBucket(t, { months: 1 }, UTC_ZONE)).toBe(2026 * 12 + 6);
  });

  it('buckets months to the calendar across centuries and leap days', () => {
    const month = { months: 1 };
    for (let days = -800_000; days < 800_000; days += 977) {
      const d = new Date(days * DAY);
      expect(timeBucket(days * DAY, month, UTC_ZONE), String(days)).toBe(d.getUTCFullYear() * 12 + d.getUTCMonth());
    }
    expect(timeBucket(Date.UTC(2024, 1, 29, 23, 59), month, UTC_ZONE)).toBe(2024 * 12 + 1);
    expect(timeBucket(Date.UTC(2024, 2, 1), month, UTC_ZONE)).toBe(2024 * 12 + 2);
  });
});
