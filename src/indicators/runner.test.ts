import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { utcDay } from '../data/sessions';
import { bundledDefs } from '../pine/testkit';
import { INDICATORS, defaultParams, indicatorById, loadDrawn, type ComputeContext, type ScriptDrawings } from './registry';
import { onTimeframe } from './timeframe';
import { StudyRunner, Upstream } from './runner';

const shapes = (d: ScriptDrawings | null) =>
  d && {
    lines: d.lines.map((x) => x.shape),
    labels: d.labels.map((x) => x.shape),
    boxes: d.boxes.map((x) => x.shape),
    tables: d.tables.map((x) => x.shape),
  };

function randomCandles(n: number, seed = 1): Candle[] {
  let s = seed;
  const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  let price = 100;
  return Array.from({ length: n }, (_, i) => {
    const open = price;
    price = Math.max(1, price + (rand() - 0.5) * 4);
    const high = Math.max(open, price) + rand() * 2;
    const low = Math.min(open, price) - rand() * 2;
    const volume = 100 + rand() * 900;
    return { time: i * 3_600_000, open, high, low, close: price, volume, buyVolume: volume * ((i * 0.37) % 1) };
  });
}

function ticksFor(c: Candle): Candle[] {
  const mid = (c.high + c.low) / 2;
  return [
    { ...c, high: c.open, low: c.open, close: c.open, volume: c.volume * 0.1, buyVolume: c.buyVolume! * 0.1 },
    { ...c, high: Math.max(c.open, mid), low: Math.min(c.open, mid), close: mid, volume: c.volume * 0.5, buyVolume: c.buyVolume! * 0.5 },
    c,
  ];
}

// Futures data for the derivative indicators: a point every 2.5 bars, so some bars get none and some get two.
const futures = Array.from({ length: 400 }, (_, i) => ({ time: i * 9_000_000, value: Math.sin(i) }));
// Filings for the fundamental indicators: one every 60 bars, the first a loss, so P/E has bars without a value.
const filings = Array.from({ length: 12 }, (_, i) => ({
  time: i * 216_000_000,
  revenue: 1000 + 50 * i,
  netIncome: i === 0 ? -20 : 80 + 5 * i,
  eps: i === 0 ? -0.2 : 0.8 + 0.05 * i,
  shares: 100,
  equity: 400 + 10 * i,
}));
// Another symbol's bars for the correlation indicator, missing every third hour, so some bars pair with an older one.
const other = randomCandles(2000, 9).filter((_, i) => i % 3 !== 2);
const ctx: ComputeContext = {
  intervalMs: 3_600_000,
  sessionOf: utcDay,
  derivatives: () => futures,
  fundamentals: () => filings,
  intrabars: (key) => (key === 'SPY|' ? other : null),
};

await loadDrawn();
const BUNDLED = bundledDefs();
const LONGER = ['sma', 'rsi', 'macd', 'bb', 'supertrend'].map((id) => ({ ...onTimeframe(indicatorById(id)!, '4h'), id: `${id}@4h` }));
const ALL = [...INDICATORS, ...BUNDLED, ...LONGER];

const drew = (r: StudyRunner) => {
  const d = r.drawings;
  return !!d && d.lines.length + d.labels.length + d.boxes.length > 0;
};

describe('incremental updates match a full recompute', () => {
  const candles = randomCandles(700);

  for (const def of ALL) {
    // Community scripts can redraw everything on each tick of the last bar, so fewer bars stream live for them.
    const bundled = BUNDLED.includes(def);
    const start = bundled ? candles.length - 10 : 400;
    it(def.id, { timeout: bundled ? 30_000 : 5_000 }, () => {
      const params = defaultParams(def);
      const full = new StudyRunner(def, params, ctx);
      full.reset(candles);

      const live = new StudyRunner(def, params, ctx);
      live.reset(candles.slice(0, start));
      for (let i = start; i < candles.length; i++) {
        live.commit(candles[i - 1]);
        for (const t of ticksFor(candles[i])) {
          live.tip(t);
        }
      }

      full.series.forEach((s, k) => {
        expect(live.series[k].values).toEqual(s.values);
        expect(live.series[k].colors).toEqual(s.colors);
      });
      expect(live.markers).toEqual(full.markers);
      expect(live.tipMarkers).toEqual(full.tipMarkers);
      expect(live.rays).toEqual(full.rays);
      if (!bundled) {
        expect(shapes(live.drawings)).toEqual(shapes(full.drawings));
      }
    });
  }

  it('produces values for every indicator, given the other series it asks for', () => {
    // A futures market, which has the CFTC's reports the COT scripts read.
    for (const def of ALL.filter((d) => !d.profile)) {
      const r = new StudyRunner(def, defaultParams(def), { ...ctx, symbol: 'INDEX:SPX', intrabars: () => candles });
      r.reset(candles);
      const defined = r.series.some((s) => s.values.some(Number.isFinite)) || r.markers.length > 0 || drew(r);
      expect(defined, def.id).toBe(true);
    }
  });
});

describe('history computed in slices', () => {
  const candles = randomCandles(400, 5);

  const cases = ALL.map((d) => [d.id, d] as const);

  it.each(cases)('%s matches one full pass while bars keep arriving', { timeout: 30_000 }, (_, def) => {
    const params = defaultParams(def);
    const full = new StudyRunner(def, params, ctx);
    full.reset(candles);

    const shown = candles.slice(0, 200);
    const sliced = new StudyRunner(def, params, ctx);
    sliced.begin(shown);
    expect(sliced.series.every((s) => s.values.length === 0)).toBe(true);
    expect(sliced.drawings).toBeNull();
    let slices = 0;
    // An expired deadline still moves on by at least one bar; meanwhile live updates are left to the slices.
    while (!sliced.advance(-1)) {
      slices++;
      expect(sliced.series.every((s) => s.values.length === 0)).toBe(true);
      shown.push(...candles.slice(shown.length, shown.length + 30));
      sliced.commit(shown[shown.length - 2]);
      sliced.tip(shown[shown.length - 1]);
    }
    for (let i = shown.length; i < candles.length; i++) {
      sliced.commit(candles[i - 1]);
      sliced.tip(candles[i]);
    }

    expect(slices).toBeGreaterThan(1);
    full.series.forEach((s, k) => {
      expect(sliced.series[k].values, s.label).toEqual(s.values);
      expect(sliced.series[k].colors, s.label).toEqual(s.colors);
    });
    expect(sliced.markers).toEqual(full.markers);
    expect(sliced.tipMarkers).toEqual(full.tipMarkers);
    expect(sliced.rays).toEqual(full.rays);
  });

  it.each(cases)('%s keeps showing its results, moved along, while older bars are worked in', { timeout: 30_000 }, (_, def) => {
    const params = defaultParams(def);
    const older = 150;
    const runner = new StudyRunner(def, params, ctx);
    runner.reset(candles.slice(older));
    const values = runner.series.map((s) => s.values);
    const colors = runner.series.map((s) => s.colors);
    const markers = runner.markers;
    const rays = runner.rays;
    const drawings = runner.drawings;
    const strategy = runner.strategy;

    runner.begin(candles, older);
    const moved = <T>(list: T[] | undefined, gap: T) => list && [...new Array<T>(older).fill(gap), ...list];
    runner.series.forEach((s, k) => {
      expect(s.values, s.label).toEqual(values[k].length ? moved(values[k], NaN) : []);
      expect(s.colors, s.label).toEqual(moved(colors[k], undefined));
    });
    expect(runner.markers).toEqual(markers.map((m) => ({ ...m, index: m.index + older })));
    expect(runner.rays).toEqual(rays.map((r) => ({ ...r, index: r.index + older })));
    expect(shapes(runner.drawings)).toEqual(shapes(drawings));
    expect(runner.drawingShift).toBe(older);
    expect(runner.strategy).toEqual(strategy);

    while (!runner.advance(-1)) {
      continue;
    }
    const full = new StudyRunner(def, params, ctx);
    full.reset(candles);
    full.series.forEach((s, k) => {
      expect(runner.series[k].values, s.label).toEqual(s.values);
      expect(runner.series[k].colors, s.label).toEqual(s.colors);
    });
    expect(runner.markers).toEqual(full.markers);
    expect(shapes(runner.drawings)).toEqual(shapes(full.drawings));
    expect(runner.drawingShift).toBe(0);
  });
});

describe('an indicator of another indicator’s line', () => {
  const candles = randomCandles(700);
  const READERS = INDICATORS.filter((d) => d.priceSource !== undefined);
  const reading = (id: string, from: StudyRunner, line = 0, def = indicatorById(id)!) =>
    new StudyRunner(def, defaultParams(def), ctx, undefined, new Upstream([{ from, line }]));
  const alone = (id: string) => new StudyRunner(indicatorById(id)!, defaultParams(indicatorById(id)!), ctx);

  function stream(chain: StudyRunner[], start: number) {
    const bars = candles.slice(0, start);
    for (const r of chain) {
      r.reset(bars);
    }
    const [root, ...rest] = chain;
    for (let i = start; i < candles.length; i++) {
      root.commit(candles[i - 1]);
      bars.push(candles[i]);
      for (const t of ticksFor(candles[i])) {
        bars[i] = t;
        root.tip(t);
        for (const r of rest) {
          r.follow(bars);
        }
      }
    }
  }

  it.each(READERS.map((d) => [d.id, d] as const))('%s of the RSI streams to the same values as a full pass, and reads them as it would a price', (id, def) => {
    const full = [alone('rsi'), alone('rsi')];
    const child = reading(id, full[0]);
    full[0].reset(candles);
    child.reset(candles);
    expect(child.series.some((s) => Number.isFinite(s.values.at(-1)))).toBe(true);

    const root = alone('rsi');
    const live = reading(id, root);
    stream([root, live], 400);
    child.series.forEach((s, k) => {
      expect(live.series[k].values, s.label).toEqual(s.values);
      expect(live.series[k].colors, s.label).toEqual(s.colors);
    });

    const asPrice = new StudyRunner(def, { ...defaultParams(def), source: 0 }, ctx);
    asPrice.reset(candles.map((c, i) => ({ ...c, close: full[0].series[0].values[i] })));
    child.series.forEach((s, k) => expect(s.values, s.label).toEqual(asPrice.series[k].values));
  });

  it('chains three deep', () => {
    const make = () => {
      const rsi = alone('rsi');
      const ema = reading('ema', rsi);
      return [rsi, ema, reading('bb', ema, 0)];
    };
    const full = make();
    full.forEach((r) => r.reset(candles));
    const live = make();
    stream(live, 300);
    expect(live[2].series.map((s) => s.values)).toEqual(full[2].series.map((s) => s.values));
    expect(full[2].series[1].values.at(-1)).toBeGreaterThan(0);
  });

  it('starts again when the line it read was worked out afresh', () => {
    const rsi = alone('rsi');
    const ema = reading('ema', rsi);
    rsi.reset(candles.slice(100));
    ema.reset(candles.slice(100));
    expect(ema.upstream!.outdated).toBe(false);
    rsi.begin(candles, 100);
    expect(ema.upstream!.settled).toBe(-1);
    rsi.advance(Infinity);
    expect(ema.upstream!.outdated).toBe(true);
  });

  it('on a longer timeframe takes the line’s last value in each of its bars', () => {
    const rsi = alone('rsi');
    const def = onTimeframe(indicatorById('ema')!, '4h');
    const ema = reading('ema', rsi, 0, def);
    rsi.reset(candles);
    ema.reset(candles);
    const line = rsi.series[0].values;
    const closes = Array.from({ length: 170 }, (_, k) => ({ ...candles[k * 4], close: line[k * 4 + 3] }));
    const slow = alone('ema');
    slow.reset(closes);
    expect(ema.series[0].values[170 * 4]).toBeCloseTo(slow.series[0].values[169], 10);
    expect(ema.series[0].values[170 * 4 - 1]).toBeCloseTo(slow.series[0].values[168], 10);
    const live = alone('rsi');
    const follower = reading('ema', live, 0, def);
    stream([live, follower], 333);
    expect(follower.series[0].values).toEqual(ema.series[0].values);
  });
});
