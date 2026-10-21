import { describe, expect, it } from 'vitest';
import { FOREX_HOURS, FUTURES_HOURS, marketSessions, sessionDay } from './marketSessions';
import { newYorkTime } from './sessions';

const day = (date: string) => Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 86_400_000;

describe('marketSessions', () => {
  it('opens on Sunday evening in New York and closes each afternoon until Friday', () => {
    const sessions = marketSessions(FUTURES_HOURS, newYorkTime('2026-10-17', '12:00'), newYorkTime('2026-10-24', '12:00'));
    const week = sessions.filter((s) => s.close > newYorkTime('2026-10-18', '00:00') && s.open < newYorkTime('2026-10-24', '00:00'));
    expect(week.map((s) => [s.open, s.close])).toEqual(
      ['19', '20', '21', '22', '23'].map((d) => [newYorkTime(`2026-10-${+d - 1}`, '18:00'), newYorkTime(`2026-10-${d}`, '17:00')]),
    );
  });

  it('follows New York across the change of clocks', () => {
    const [monday] = marketSessions(FUTURES_HOURS, newYorkTime('2026-11-02', '12:00'), newYorkTime('2026-11-02', '12:00')).filter(
      (s) => s.close === newYorkTime('2026-11-02', '17:00'),
    );
    expect(monday.open).toBe(Date.UTC(2026, 10, 1, 23));
    expect(monday.close).toBe(Date.UTC(2026, 10, 2, 22));
  });
});

describe('sessionDay', () => {
  it('dates a session by the day it closes on and is NaN while the market is closed', () => {
    expect(sessionDay(FUTURES_HOURS, newYorkTime('2026-10-19', '18:30'))).toBe(day('2026-10-20'));
    expect(sessionDay(FUTURES_HOURS, newYorkTime('2026-10-20', '16:59'))).toBe(day('2026-10-20'));
    expect(sessionDay(FUTURES_HOURS, newYorkTime('2026-10-20', '17:30'))).toBeNaN();
    expect(sessionDay(FUTURES_HOURS, newYorkTime('2026-10-18', '12:00'))).toBeNaN();
    expect(sessionDay(FUTURES_HOURS, newYorkTime('2026-10-23', '17:00'))).toBeNaN();
    expect(sessionDay(FOREX_HOURS, newYorkTime('2026-10-20', '17:00'))).toBe(day('2026-10-21'));
  });
});
