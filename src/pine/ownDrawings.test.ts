import { describe, expect, it } from 'vitest';
import btc from '../indicators/fixtures/btcusdt-1h.json';
import { fixtureCandles } from '../indicators/fixtures/candles';
import type { Candle } from '../data/types';
import { StudyRunner } from '../indicators/runner.ts';
import { defaultParams, type Params } from '../indicators/registry.ts';
import { OWN_SCRIPTS } from './own.ts';
import { ctx, script } from './testkit';

const candles = fixtureCandles(btc);
const DAY = 86_400_000;

function drawn(id: string, bars: Candle[] = candles, params: Params = {}) {
  const def = script(OWN_SCRIPTS.find((s) => s.id === id)!.source).def(id);
  const runner = new StudyRunner(def, { ...defaultParams(def), ...params }, ctx);
  runner.reset(bars);
  const { lines, boxes, labels } = runner.drawings!;
  return { lines: lines.map((l) => l.shape), boxes: boxes.map((b) => b.shape), labels: labels.map((l) => l.shape) };
}

const bar = (time: number, low: number, high: number): Candle => ({ time, open: low, high, low, close: high, volume: 1 });

describe('tickr’s own indicators that draw', () => {
  it('fits the regression channel by least squares, two deviations either side', () => {
    const { lines, labels } = drawn('regression-channel');
    const last = candles.slice(-100).map((c) => c.close);
    const mx = 49.5;
    const my = last.reduce((a, b) => a + b) / 100;
    const slope = last.reduce((s, y, x) => s + (x - mx) * (y - my), 0) / last.reduce((s, _, x) => s + (x - mx) ** 2, 0);
    const at = (x: number) => my + slope * (x - mx);
    const away = 2 * Math.sqrt(last.reduce((s, y, x) => s + (y - at(x)) ** 2, 0) / 100);
    expect(lines).toHaveLength(3);
    [0, away, -away].forEach((shift, k) => {
      expect(lines[k].x1).toBe(candles.length - 100);
      expect(lines[k].y1).toBeCloseTo(at(0) + shift, 6);
      expect(lines[k].y2).toBeCloseTo(at(99) + shift, 6);
    });
    const spread = Math.sqrt(last.reduce((s, _, x) => s + (x - mx) ** 2, 0) * last.reduce((s, y) => s + (y - my) ** 2, 0));
    const fit = last.reduce((s, y, x) => s + (x - mx) * (y - my), 0) / spread;
    expect(labels[0].text).toBe(`R ${Number(fit.toFixed(2))}`);
  });

  it('draws one higher candle for each day, with its open, close and wick', () => {
    const { boxes, lines } = drawn('higher-candles');
    const days = [...new Set(candles.map((c) => Math.floor(c.time / DAY)))].map((d) => candles.filter((c) => Math.floor(c.time / DAY) === d));
    expect(boxes).toHaveLength(days.length);
    days.forEach((day, k) => {
      const [open, close] = [day[0].open, day[day.length - 1].close];
      expect([boxes[k].top, boxes[k].bottom]).toEqual([Math.max(open, close), Math.min(open, close)]);
      expect([lines[k].y1, lines[k].y2]).toEqual([Math.max(...day.map((c) => c.high)), Math.min(...day.map((c) => c.low))]);
    });
  });

  it('keeps a gap until price crosses it, and shrinks it as price comes back', () => {
    const bars = [bar(0, 100, 101), bar(1, 110, 112), bar(2, 106, 111), bar(3, 105, 108)].map((c) => ({ ...c, time: c.time * 3_600_000 }));
    const [gap] = drawn('gaps', bars).boxes;
    expect([gap.top, gap.bottom, gap.left, gap.right]).toEqual([105, 101, 0, 3]);
    expect(drawn('gaps', [...bars, { ...bar(4, 100, 106), time: 4 * 3_600_000 }]).boxes).toHaveLength(0);
  });

  it('boxes London from its own opening hour to its close', () => {
    const { boxes, labels } = drawn('trading-sessions');
    const hours = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', hourCycle: 'h23' });
    const london = labels.map((l, k) => [l.text, boxes[k]] as const).filter(([name]) => name === 'London');
    expect(london.length).toBeGreaterThan(30);
    for (const [, box] of london.slice(1, -1)) {
      expect(hours.format(candles[box.left].time)).toBe('08');
      expect(hours.format(candles[box.right].time)).toBe('16');
      const inside = candles.slice(box.left, box.right + 1);
      expect([box.top, box.bottom]).toEqual([Math.max(...inside.map((c) => c.high)), Math.min(...inside.map((c) => c.low))]);
    }
  });

  it('measures the extension’s targets from the last three swings', () => {
    const { lines, labels } = drawn('auto-fib-extension');
    const [first, second, ...levels] = lines;
    expect([second.x1, second.y1]).toEqual([first.x2, first.y2]);
    const leg = first.y2 - first.y1;
    [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.272, 1.618, 2.618].forEach((level, k) => {
      expect(levels[k].y1).toBeCloseTo(second.y2 + leg * level, 6);
    });
    expect(labels).toHaveLength(10);
  });

  it('runs a pitchfork’s prongs side by side, the middle one through the middle of the last swing', () => {
    const { lines } = drawn('auto-pitchfork');
    const [median, one, two] = lines;
    const slope = (l: (typeof lines)[number]) => (l.y2 - l.y1) / (l.x2 - l.x1);
    expect(slope(one)).toBeCloseTo(slope(median), 6);
    expect(slope(two)).toBeCloseTo(slope(median), 6);
    const at = median.y1 + slope(median) * ((one.x1 + two.x1) / 2 - median.x1);
    expect(at).toBeCloseTo((one.y1 + two.y1) / 2, 6);
  });
});
