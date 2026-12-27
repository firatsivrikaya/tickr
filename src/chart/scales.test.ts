import { describe, expect, it } from 'vitest';
import { LOCAL_ZONE } from './timeZone';
import { chooseTimeStep, formatDuration, formatPrice, formatTimeTick, pricePrecision, stepPrecision, timeBucket } from './format';
import { logTicks, niceStep, PriceScale, priceTicks, TimeScale } from './scales';

describe('TimeScale', () => {
  it('round-trips index and x', () => {
    const t = new TimeScale();
    t.width = 800;
    t.rightIndex = 100;
    t.barSpacing = 10;
    expect(t.x(100)).toBe(800);
    expect(t.index(t.x(42.5))).toBeCloseTo(42.5);
  });

  it('keeps the anchor bar fixed while zooming', () => {
    const t = new TimeScale();
    t.width = 800;
    t.rightIndex = 100;
    const before = t.index(300);
    t.zoom(2, 300);
    expect(t.index(300)).toBeCloseTo(before);
    expect(t.barSpacing).toBe(12);
  });

  it('leaves a few bars of room past the last one, but at most a tenth of the width', () => {
    const t = new TimeScale();
    t.width = 800;
    t.scrollToEnd(100);
    expect(t.rightIndex).toBe(109);
    t.barSpacing = 90;
    t.scrollToEnd(100);
    expect(t.width - t.x(99)).toBeCloseTo(80);
  });

  it('clamps the visible range to loaded bars', () => {
    const t = new TimeScale();
    t.width = 800;
    t.barSpacing = 10;
    t.rightIndex = 50;
    expect(t.visibleRange(40)).toEqual([0, 39]);
  });
});

describe('PriceScale', () => {
  it('maps prices linearly within the pane', () => {
    const s = new PriceScale(0, 0);
    s.top = 10;
    s.height = 100;
    s.fit(0, 50);
    expect(s.y(50)).toBe(10);
    expect(s.y(0)).toBe(110);
    expect(s.price(60)).toBeCloseTo(25);
  });

  it('handles a flat range', () => {
    const s = new PriceScale();
    s.fit(5, 5);
    expect(s.max).toBeGreaterThan(s.min);
  });
});

describe('ticks and precision', () => {
  it('picks 1-2-5 steps', () => {
    expect(niceStep(100, 10)).toBe(10);
    expect(niceStep(100, 40)).toBe(2.5);
    expect(niceStep(100, 50)).toBe(2);
    expect(niceStep(0.05, 10)).toBeCloseTo(0.005);
  });

  it('labels about every 32 px on round steps inside the range', () => {
    const { step, ticks } = priceTicks(101.3, 109.9, 500);
    expect(step).toBe(0.5);
    expect(ticks).toEqual(Array.from({ length: 17 }, (_, i) => 101.5 + i * 0.5));
  });

  it('sizes decimals by magnitude', () => {
    expect(pricePrecision(64000)).toBe(2);
    expect(pricePrecision(1.234)).toBe(4);
    expect(pricePrecision(0.00002)).toBe(8);
    expect(stepPrecision(0.05)).toBe(2);
    expect(stepPrecision(100)).toBe(0);
  });

  it('chooses a time step wide enough for labels', () => {
    const step = chooseTimeStep(8, 3_600_000, 90);
    expect(step).toEqual({ ms: 12 * 3_600_000 });
  });

  it('steps and labels in seconds for second bars', () => {
    const step = chooseTimeStep(8, 1000, 90);
    expect(step).toEqual({ ms: 15_000 });
    expect(formatTimeTick(new Date(2026, 9, 18, 9, 5, 45).getTime(), step, LOCAL_ZONE)).toBe('09:05:45');
  });

  it('buckets weekly steps from Monday', () => {
    const step = { ms: 7 * 86_400_000 };
    const sun = new Date(2026, 9, 18, 23).getTime();
    const mon = new Date(2026, 9, 19, 1).getTime();
    expect(timeBucket(sun, step, LOCAL_ZONE)).not.toBe(timeBucket(mon, step, LOCAL_ZONE));
  });
});

describe('formatPrice', () => {
  it('matches en-US locale formatting at every precision', () => {
    for (const precision of [0, 2, 4, 8]) {
      for (const v of [0, 1234567.891234, -0.000123456, 82_190.42, 0.07951]) {
        const expected = new Intl.NumberFormat('en-US', { minimumFractionDigits: precision, maximumFractionDigits: precision }).format(v);
        expect(formatPrice(v, precision)).toBe(Math.abs(v) < 0.5 * 10 ** -precision ? formatPrice(0, precision) : expected);
      }
    }
    expect(formatPrice(-0.001, 2)).toBe('0.00');
    expect(formatPrice(NaN, 2)).toBe('—');
  });
});

describe('formatDuration', () => {
  it('shows the two largest units', () => {
    expect(formatDuration(45 * 60_000)).toBe('45m');
    expect(formatDuration((26 * 60 + 5) * 60_000)).toBe('1d 2h');
    expect(formatDuration(3 * 86_400_000 + 30 * 60_000)).toBe('3d 30m');
    expect(formatDuration(0)).toBe('0s');
    expect(formatDuration(42_000)).toBe('42s');
  });
});

describe('log and percent scales', () => {
  it('maps equal ratios to equal distances in log mode', () => {
    const s = new PriceScale(0, 0);
    s.mode = 'log';
    s.top = 0;
    s.height = 300;
    s.fit(10, 1000);
    expect(s.y(100) - s.y(1000)).toBeCloseTo(s.y(10) - s.y(100));
    expect(s.price(s.y(42))).toBeCloseTo(42);
  });

  it('pans and zooms in log space', () => {
    const s = new PriceScale(0, 0);
    s.mode = 'log';
    s.height = 100;
    s.fit(10, 1000);
    s.scale(2);
    expect(s.min * s.max).toBeCloseTo(10 * 1000);
  });

  it('picks nice log ticks across decades and defers narrow ranges to linear ticks', () => {
    expect(logTicks(10, 10_000, 600)).toEqual(expect.arrayContaining([10, 100, 1000, 10_000]));
    expect(logTicks(81_000, 84_500, 600)).toBeNull();
  });
});

describe('flipped scale', () => {
  const scale = () => Object.assign(new PriceScale(), { top: 20, height: 400, flipped: true });

  it('puts low prices on top and reads them back', () => {
    const s = scale();
    s.fit(100, 200);
    expect(s.y(100)).toBeLessThan(s.y(200));
    expect(s.price(s.y(137))).toBeCloseTo(137, 9);
    expect(s.topOf(100, 200)).toBe(s.y(100));
    expect(s.between(100, 200)).toBeCloseTo(s.y(200) - s.y(100), 9);
  });

  it('follows the pointer while panning', () => {
    const s = scale();
    s.fit(100, 200);
    const before = s.y(150);
    s.pan(30);
    expect(s.y(150)).toBeCloseTo(before + 30, 9);
  });
});
