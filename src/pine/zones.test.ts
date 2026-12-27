import { describe, expect, it } from 'vitest';
import { newYorkDay, newYorkTime, utcDay } from '../data/sessions';
import { formatTime, fromWallClock, inSession, parseDate, wallClock, zoneOffset } from './zones.ts';
import { closes, errorsOf, run, script } from './testkit.ts';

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

  it('changes offset at the very hour the clocks change', () => {
    const hours = (iso: string) => [zoneOffset(at(iso) - 1, NY), zoneOffset(at(iso), NY)].map((o) => o / 3_600_000);
    expect(hours('2026-03-08T07:00:00Z')).toEqual([-5, -4]);
    expect(hours('2026-11-01T06:00:00Z')).toEqual([-4, -5]);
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

describe('Pine sessions', () => {
  const HALF_HOUR = 1_800_000;
  const SESSION = `//@version=6
indicator("s")
plot(session.isfirstbar ? 1 : 0)
plot(session.isfirstbar_regular ? 1 : 0)
plot(session.islastbar ? 1 : 0)
plot(session.islastbar_regular ? 1 : 0)
plot(session.ispremarket ? 1 : session.ismarket ? 2 : session.ispostmarket ? 3 : 0)`;
  const bars = (times: number[]) => times.map((time) => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 }));
  const day = (date: string, from: string, count: number) =>
    Array.from({ length: count }, (_, i) => newYorkTime(date, from) + i * HALF_HOUR);
  const flagged = (values: number[]) => values.flatMap((v, i) => (v === 1 ? [i] : []));
  const runOn = (times: number[], regularHours: boolean) =>
    run(script(SESSION).def('s'), bars(times), undefined, {
      intervalMs: HALF_HOUR,
      sessionOf: newYorkDay,
      zone: 'new-york',
      regularHours,
    }).series.map((s) => s.values);

  it('marks a US stock’s first and last bars of the day and of regular hours, with extended hours shown', () => {
    const extended = [...day('2026-10-15', '04:00', 32), ...day('2026-10-16', '04:00', 32)];
    const [first, firstRegular, last, lastRegular, part] = runOn(extended, false);
    expect(flagged(first)).toEqual([0, 32]);
    expect(flagged(firstRegular)).toEqual([11, 43]);
    expect(flagged(last)).toEqual([31, 63]);
    expect(flagged(lastRegular)).toEqual([23, 55]);
    expect(part.slice(0, 32)).toEqual([...Array(11).fill(1), ...Array(13).fill(2), ...Array(8).fill(3)]);
  });

  it('runs a regular-hours chart’s session from the open to the close', () => {
    const regular = [...day('2026-10-15', '09:30', 13), ...day('2026-10-16', '09:30', 13)];
    const [first, firstRegular, last, lastRegular] = runOn(regular, true);
    expect(flagged(first)).toEqual([0, 13]);
    expect(flagged(firstRegular)).toEqual([0, 13]);
    expect(flagged(last)).toEqual([12, 25]);
    expect(flagged(lastRegular)).toEqual([12, 25]);
  });

  it('runs a round-the-clock market’s session from midnight to midnight UTC', () => {
    const times = Array.from({ length: 96 }, (_, i) => Date.UTC(2026, 9, 15) + i * HALF_HOUR);
    const crypto = { intervalMs: HALF_HOUR, sessionOf: utcDay };
    const [first, , last, , part] = run(script(SESSION).def('s'), bars(times), undefined, crypto).series.map(
      (s) => s.values,
    );
    expect(flagged(first)).toEqual([0, 48]);
    expect(flagged(last)).toEqual([47, 95]);
    expect(new Set(part)).toEqual(new Set([2]));
  });

  it('refuses a session value Pine doesn’t have', () => {
    const errors = errorsOf('//@version=6\nindicator("s")\nplot(session.isfirst ? 1 : 0)');
    expect(errors[0]?.message).toMatch(/Unknown built-in 'session.isfirst'/);
  });
});
