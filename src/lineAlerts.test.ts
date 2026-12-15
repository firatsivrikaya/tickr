import { describe, expect, it, vi } from 'vitest';
import {
  AlertEngine,
  CONTINUOUS,
  TradingClocks,
  alertTriggered,
  describeAlert,
  isAlert,
  lineLevel,
  sessionClock,
  type Alert,
  type AlertLine,
} from './alerts';

const H = 3_600_000;
const line = (over: Partial<AlertLine> = {}): AlertLine => ({ t1: 0, p1: 100, t2: 10 * H, p2: 110, reach: 'segment', label: 'trend line', ...over });
const alert = (over: Partial<Alert> = {}): Alert => ({
  id: 'a',
  symbol: 'NASDAQ:AAPL',
  condition: 'cross',
  price: 100,
  repeat: false,
  active: true,
  created: 0,
  line: line(),
  ...over,
});

describe('lineLevel', () => {
  it('interpolates between the points and respects how far the line reaches', () => {
    expect(lineLevel(line(), 5 * H, CONTINUOUS)).toBe(105);
    expect(lineLevel(line(), 12 * H, CONTINUOUS)).toBeNaN();
    expect(lineLevel(line({ reach: 'ray' }), 12 * H, CONTINUOUS)).toBe(112);
    expect(lineLevel(line({ reach: 'ray' }), -H, CONTINUOUS)).toBeNaN();
    expect(lineLevel(line({ reach: 'extended' }), -H, CONTINUOUS)).toBe(99);
  });

  it('is straight in log price on log charts', () => {
    // Halfway between 100 and 400 in log space is 200.
    expect(lineLevel(line({ p2: 400, log: true }), 5 * H, CONTINUOUS)).toBeCloseTo(200, 9);
  });

  it('shifts to the parallel line of a channel', () => {
    expect(lineLevel(line({ offset: -4 }), 5 * H, CONTINUOUS, -4)).toBe(101);
  });
});

describe('sessionClock', () => {
  const sessions = [
    { start: 0, end: 2 * H },
    { start: 22 * H, end: 24 * H },
  ];

  it('counts only time inside sessions, so a line keeps its on-screen slope overnight', () => {
    const clock = sessionClock(sessions, false);
    expect(clock.elapsed(H, 23 * H)).toBe(2 * H);
    expect(clock.elapsed(2 * H, 22 * H)).toBe(0);
    // A line from the first open (100) to the first close (110) rises 5 per trading hour: 115 an hour into day two.
    expect(lineLevel(line({ t2: 2 * H, reach: 'ray' }), 23 * H, clock)).toBe(115);
  });

  it('counts whole sessions for daily bars', () => {
    expect(sessionClock(sessions, true).elapsed(0, 22 * H)).toBe(1);
  });

  it('falls back to wall time outside the calendar', () => {
    expect(sessionClock(sessions, false).elapsed(24 * H, 25 * H)).toBe(H);
  });
});

describe('line alert conditions', () => {
  it('fires on crossing the line level at the moment of the price', () => {
    expect(alertTriggered(alert(), 104, 106, 5 * H, CONTINUOUS)).toBe(true);
    expect(alertTriggered(alert({ condition: 'crossDown' }), 104, 106, 5 * H, CONTINUOUS)).toBe(false);
  });

  it('enters and exits a channel', () => {
    const channel = alert({ condition: 'exitChannel', line: line({ offset: -4 }) });
    // At 5h the channel spans 101–105.
    expect(alertTriggered(channel, 103, 106, 5 * H, CONTINUOUS)).toBe(true);
    expect(alertTriggered(channel, 103, 104, 5 * H, CONTINUOUS)).toBe(false);
    expect(alertTriggered({ ...channel, condition: 'enterChannel' }, 99, 102, 5 * H, CONTINUOUS)).toBe(true);
  });

  it('describes line and channel alerts', () => {
    expect(describeAlert(alert(), 'AAPL', '105.00')).toBe('AAPL crossing trend line (105.00)');
    expect(describeAlert(alert({ condition: 'exitChannel', line: line({ offset: 2, label: 'channel' }) }), 'AAPL', '1')).toBe(
      'AAPL exiting channel',
    );
  });

  it('validates line alerts', () => {
    expect(isAlert(alert())).toBe(true);
    expect(isAlert(alert({ condition: 'exitChannel' }))).toBe(false);
    expect(isAlert(alert({ line: { ...line(), reach: 'sideways' as never } }))).toBe(false);
    expect(isAlert(alert({ line: line({ label: '<script>' }) }))).toBe(false);
  });
});

describe('TradingClocks', () => {
  it('waits for the calendar, then measures line alerts on it', async () => {
    const load = vi.fn(async () => [{ nightOpen: 0, preOpen: 0, open: H, close: 2 * H, postClose: 3 * H }]);
    const clocks = new TradingClocks(load);
    const a = alert({ line: line({ hours: 'regular' }) });
    expect(clocks.clockFor(a.symbol, a.line!, 0)).toBeNull();
    await vi.waitFor(() => expect(clocks.clockFor(a.symbol, a.line!, 0)).not.toBeNull());
    // Regular hours only: the 1h–2h window, then wall time past the calendar's end.
    expect(clocks.clockFor(a.symbol, a.line!, 0)!.elapsed(H, 2 * H)).toBe(H);
    expect(clocks.clockFor(a.symbol, a.line!, 0)!.elapsed(H, 3 * H)).toBe(2 * H);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('uses wall time for markets without sessions', async () => {
    const clocks = new TradingClocks(async () => null);
    const a = alert({ symbol: 'BINANCE:BTCUSDT' });
    clocks.clockFor(a.symbol, a.line!, 0);
    await vi.waitFor(() => expect(clocks.clockFor(a.symbol, a.line!, 0)).toBe(CONTINUOUS));
  });

  it('lets the engine skip line alerts until their clock is ready', () => {
    const fired = vi.fn();
    const engine = new AlertEngine(fired);
    engine.check([alert()], 'NASDAQ:AAPL', 104, 5 * H, () => null);
    engine.check([alert()], 'NASDAQ:AAPL', 106, 5 * H, () => null);
    expect(fired).not.toHaveBeenCalled();
    engine.check([alert()], 'NASDAQ:AAPL', 104, 5 * H);
    expect(fired).toHaveBeenCalledWith(expect.objectContaining({ id: 'a' }), 104, 5 * H, 105);
  });
});
