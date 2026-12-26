import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AlertEvent } from '../shared/alerts.ts';
import { parseQuiet, quietLeft } from '../shared/quiet.ts';
import { digest, QuietGate } from './quietHours.ts';

const night = { from: '22:00', to: '07:00', zone: 'Europe/Istanbul' };
const at = (clock: string) => Date.parse(`2026-12-26T${clock}:00+03:00`);
const event = (text: string): AlertEvent => ({ alertId: text, symbol: 'NASDAQ:AAPL', text, price: 1, time: 1 });
const tempDir = () => mkdtempSync(join(tmpdir(), 'tickr-quiet-'));

describe('quiet hours', () => {
  it('run over midnight in their own time zone', () => {
    expect(['21:59', '22:00', '02:00', '06:59', '07:00'].map((t) => quietLeft(night, at(t)))).toEqual([0, 540, 300, 1, 0]);
    expect(quietLeft({ ...night, from: '12:00', to: '13:00' }, at('12:15'))).toBe(45);
    expect(quietLeft(null, at('02:00'))).toBe(0);
  });

  it('refuse what they can’t use', () => {
    expect(parseQuiet(night)).toEqual(night);
    for (const bad of [null, {}, { ...night, from: '25:00' }, { ...night, to: '22:00' }, { ...night, zone: 'Nowhere/None' }]) {
      expect(parseQuiet(bad)).toBeNull();
    }
  });
});

describe('QuietGate', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('holds alerts and sends one summary when the quiet ends', async () => {
    vi.setSystemTime(at('06:30'));
    const sent: AlertEvent[] = [];
    const gate = new QuietGate(tempDir(), (e) => sent.push(e));
    expect(gate.hold(event('a'))).toBe(false);
    await gate.set(night);
    expect([gate.quiet, gate.hold(event('a')), gate.hold(event('b'))]).toEqual([true, true, true]);
    await vi.advanceTimersByTimeAsync(29 * 60_000);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toMatchObject([{ text: '2 alerts during quiet hours', message: 'a\nb' }]);
    expect(gate.hold(event('c'))).toBe(false);
  });

  it('sends what it held when it is turned off', async () => {
    vi.setSystemTime(at('23:00'));
    const sent: AlertEvent[] = [];
    const gate = new QuietGate(tempDir(), (e) => sent.push(e));
    await gate.set(night);
    gate.hold(event('a'));
    await gate.set(null);
    expect(sent).toEqual([event('a')]);
  });

  it('remembers held alerts over a restart', async () => {
    vi.setSystemTime(at('23:00'));
    const dir = tempDir();
    const first = new QuietGate(dir, () => {});
    await first.set(night);
    first.hold(event('a'));
    await first.set(night);
    first.close();
    vi.setSystemTime(at('23:00') + 9 * 3_600_000);
    const sent: AlertEvent[] = [];
    new QuietGate(dir, (e) => sent.push(e));
    expect(sent).toEqual([event('a')]);
  });

  it('counts the ones it doesn’t list', () => {
    const lines = digest(Array.from({ length: 20 }, (_, i) => event(`e${i}`))).message!.split('\n');
    expect([lines.length, lines[0], lines[15]]).toEqual([16, '5 earlier', 'e19']);
  });
});
