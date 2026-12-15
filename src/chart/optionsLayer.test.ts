import { describe, expect, it } from 'vitest';
import type { OptionOutlook } from '../../shared/options';
import { bars, chartOn, context, flushFrames } from './testkit';
import { expectedPoints, expiryTime, moveShare, OptionsLayer } from './optionsLayer';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-15T21:00:00Z');
const MIDNIGHT = Date.parse('2026-12-15T05:00:00Z');

const outlook = (...points: [string, number][]): OptionOutlook => ({
  points: points.map(([expiry, iv]) => ({ expiry, iv })),
  strikes: [],
  session: null,
  openInterestDay: null,
});

const source = (over = {}) => ({ price: () => 100, lastTime: () => MIDNIGHT, intervalMs: DAY, now: () => NOW, ...over });

describe('the expected move', () => {
  it('is price × volatility × the root of the time left in years', () => {
    expect(moveShare(0.2, 365 * DAY, 1)).toBeCloseTo(0.2);
    expect(moveShare(0.4, (365 / 4) * DAY, 2)).toBeCloseTo(0.4);
    // 330.5 at 33.3% with 73 days left: √(73 ÷ 365) is 0.4472.
    const [point] = expectedPoints(outlook(['2027-02-26', 0.333]), 330.5, 1, NOW);
    expect(point.move).toBeCloseTo(330.5 * 0.333 * Math.sqrt(73 / 365), 6);
  });

  it('counts whole days, and the hours left on the last one', () => {
    const morning = Date.parse('2026-12-15T15:00:00Z');
    const [today, tomorrow] = expectedPoints(outlook(['2026-12-15', 0.3], ['2026-12-16', 0.3]), 100, 1, morning);
    expect(today.share).toBeCloseTo(0.3 * Math.sqrt(6 / 24 / 365));
    expect(tomorrow.share).toBeCloseTo(0.3 * Math.sqrt(1 / 365));
  });

  it('leaves out an expiration that has passed', () => {
    expect(expectedPoints(outlook(['2026-12-15', 0.3], ['2026-12-16', 0.3]), 100, 1, NOW + 1).map((p) => p.expiry)).toEqual(['2026-12-16']);
  });
});

describe('the options layer', () => {
  it('covers the bounds of what is in view', () => {
    const layer = new OptionsLayer(outlook(['2026-12-16', 0.365], ['2026-12-24', 0.365]), source(), 1, null);
    const wide = 0.365 * Math.sqrt(9 / 365);
    expect(layer.extend(100, 100, MIDNIGHT + 9 * DAY)[1]).toBeCloseTo(100 * (1 + wide));
    expect(layer.extend(100, 100, MIDNIGHT + DAY)[1]).toBeCloseTo(100 * (1 + 0.365 * Math.sqrt(1 / 365)));
    expect(layer.extend(80, 90, MIDNIGHT)).toEqual([80, 90]);
    expect(layer.ahead).toBe(10);
    expect(layer.tags().map((t) => t.price)).toEqual([expect.closeTo(100 * (1 + wide)), expect.closeTo(100 * (1 - wide))]);
  });

  it('draws only the last of the expirations a bar covers', () => {
    const weekly = source({ intervalMs: 7 * DAY, lastTime: () => Date.parse('2026-12-14T05:00:00Z') });
    const layer = new OptionsLayer(outlook(['2026-12-16', 0.9], ['2026-12-21', 0.3], ['2026-12-23', 0.3]), weekly, 1, null);
    expect(layer.extend(100, 100, Infinity)[1]).toBeCloseTo(100 * (1 + 0.3 * Math.sqrt(8 / 365)));
  });

  it('has no bounds with only the strikes drawn', () => {
    const layer = new OptionsLayer(outlook(['2026-12-24', 0.3]), source(), null, 'volume');
    expect(layer.extend(90, 120, Infinity)).toEqual([90, 120]);
    expect(layer.ahead).toBe(0);
    expect(layer.tags()).toEqual([]);
  });
});

describe('a chart with the layer', () => {
  const open = () => {
    const chart = chartOn();
    chart.setData(bars(300, 100, NOW - 300 * DAY, DAY), context(DAY));
    flushFrames();
    return chart;
  };
  const layer = { extend: () => [10, 500] as [number, number], draw() {}, tags: () => [] };

  it('makes room for what lies ahead and fits it on the scale', () => {
    const chart = open();
    const before = chart.time.rightIndex;
    chart.setLayer(layer, 24, true);
    flushFrames();
    expect(chart.time.rightIndex).toBeGreaterThan(before);
    expect(chart.main.min).toBeLessThan(10);
    expect(chart.main.max).toBeGreaterThan(500);
  });

  it('stays where it was scrolled to when the layer is refreshed', () => {
    const chart = open();
    chart.setLayer(layer, 24, true);
    chart.time.pan(30);
    const scrolled = chart.time.rightIndex;
    chart.setLayer(layer, 25);
    expect(chart.time.rightIndex).toBe(scrolled);
  });
});

describe('expiryTime', () => {
  it('is the close in New York, in winter and in summer', () => {
    expect(new Date(expiryTime('2026-12-18')).toISOString()).toBe('2026-12-18T21:00:00.000Z');
    expect(new Date(expiryTime('2026-06-18')).toISOString()).toBe('2026-06-18T20:00:00.000Z');
  });
});
