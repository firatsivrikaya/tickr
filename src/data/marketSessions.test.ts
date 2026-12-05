import { describe, expect, it } from 'vitest';
import { EQUITY_FUTURES_HOURS, FOREX_HOURS, FUTURES_HOURS, marketSessions, sessionDay, usStockHoliday, usStocksTrade } from './marketSessions';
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

  it('keeps an equity index’s cash session inside its futures one, closing it early on a short day', () => {
    const at = (date: string) => marketSessions(EQUITY_FUTURES_HOURS, newYorkTime(date, '12:00'), newYorkTime(date, '12:00')).find(
      (s) => s.open > newYorkTime(date, '00:00') && s.open < newYorkTime(date, '23:59'),
    )!;
    expect(at('2026-10-20')).toEqual({
      nightOpen: newYorkTime('2026-10-19', '18:00'),
      preOpen: newYorkTime('2026-10-19', '18:00'),
      open: newYorkTime('2026-10-20', '09:30'),
      close: newYorkTime('2026-10-20', '16:15'),
      postClose: newYorkTime('2026-10-20', '17:00'),
    });
    expect(at('2026-11-27')).toMatchObject({ close: newYorkTime('2026-11-27', '13:15'), postClose: newYorkTime('2026-11-27', '13:15') });
    expect(sessionDay(EQUITY_FUTURES_HOURS, newYorkTime('2026-10-19', '20:00'))).toBe(day('2026-10-20'));
    expect(sessionDay(EQUITY_FUTURES_HOURS, newYorkTime('2026-10-24', '12:00'))).toBeNaN();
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

describe('holidays', () => {
  const closeOn = (hours: typeof FUTURES_HOURS, date: string) =>
    marketSessions(hours, newYorkTime(date, '12:00'), newYorkTime(date, '12:00')).find((s) => s.close > newYorkTime(date, '00:00') && s.close <= newYorkTime(date, '23:59'))?.close;

  it('closes futures early on federal holidays and the day after Thanksgiving', () => {
    expect(closeOn(FUTURES_HOURS, '2026-11-26')).toBe(newYorkTime('2026-11-26', '13:00'));
    expect(closeOn(FUTURES_HOURS, '2026-11-27')).toBe(newYorkTime('2026-11-27', '13:15'));
    expect(closeOn(FUTURES_HOURS, '2026-01-19')).toBe(newYorkTime('2026-01-19', '13:00'));
    expect(closeOn(FUTURES_HOURS, '2026-07-03')).toBe(newYorkTime('2026-07-03', '13:00'));
    expect(closeOn(FUTURES_HOURS, '2026-12-24')).toBe(newYorkTime('2026-12-24', '13:15'));
    expect(closeOn(FUTURES_HOURS, '2026-11-25')).toBe(newYorkTime('2026-11-25', '17:00'));
  });

  it('has no futures session on New Year’s Day, Good Friday or Christmas', () => {
    for (const date of ['2026-01-01', '2026-04-03', '2026-12-25', '2027-03-26', '2022-12-26']) {
      expect(closeOn(FUTURES_HOURS, date), date).toBeUndefined();
    }
    expect(sessionDay(FUTURES_HOURS, newYorkTime('2026-12-25', '10:00'))).toBeNaN();
    expect(sessionDay(FUTURES_HOURS, newYorkTime('2026-11-26', '14:00'))).toBeNaN();
    expect(sessionDay(FUTURES_HOURS, newYorkTime('2026-11-26', '12:59'))).toBe(day('2026-11-26'));
  });

  it('stops forex for Christmas and New Year’s Day only', () => {
    expect(closeOn(FOREX_HOURS, '2026-12-25')).toBeUndefined();
    expect(closeOn(FOREX_HOURS, '2027-01-01')).toBeUndefined();
    expect(closeOn(FOREX_HOURS, '2026-11-26')).toBe(newYorkTime('2026-11-26', '17:00'));
  });
});

describe('usStocksTrade', () => {
  const trades = (date: string) => usStocksTrade(Date.parse(`${date}T00:00:00Z`));

  it('is closed on holidays and weekends', () => {
    for (const date of ['2019-04-19', '1998-07-03', '2001-01-01', '2019-11-28', '2026-10-31']) {
      expect(trades(date)).toBe(false);
    }
  });

  it('moves a weekend holiday, but never New Year\'s Day back into the old year', () => {
    expect(trades('2021-12-24')).toBe(false);
    expect(trades('2021-12-31')).toBe(true);
    expect(trades('2023-01-02')).toBe(false);
  });

  it('adds Martin Luther King Jr. Day from 1998 and Juneteenth from 2022', () => {
    expect(trades('1997-01-20')).toBe(true);
    expect(trades('1998-01-19')).toBe(false);
    expect(trades('2021-06-18')).toBe(true);
    expect(trades('2022-06-20')).toBe(false);
  });
});

describe('usStockHoliday', () => {
  it('is a New York weekday the exchanges skip', () => {
    expect(usStockHoliday(newYorkTime('2026-11-26', '12:00'))).toBe(true);
    expect(usStockHoliday(newYorkTime('2026-11-26', '23:00'))).toBe(true);
    expect(usStockHoliday(newYorkTime('2026-11-27', '12:00'))).toBe(false);
    expect(usStockHoliday(newYorkTime('2026-11-28', '12:00'))).toBe(false);
  });
});
