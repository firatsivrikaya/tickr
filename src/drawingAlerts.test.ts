import { describe, expect, it } from 'vitest';
import { CONTINUOUS, alertTriggered, lineLevel, type Alert, type AlertLine } from './alerts';
import type { Drawing } from './chart/drawings';
import { alertTargets, followDrawings, targetOf } from './drawingAlerts';

const H = 3_600_000;
const line = (d: Drawing, part?: string): AlertLine => ({ ...targetOf(d, part)!.shape, label: 'x' });

describe('alerts on drawings', () => {
  it('offers a level for horizontal lines and rays', () => {
    const hline: Drawing = { id: 'a', kind: 'hline', price: 100 };
    expect(lineLevel(line(hline), 50 * H, CONTINUOUS)).toBe(100);
    const hray: Drawing = { id: 'b', kind: 'hray', time: 10 * H, price: 90 };
    expect(lineLevel(line(hray), 20 * H, CONTINUOUS)).toBe(90);
    expect(lineLevel(line(hray), 5 * H, CONTINUOUS)).toBeNaN();
  });

  it('reaches as far as the line does, whichever end is extended', () => {
    const trend = (ends?: ['plain' | 'arrow' | 'extend', 'plain' | 'arrow' | 'extend']): Drawing => ({ id: 't', kind: 'trend', t1: 10 * H, p1: 100, t2: 20 * H, p2: 200, style: { ends } });
    const at = (d: Drawing) => [0, 15, 30].map((h) => lineLevel(line(d), h * H, CONTINUOUS));
    expect(at(trend())).toEqual([NaN, 150, NaN]);
    expect(at(trend(['plain', 'extend']))).toEqual([NaN, 150, 300]);
    expect(at(trend(['extend', 'arrow']))).toEqual([0, 150, NaN]);
    expect(at(trend(['extend', 'extend']))).toEqual([0, 150, 300]);
  });

  it('offers a level once when two rows of a fib share its ratio', () => {
    const at = (value: number, color: string) => ({ value, color, on: true });
    const fib: Drawing = { id: 'f', kind: 'fib', t1: 0, p1: 200, t2: H, p2: 100, style: { fib: { levels: [at(0.5, '#ff0000'), at(0.5, '#00ff00'), at(1, '#ff0000')] } } };
    expect(alertTargets(fib).map((t) => t.label)).toEqual(['fib 0.5', 'fib 1']);
  });

  it('offers the levels shown on a fib extension', () => {
    const levels = [
      { value: 1, color: '#ff0000', on: true },
      { value: 2, color: '#ff0000', on: false },
      { value: 3, color: '#ff0000', on: true },
    ];
    const ext: Drawing = { id: 'e', kind: 'fibext', t1: 0, p1: 100, t2: H, p2: 110, t3: 2 * H, p3: 105, style: { fib: { levels } } };
    expect(alertTargets(ext).map((t) => [t.label, t.shape.p1])).toEqual([['fib extension 1', 115], ['fib extension 3', 135]]);
  });

  it('turns a rectangle into a zone that runs on to the right', () => {
    const rect: Drawing = { id: 'r', kind: 'rect', t1: 10 * H, p1: 120, t2: 0, p2: 100 };
    const zone = line(rect);
    expect(zone.offset).toBe(20);
    expect(lineLevel(zone, 100 * H, CONTINUOUS)).toBe(100);
    const alert: Alert = { id: 'z', symbol: 'BINANCE:BTCUSDT', condition: 'enterChannel', price: 0, repeat: false, active: true, created: 0, line: zone };
    expect(alertTriggered(alert, 130, 110, 100 * H, CONTINUOUS)).toBe(true);
    expect(alertTriggered(alert, 110, 115, 100 * H, CONTINUOUS)).toBe(false);
  });

  it('offers every fib level, and a position’s target, stop and entry', () => {
    const fib: Drawing = { id: 'f', kind: 'fib', t1: 0, p1: 200, t2: H, p2: 100 };
    expect(alertTargets(fib).map((t) => t.label)).toEqual(['fib 0', 'fib 0.236', 'fib 0.382', 'fib 0.5', 'fib 0.618', 'fib 0.786', 'fib 1']);
    expect(lineLevel(line(fib, 'fib:0.618'), 10 * H, CONTINUOUS)).toBeCloseTo(161.8);
    const own: Drawing = { ...fib, style: { fib: { levels: [{ value: 0.886, color: '#112233', on: true }, { value: 0.5, color: '#112233', on: false }] } } };
    expect(alertTargets(own).map((t) => t.label)).toEqual(['fib 0.886']);
    expect(lineLevel(line(own, 'fib:0.886'), 10 * H, CONTINUOUS)).toBeCloseTo(188.6);
    const long: Drawing = { id: 'l', kind: 'long', start: 0, end: H, entry: 100, stop: 95, target: 110 };
    expect(alertTargets(long).map((t) => t.part)).toEqual(['target', 'stop', 'entry']);
    expect(lineLevel(line(long, 'stop'), 5 * H, CONTINUOUS)).toBe(95);
  });

  it('follows a pitchfork’s median and skips drawings with no level', () => {
    const fork: Drawing = { id: 'p', kind: 'pitchfork', t1: 0, p1: 100, t2: 2 * H, p2: 120, t3: 2 * H, p3: 100 };
    expect(lineLevel(line(fork), 4 * H, CONTINUOUS)).toBe(120);
    expect(alertTargets({ id: 'e', kind: 'ellipse', t1: 0, p1: 1, t2: H, p2: 2 })).toEqual([]);
    expect(alertTargets({ id: 'v', kind: 'vline', time: 0 })).toEqual([]);
    expect(alertTargets({ id: 't', kind: 'trend', t1: 0, p1: 1, t2: H, p2: 2 })[0].label).toBe('trend line');
  });

  it('moves every condition that follows a drawing with it, and leaves the rest alone', () => {
    const ray = (price: number): Drawing => ({ id: 'h', kind: 'hray', time: 0, price });
    const level = { ...line(ray(90)), drawingId: 'h' };
    const plain: Alert = { id: 'a', symbol: 'BINANCE:BTCUSDT', condition: 'above', price: 50, repeat: false, active: true, created: 0 };
    const alerts: Alert[] = [plain, { ...plain, id: 'b', also: [{ condition: 'below', price: 120 }, { condition: 'cross', price: 90, line: level }] }];
    expect(followDrawings(alerts, plain.symbol, [ray(90)])).toBe(alerts);
    expect(followDrawings(alerts, 'BINANCE:ETHUSDT', [ray(95)])).toBe(alerts);
    const [first, second] = followDrawings(alerts, plain.symbol, [ray(95)]);
    expect(first).toBe(plain);
    expect(second.also![0]).toBe(alerts[1].also![0]);
    expect(second.also![1].line).toMatchObject({ p1: 95, p2: 95, drawingId: 'h' });
  });
});
