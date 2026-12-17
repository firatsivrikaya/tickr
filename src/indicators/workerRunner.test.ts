import { describe, expect, it } from 'vitest';
import type { Candle } from '../data/types';
import { utcDay } from '../data/sessions';
import { BUNDLED_SCRIPTS } from '../pine/bundled';
import { compile } from '../pine/index';
import { ScriptHost, type StudyOutput } from '../pine/scriptHost';
import { defaultParams, indicatorById, type ScriptDrawings } from './registry';
import { StudyRunner, Upstream } from './runner';
import { WorkerRunner, type ScriptChannel } from './workerRunner';

const shapes = (d: ScriptDrawings | null) =>
  d && {
    lines: d.lines.map((x) => x.shape),
    labels: d.labels.map((x) => x.shape),
    boxes: d.boxes.map((x) => x.shape),
    tables: d.tables.map((x) => x.shape),
  };

function bars(n: number): Candle[] {
  let s = 7;
  const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  let price = 100;
  return Array.from({ length: n }, (_, i) => {
    const open = price;
    price = Math.max(1, price + (rand() - 0.5) * 4);
    return { time: i * 3_600_000, open, high: Math.max(open, price) + rand(), low: Math.min(open, price) - rand(), close: price, volume: 100 + rand() * 900 };
  });
}

// The worker, run in this thread: every message is answered at once, after a structured clone like postMessage.
function syncChannel(host = new ScriptHost()): ScriptChannel & { hold: boolean; release(): void } {
  const listeners = new Map<number, (o: StudyOutput) => void>();
  const held: StudyOutput[] = [];
  let next = 0;
  const channel = {
    hold: false,
    release: () => {
      for (let out = held.shift(); out; out = held.shift()) {
        listeners.get(out.key)?.(structuredClone(out));
      }
      channel.hold = false;
    },
    key: () => ++next,
    post: (msg: Parameters<ScriptChannel['post']>[0]) => {
      const out = host.handle(structuredClone(msg));
      if (!out) {
        return;
      }
      if (channel.hold) {
        held.push(out);
      } else {
        listeners.get(out.key)?.(structuredClone(out));
      }
    },
    listen: (key: number, fn: (o: StudyOutput) => void) => {
      listeners.set(key, fn);
      return () => listeners.delete(key);
    },
  };
  return channel;
}

const ctx = { intervalMs: 3_600_000, sessionOf: utcDay, zone: 'utc' as const };

describe('scripts in a worker', () => {
  it('are set up in the worker only once they have bars', () => {
    const script = BUNDLED_SCRIPTS.find((s) => s.id === 'supertrend')!;
    const compiled = compile(script.source);
    if (!compiled.ok) {
      throw new Error('compile failed');
    }
    const def = { ...compiled.script.def('script:supertrend'), source: script.source };
    const channel = syncChannel();
    const sent: string[] = [];
    const post = channel.post;
    channel.post = (msg) => {
      sent.push(msg.type);
      post(msg);
    };
    const replaced = new WorkerRunner(def, defaultParams(def), ctx, () => {}, channel);
    replaced.begin([]);
    replaced.dispose();
    expect(sent).toEqual([]);
    const runner = new WorkerRunner(def, defaultParams(def), ctx, () => {}, channel);
    runner.begin([]);
    runner.begin(bars(50));
    expect(sent).toEqual(['create', 'begin']);
    expect(runner.series[0].values).toHaveLength(50);
  });

  for (const id of ['supertrend', 'utbot', 'smc', 'supertrendstrategy', 'nwenvelope']) {
    const script = BUNDLED_SCRIPTS.find((s) => s.id === id)!;
    it(`${id} matches the main-thread runner through closed bars and ticks`, { timeout: 30_000 }, () => {
      const compiled = compile(script.source);
      if (!compiled.ok) {
        throw new Error('compile failed');
      }
      const def = { ...compiled.script.def(`script:${id}`), source: script.source };
      const params = defaultParams(def);
      const all = bars(300);
      const local = new StudyRunner(def, params, ctx);
      const remote = new WorkerRunner(def, params, ctx, () => {}, syncChannel());
      local.begin(all.slice(0, 250));
      local.advance(Infinity);
      remote.begin(all.slice(0, 250));
      for (let i = 250; i < all.length; i++) {
        for (const r of [local, remote]) {
          r.commit(all[i - 1]);
          r.tip({ ...all[i], close: all[i].open });
          r.tip(all[i]);
        }
      }
      local.series.forEach((s, k) => {
        expect(remote.series[k].values, s.label).toEqual(s.values);
        expect(remote.series[k].colors, s.label).toEqual(s.colors);
      });
      expect(remote.markers).toEqual(local.markers);
      expect(remote.tipMarkers).toEqual(local.tipMarkers);
      const shapes = (d: typeof local.drawings) =>
        d && [d.lines, d.labels, d.boxes, d.tables].map((list) => list.map((x) => JSON.stringify(x.shape)));
      expect(shapes(remote.drawings)).toEqual(shapes(local.drawings));
      expect(remote.strategy?.metrics).toEqual(local.strategy?.metrics);
    });
  }

  it('sends a strategy report once a bar, not on every tick', () => {
    const script = BUNDLED_SCRIPTS.find((s) => s.id === 'supertrendstrategy')!;
    const compiled = compile(script.source);
    if (!compiled.ok) {
      throw new Error('compile failed');
    }
    const def = { ...compiled.script.def('script:st'), source: script.source };
    const outputs: StudyOutput[] = [];
    const channel = syncChannel();
    const listen = channel.listen;
    channel.listen = (key, fn) => listen(key, (o) => (outputs.push(o), fn(o)));
    const remote = new WorkerRunner(def, defaultParams(def), ctx, () => {}, channel);
    const all = bars(260);
    remote.begin(all.slice(0, 250));
    remote.tip(all[250]);
    remote.tip({ ...all[250], close: all[250].close + 1 });
    remote.commit(all[250]);
    remote.tip(all[251]);
    remote.tip({ ...all[251], close: all[251].close + 1 });
    expect(outputs.map((o) => 'strategy' in o)).toEqual([true, false, false, true, true, false]);
    expect(remote.strategy).toBeTruthy();
  });

  it('sends a strategy only the trades and equity added since its last report, and the chart adds them up', () => {
    const script = BUNDLED_SCRIPTS.find((s) => s.id === 'supertrendstrategy')!;
    const compiled = compile(script.source);
    if (!compiled.ok) {
      throw new Error('compile failed');
    }
    const def = { ...compiled.script.def('script:st'), source: script.source };
    const outputs: StudyOutput[] = [];
    const channel = syncChannel();
    const listen = channel.listen;
    channel.listen = (key, fn) => listen(key, (o) => (outputs.push(o), fn(o)));
    const remote = new WorkerRunner(def, defaultParams(def), ctx, () => {}, channel);
    const all = bars(600).map((b) => ({ ...b, time: b.time + Date.UTC(2026, 0, 1) }));
    remote.begin(all.slice(0, 300));
    for (let i = 300; i < 600; i++) {
      remote.tip(all[i]);
      remote.tip({ ...all[i], close: all[i].close * 1.01 });
      remote.commit(all[i]);
    }
    const local = new StudyRunner(def, defaultParams(def), ctx);
    local.reset(all.slice(0, 300));
    for (let i = 300; i < 600; i++) {
      local.commit(all[i]);
    }
    expect(remote.strategy).toEqual(local.strategy);
    expect(local.strategy!.trades.length).toBeGreaterThan(5);
    const later = outputs.filter((o) => o.strategyFrom);
    expect(later.length).toBeGreaterThan(500);
    expect(Math.max(...later.map((o) => o.strategy!.equity.length))).toBeLessThanOrEqual(1);
  });

  it('sends drawings only when a shape changed, and keeps showing the last ones in between', () => {
    const source = [
      '//@version=6',
      'indicator("d", overlay=true)',
      'var l = label.new(bar_index, 0, "a")',
      'label.set_x(l, bar_index)',
      'label.set_text(l, close > 1000 ? "big" : "small")',
    ].join('\n');
    const compiled = compile(source);
    if (!compiled.ok) {
      throw new Error('compile failed');
    }
    const def = { ...compiled.script.def('script:d'), source };
    const outputs: StudyOutput[] = [];
    const channel = syncChannel();
    const listen = channel.listen;
    channel.listen = (key, fn) => listen(key, (o) => (outputs.push(o), fn(o)));
    const remote = new WorkerRunner(def, {}, ctx, () => {}, channel);
    const all = bars(12);
    remote.begin(all.slice(0, 10));
    remote.tip(all[10]);
    remote.tip({ ...all[10], close: all[10].close + 1 });
    remote.tip({ ...all[10], close: 2000 });
    remote.tip({ ...all[10], close: 2001 });
    remote.tip(all[10]);
    expect(outputs.map((o) => 'drawings' in o)).toEqual([true, false, false, true, false, true]);
    expect(remote.drawings?.labels.map((x) => [x.shape.x, x.shape.text])).toEqual([[9, 'small']]);
    remote.commit(all[10]);
    remote.tip(all[11]);
    const local = new StudyRunner(def, {}, ctx);
    local.reset(all.slice(0, 11));
    local.tip(all[11]);
    expect(shapes(remote.drawings)).toEqual(shapes(local.drawings));
  });

  it("reads dates on the exchange's clock in the worker too", () => {
    const source = '//@version=6\nindicator("h")\nplot(hour(time))';
    const compiled = compile(source);
    if (!compiled.ok) {
      throw new Error('compile failed');
    }
    const def = { ...compiled.script.def('script:h'), source };
    const remote = new WorkerRunner(def, {}, { ...ctx, zone: 'new-york' }, () => {}, syncChannel());
    remote.begin([{ time: Date.UTC(2026, 9, 19, 13), open: 1, high: 1, low: 1, close: 1, volume: 1 }]);
    expect(remote.series[0].values[0]).toBe(9);
  });

  it('runs lower-timeframe requests on the intrabars the chart hands over, live ones included', () => {
    const source = '//@version=6\nindicator("v")\nv = request.security_lower_tf(syminfo.tickerid, "15", volume)\nplot(v.sum())\nplot(v.size())';
    const compiled = compile(source);
    if (!compiled.ok) {
      throw new Error('compile failed');
    }
    const def = { ...compiled.script.def('script:v'), source };
    const hours = bars(10);
    const quarters = hours.flatMap((h) => [0, 1, 2, 3].map((q) => ({ ...h, time: h.time + q * 900_000, volume: q + 1 })));
    const arrived = quarters.slice(0, 38);
    const local = new StudyRunner(def, {}, { ...ctx, intrabars: () => arrived });
    const remote = new WorkerRunner(def, {}, ctx, () => {}, syncChannel());
    remote.setIntrabars('15', arrived);
    local.reset(hours);
    remote.begin(hours);
    expect(remote.series[1].values).toEqual(local.series[1].values);
    arrived.push(quarters[38]);
    remote.updateIntrabar('15', quarters[38]);
    local.tip(hours[9]);
    remote.tip(hours[9]);
    expect(remote.series[0].values).toEqual(local.series[0].values);
    expect(local.series[1].values.slice(-2)).toEqual([4, 3]);
  });

  it('keeps only the newest tick while the worker is busy', () => {
    const script = BUNDLED_SCRIPTS.find((s) => s.id === 'supertrend')!;
    const compiled = compile(script.source);
    if (!compiled.ok) {
      throw new Error('compile failed');
    }
    const def = { ...compiled.script.def('script:supertrend'), source: script.source };
    const channel = syncChannel();
    const tips: number[] = [];
    const post = channel.post;
    channel.post = (msg) => {
      if (msg.type === 'tip') {
        tips.push(msg.bar[0]);
      }
      post(msg);
    };
    const all = bars(120);
    const remote = new WorkerRunner(def, defaultParams(def), ctx, () => {}, channel);
    remote.begin(all.slice(0, 100));
    channel.hold = true;
    remote.tip(all[100]);
    remote.tip(all[101]);
    remote.tip(all[102]);
    expect(tips).toEqual([all[100].time]);
    channel.release();
    expect(tips).toEqual([all[100].time, all[102].time]);
    const local = new StudyRunner(def, defaultParams(def), ctx);
    local.reset(all.slice(0, 100));
    local.tip(all[102]);
    local.series.forEach((s, k) => expect(remote.series[k].values, s.label).toEqual(s.values));
  });

  it.each(['trendlines', 'supertrendstrategy'])(
    '%s keeps showing its results, moved along, while the worker works older bars in',
    { timeout: 30_000 },
    (id) => {
      const script = BUNDLED_SCRIPTS.find((s) => s.id === id)!;
      const compiled = compile(script.source);
      if (!compiled.ok) {
        throw new Error('compile failed');
      }
      const def = { ...compiled.script.def(`script:${id}`), source: script.source };
      const channel = syncChannel();
      const all = bars(400);
      const older = 150;
      const remote = new WorkerRunner(def, defaultParams(def), ctx, () => {}, channel);
      remote.begin(all.slice(older));
      const values = remote.series.map((s) => s.values);
      const markers = remote.markers;
      const drawings = remote.drawings;
      const strategy = remote.strategy;
      expect(drawings !== null || strategy !== null).toBe(true);

      channel.hold = true;
      remote.begin(all, older);
      remote.series.forEach((s, k) => {
        expect(s.values, s.label).toEqual(values[k].length ? [...new Array<number>(older).fill(NaN), ...values[k]] : []);
      });
      expect(remote.markers).toEqual(markers.map((m) => ({ ...m, index: m.index + older })));
      expect(shapes(remote.drawings)).toEqual(shapes(drawings));
      expect(remote.drawingShift).toBe(older);
      expect(remote.strategy).toEqual(strategy);

      channel.release();
      const local = new StudyRunner(def, defaultParams(def), ctx);
      local.reset(all);
      local.series.forEach((s, k) => expect(remote.series[k].values, s.label).toEqual(s.values));
      expect(shapes(remote.drawings)).toEqual(shapes(local.drawings));
      expect(remote.drawingShift).toBe(0);
    },
  );
});

describe('sources across the worker', () => {
  const SOURCE = `//@version=6
indicator("Reader")
a = input.source(close, "A")
b = input.source(high, "B")
plot(ta.sma(a, 5) + b[1])
plot(request.security(syminfo.tickerid, "240", a))`;
  const compiled = compile(SOURCE);
  if (!compiled.ok) {
    throw new Error(compiled.errors[0].message);
  }
  const def = { ...compiled.script.def('script:reader'), source: SOURCE };
  const all = bars(300);
  const rsi = indicatorById('rsi')!;
  const direct = (candles: Candle[]) => {
    const from = new StudyRunner(rsi, defaultParams(rsi), ctx);
    from.reset(candles);
    const reader = new StudyRunner(def, {}, ctx, undefined, new Upstream([{ from, line: 0 }, undefined]));
    reader.reset(candles);
    return reader;
  };

  it('a script reads another indicator’s line through input.source, and price through the ones left alone', () => {
    const line = direct(all).series[0].values;
    const from = new StudyRunner(rsi, defaultParams(rsi), ctx);
    from.reset(all);
    const r = from.series[0].values;
    const i = 200;
    expect(line[i]).toBeCloseTo(r.slice(i - 4, i + 1).reduce((x, y) => x + y) / 5 + all[i - 1].high, 8);
    expect(direct(all).series[1].values[i]).toBeCloseTo(r[199], 8);
  });

  it('a script in the worker follows a line worked out here, tick by tick', () => {
    const candles = all.slice(0, 200);
    const from = new StudyRunner(rsi, defaultParams(rsi), ctx);
    const channel = syncChannel();
    const reader = new WorkerRunner(def, {}, ctx, () => {}, channel, undefined, new Upstream([{ from, line: 0 }, undefined]));
    from.begin(candles);
    reader.begin(candles);
    expect(reader.series[0].values).toEqual([]);
    from.advance(Infinity);
    reader.advance();
    for (let i = 200; i < all.length; i++) {
      from.commit(candles[i - 1]);
      candles.push({ ...all[i], close: all[i].open });
      from.tip(candles[i]);
      channel.hold = i % 3 === 0;
      reader.follow(candles);
      candles[i] = all[i];
      from.tip(all[i]);
      reader.follow(candles);
      channel.release();
    }
    direct(all).series.forEach((s, k) => expect(reader.series[k].values).toEqual(s.values));
  });

  it('a built-in here follows a script’s line as the worker answers', () => {
    const SMA = "//@version=6\nindicator('S')\nplot(ta.sma(close, 10))";
    const built = compile(SMA);
    if (!built.ok) {
      throw new Error('compile');
    }
    const sma = { ...built.script.def('script:s'), source: SMA };
    const ema = indicatorById('ema')!;
    const candles = all.slice(0, 200);
    const channel = syncChannel();
    const from: WorkerRunner = new WorkerRunner(sma, {}, ctx, () => reader.follow(candles), channel);
    const reader = new StudyRunner(ema, defaultParams(ema), ctx, undefined, new Upstream([{ from, line: 0 }]));
    channel.hold = true;
    reader.begin(candles);
    from.begin(candles);
    expect(reader.upstream!.settled).toBe(-1);
    candles.push(all[200]);
    from.commit(all[199]);
    from.tip(all[200]);
    channel.release();
    reader.advance(Infinity);
    for (let i = 201; i < all.length; i++) {
      channel.hold = i % 4 !== 0 && i < all.length - 1;
      from.commit(candles[i - 1]);
      candles.push(all[i]);
      from.tip(all[i]);
      if (i % 4 === 2) {
        channel.release();
      }
    }
    channel.release();
    const whole = new StudyRunner(sma, {}, ctx);
    whole.reset(all);
    const expected = new StudyRunner(ema, defaultParams(ema), ctx, undefined, new Upstream([{ from: whole, line: 0 }]));
    expected.reset(all);
    expect(reader.series[0].values).toEqual(expected.series[0].values);
  });
});
