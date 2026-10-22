import { describe, expect, it } from 'vitest';
import { utcDay } from '../data/sessions';
import { formatTime, fromWallClock, inSession, parseDate, wallClock, zoneOffset } from './zones.ts';
import { closes, run, script } from './testkit.ts';

const NY = 'America/New_York';
const at = (iso: string) => Date.parse(iso);

describe('time zones', () => {
  it('reads offsets from fixed and named zones, through daylight saving', () => {
    expect(zoneOffset(at('2026-01-15T12:00:00Z'), 'UTC+3')).toBe(3 * 3_600_000);
    expect(zoneOffset(at('2026-01-15T12:00:00Z'), 'GMT-05:30')).toBe(-5.5 * 3_600_000);
    expect(zoneOffset(at('2026-01-15T12:00:00Z'), NY)).toBe(-5 * 3_600_000);
    expect(zoneOffset(at('2026-07-15T12:00:00Z'), NY)).toBe(-4 * 3_600_000);
    expect(zoneOffset(at('2026-07-15T12:00:00Z'), 'Not/AZone')).toBe(0);
    expect(wallClock(at('2026-07-15T13:30:00Z'), NY).getUTCHours()).toBe(9);
    expect(fromWallClock(Date.UTC(2026, 6, 15, 9, 30), NY)).toBe(at('2026-07-15T13:30:00Z'));
  });

  it('reads a date string without a zone as UTC, whatever the computer is set to', () => {
    expect(parseDate('2024-01-01T00:00:00')).toBe(at('2024-01-01T00:00:00Z'));
    expect(parseDate('2024-01-01')).toBe(at('2024-01-01T00:00:00Z'));
    expect(parseDate('20 Feb 2020 15:30 +0200')).toBe(at('2020-02-20T13:30:00Z'));
    expect(parseDate('Feb 20 2020 15:30')).toBe(at('2020-02-20T15:30:00Z'));
  });

  it('formats times with Java date patterns on the zone\'s clock', () => {
    const t = at('2026-10-19T13:05:09Z');
    expect(formatTime(t, "yyyy-MM-dd'T'HH:mm:ssZ", NY)).toBe('2026-10-19T09:05:09-0400');
    expect(formatTime(t, 'EEE dd MMM yy, hh:mm a', 'UTC')).toBe('Mon 19 Oct 26, 01:05 PM');
    expect(formatTime(t, "EEEE MMMM d 'at' H", 'UTC+3')).toBe('Monday October 19 at 16');
  });

  it('matches sessions on the wall clock, overnight and by day', () => {
    const monday = (hhmm: string) => at(`2026-10-19T${hhmm}:00Z`);
    expect(inSession(monday('13:30'), '0930-1600', NY)).toBe(true);
    expect(inSession(monday('20:00'), '0930-1600', NY)).toBe(false);
    expect(inSession(monday('23:00'), '1700-0900', 'UTC')).toBe(true);
    expect(inSession(monday('08:00'), '1700-0900:1', 'UTC')).toBe(true);
    expect(inSession(monday('08:00'), '1700-0900:2', 'UTC')).toBe(false);
    expect(inSession(monday('13:00'), '0800-1200,1300-1700', 'UTC')).toBe(true);
    expect(inSession(monday('12:30'), '0800-1200,1300-1700', 'UTC')).toBe(false);
    expect(inSession(monday('03:00'), '24x7', 'UTC')).toBe(true);
    expect(inSession(at('2026-10-18T13:30:00Z'), '0930-1600:23456', NY)).toBe(false);
  });
});

describe('Pine dates', () => {
  const V6 = '//@version=6\nindicator("t")\n';
  const hours = (start: string, n: number) =>
    closes(Array.from({ length: n }, () => 1)).map((c, i) => ({ ...c, time: at(start) + i * 3_600_000 }));
  const nyCtx = { intervalMs: 3_600_000, sessionOf: utcDay, zone: 'new-york' as const };

  it('gives na outside a session and the bar time inside it', () => {
    const def = script(`${V6}plot(na(time(timeframe.period, "0930-1600", "America/New_York")) ? 0 : 1)`).def('s');
    expect(run(def, hours('2026-10-19T12:00:00Z', 6)).series[0].values).toEqual([0, 0, 1, 1, 1, 1]);
    const prev = script(`${V6}plot(na(time(timeframe.period, "0930-1600", "America/New_York", bars_back = 1)) ? 0 : 1)`).def('p');
    expect(run(prev, hours('2026-10-19T12:00:00Z', 6)).series[0].values).toEqual([0, 0, 0, 1, 1, 1]);
  });

  it("reads dates on the exchange's clock unless told another zone", () => {
    const def = script(`${V6}plot(hour(time))\nplot(hour(time, "UTC"))\nplot(syminfo.timezone == "America/New_York" ? 1 : 0)`).def('h');
    const [ny, utc, named] = run(def, hours('2026-10-19T13:00:00Z', 1), undefined, nyCtx).series.map((s) => s.values[0]);
    expect([ny, utc, named]).toEqual([9, 13, 1]);
    const ts = script(`${V6}plot(timestamp(2026, 10, 19, 9, 30))\nplot(timestamp("UTC", 2026, 10, 19, 9, 30))`).def('t');
    const [exchange, given] = run(ts, hours('2026-10-19T13:00:00Z', 1), undefined, nyCtx).series.map((s) => s.values[0]);
    expect(exchange).toBe(at('2026-10-19T13:30:00Z'));
    expect(given).toBe(at('2026-10-19T09:30:00Z'));
  });

  it('names a timeframe from seconds', () => {
    const def = script(`${V6}plot(timeframe.from_seconds(3600) == "60" and timeframe.from_seconds(86400) == "1D" and str.format_time(0, "yyyy", "UTC") == "1970" ? 1 : 0)`).def('f');
    expect(run(def, hours('2026-10-19T13:00:00Z', 1)).series[0].values[0]).toBe(1);
  });

  it('takes a date string as a constant input default', () => {
    const def = script(`${V6}start = input.time(timestamp("2024-01-01T00:00:00"), "Start")\nplot(start)`).def('i');
    expect(run(def, hours('2026-10-19T13:00:00Z', 1)).series[0].values[0]).toBe(at('2024-01-01T00:00:00Z'));
  });
});
