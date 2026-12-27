import { describe, expect, it, vi } from 'vitest';
import { registerIndicator, unregisterIndicator } from '../indicators/registry';
import { WorkerRunner } from '../indicators/workerRunner';
import { compile } from '../pine';
import { stepPrecision, formatPrice } from './format';
import { atrBox } from './renko';
import { PriceScale } from './scales';
import { bars, chartOn, context, flushFrames } from './testkit';
import { tpoRowHeight } from './tpo';

const press = (x: number, y: number) => ({ button: 0, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y });

describe('Chart', () => {
  it('draws a chart and its drawings', () => {
    const chart = chartOn();
    chart.setData(bars(200), context());
    expect(() => flushFrames()).not.toThrow();
    expect(chart.candles).toHaveLength(200);
  });

  it('keeps the candles filling the scale while a script climbs to the price from 0', () => {
    const line = (id: string, value: string) => {
      const result = compile(`//@version=6\nindicator("${id}", overlay = true)\n${value}`);
      if (!result.ok) {
        throw new Error(result.errors[0]?.message);
      }
      registerIndicator(result.script.def(id));
    };
    line('climbing', 'float a = 0\na := nz(a[1]) + 0.05 * (close - nz(a[1]))\nplot(a)');
    line('near', 'plot(close * 0.8)');
    const heightWith = (ids: string[], count: number) => {
      const chart = chartOn();
      chart.setIndicators(ids.map((id) => ({ uid: id, id, params: {} })));
      chart.setData(bars(count), context());
      flushFrames();
      chart.resetView();
      flushFrames();
      return chart.main.max - chart.main.min;
    };
    for (const count of [27, 150]) {
      const alone = heightWith([], count);
      expect(heightWith(['climbing'], count)).toBeLessThan(alone * 1.5);
      expect(heightWith(['near'], count)).toBeGreaterThan(alone * 1.5);
    }
    unregisterIndicator('climbing');
    unregisterIndicator('near');
  });

  it('finds a moment on the bars and back, across a gap in them', () => {
    const chart = chartOn();
    const data = bars(50);
    const gap = data.map((c, i) => (i < 25 ? c : { ...c, time: c.time + 48 * 3_600_000 }));
    chart.setData(gap, context());
    expect(chart.timeToIndex(gap[10].time)).toBe(10);
    expect(chart.timeToIndex(gap[30].time)).toBe(30);
    expect(chart.indexToTime(30)).toBe(gap[30].time);
    expect(chart.timeToIndex(gap[10].time + 1_800_000)).toBeCloseTo(10.5, 6);
    expect(chart.indexToTime(10.5)).toBe(gap[10].time + 1_800_000);
    expect(chart.indexToTime(55)).toBe(gap[49].time + 6 * 3_600_000);
  });

  it('survives getting narrower while scrolled into the room past the newest bar', () => {
    const chart = chartOn();
    chart.setData(bars(50), context());
    flushFrames();
    chart.time.pan(-1e6);
    chart.time.constrain(50);
    chart.container.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 600 });
    expect(() => chart.resize()).not.toThrow();
    const [from, to] = chart.time.visibleRange(50);
    expect(from).toBeLessThanOrEqual(to);
  });

  it('survives being asked to show a time past its data, as a synced chart can be over a weekend', () => {
    const chart = chartOn();
    const data = bars(500);
    chart.setData(data, context());
    flushFrames();
    const last = data[data.length - 1].time;
    chart.showTimeRange(last + 800 * 3_600_000, last + 1300 * 3_600_000);
    expect(() => flushFrames()).not.toThrow();
    const [from, to] = chart.time.visibleRange(500);
    expect(from).toBeLessThanOrEqual(to);
  });

  it('doesn’t show one symbol’s session profile on another', () => {
    const chart = chartOn();
    chart.setIndicators([{ uid: 'u', id: 'svp', params: {} }]);
    chart.setData(bars(240, 90_000), context());
    flushFrames();
    const btc = chart.hoveredSessionProfile(chart.overlays[0], 30);
    chart.setData(bars(240, 3_000), context());
    flushFrames();
    const eth = chart.hoveredSessionProfile(chart.overlays[0], 30);
    expect(eth).not.toBe(btc);
    expect(eth?.low).toBeLessThan(4_000);
  });

  it('ignores a fixed box far too small for the prices, instead of building millions of bricks', () => {
    const chart = chartOn();
    chart.setChartType('renko');
    chart.setRenkoBox(0.05);
    chart.setData(bars(5_000, 90_000), context());
    expect(chart.candles.length).toBeLessThan(100_000);
    expect(chart.boxSize).toBeGreaterThan(1);
  });

  it('keeps a fixed box when moves back and forth make far fewer boxes than their path', () => {
    const chart = chartOn();
    chart.setChartType('renko');
    chart.setRenkoBox(70);
    const swinging = bars(20_000, 1000).map((c: { close: number }, i: number) => {
      const close = i % 2 ? 1100 : 1290;
      return { ...c, open: close, high: close, low: close, close };
    });
    chart.setData(swinging, context());
    expect(chart.boxSize).toBe(70);
  });

  it('labels no price below zero when every price is above it', () => {
    const chart = chartOn();
    chart.setData(bars(300, 100).map((c: { close: number }, i: number) => ({ ...c, low: 1, close: i % 2 ? 1 : 120_000, high: 120_000 })), context());
    chart.render();
    expect(chart.main.min).toBeLessThan(0);
    expect(chart.mainTicks().ticks.every((p: number) => p >= 0)).toBe(true);
  });

  it('shows no price beside the crosshair over a hidden indicator’s folded pane', () => {
    const chart = chartOn();
    chart.setIndicators([
      { uid: 'shown', id: 'rsi', params: {} },
      { uid: 'folded', id: 'rsi', params: {}, hidden: true },
    ]);
    chart.setData(bars(300), context());
    flushFrames();
    const tags = vi.spyOn(chart, 'axisTag');
    for (const sub of chart.subs) {
      tags.mockClear();
      chart.hover = { x: 10, y: sub.scale.top + sub.scale.height / 2 };
      chart.drawCrosshair();
      expect(tags.mock.calls.length).toBe(sub.ind.inst.hidden ? 0 : 1);
    }
  });

  it('tags a horizontal ray’s price on the axis, as a horizontal line’s', () => {
    const chart = chartOn();
    chart.setData(bars(300), context());
    flushFrames();
    const price = (chart.main.min + chart.main.max) / 2;
    chart.setDrawings([{ id: 'ray', kind: 'hray', time: chart.lastCandle().time, price }]);
    const tags = vi.spyOn(chart, 'axisTag');
    chart.axisMarkers();
    expect(tags.mock.calls.map((c) => c[0])).toContain(chart.mainLabel(price));
  });

  it('gives a horizontal line’s price tag the line’s own color, selected or not', () => {
    const chart = chartOn();
    chart.setData(bars(300), context());
    flushFrames();
    const price = (chart.main.min + chart.main.max) / 2;
    chart.setDrawings([{ id: 'line', kind: 'hline', price, style: { color: '#ff00aa' } }]);
    const tags = vi.spyOn(chart, 'axisTag');
    for (const selected of [null, 'line']) {
      tags.mockClear();
      chart.selectedId = selected;
      chart.axisMarkers();
      expect(tags.mock.calls.find((c) => c[0] === chart.mainLabel(price))?.[2]).toBe('#ff00aa');
    }
  });

  it('gives an overlay declared on the left scale its own axis left of the plot, and keeps pointers on the plot', () => {
    const result = compile('//@version=5\nindicator("Left", overlay = true, scale = scale.left)\nplot(close * 1000)');
    if (!result.ok) {
      throw new Error(result.errors[0]?.message);
    }
    registerIndicator(result.script.def('script:left'));
    try {
      const chart = chartOn();
      chart.setData(bars(300), context());
      flushFrames();
      expect(chart.leftW).toBe(0);
      chart.setIndicators([{ uid: 'l', id: 'script:left', params: {} }]);
      flushFrames();
      expect(chart.leftW).toBeGreaterThan(0);
      expect(chart.leftAxis.ticks.length).toBeGreaterThan(1);
      chart.onPointerMove(press(chart.leftW + 300, 150));
      expect(chart.hover).toEqual({ x: 300, y: 150 });
      chart.onPointerMove(press(chart.leftW - 5, 150));
      expect(chart.hover).toBeNull();
      chart.setIndicators([{ uid: 'l', id: 'script:left', params: {}, hidden: true }]);
      flushFrames();
      expect(chart.leftW).toBe(0);
    } finally {
      unregisterIndicator('script:left');
    }
  });

  it('draws a horizontal line added from the menu on a chart that had no drawings', async () => {
    const chart = chartOn();
    chart.setData(bars(300), context());
    flushFrames();
    const price = (chart.main.min + chart.main.max) / 2;
    chart.addHorizontalLine(price);
    flushFrames();
    await vi.waitFor(() => expect(chart.hitTest(300, chart.main.y(price))).toBeTruthy());
  });

  it('opens a drawing’s menu on a long press, without moving it, so a phone can delete it', async () => {
    const onContextMenu = vi.fn();
    const chart = chartOn({ onContextMenu });
    chart.setData(bars(300), context());
    flushFrames();
    const price = (chart.main.min + chart.main.max) / 2;
    chart.setDrawings([{ id: 'line', kind: 'hline', price }]);
    flushFrames();
    const y = chart.main.y(price);
    await vi.waitFor(() => expect(chart.hitTest(300, y)).toBeTruthy());
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    try {
      const touch = (yy: number) => ({ ...press(300, yy), pointerType: 'touch' });
      chart.onPointerDown(touch(y));
      chart.onPointerMove(touch(y + 3));
      vi.advanceTimersByTime(500);
      chart.onPointerUp(touch(y + 3));
      expect(onContextMenu).toHaveBeenCalledWith(expect.objectContaining({ drawingId: chart.listDrawings()[0].id }));
      expect(chart.listDrawings()[0].price).toBe(price);
    } finally {
      vi.useRealTimers();
    }
  });

  it('scrolls through time when a drag from the price axis runs sideways, still fitting prices', () => {
    const chart = chartOn();
    chart.setData(bars(300), context());
    flushFrames();
    const x = chart.plotW + 5;
    const before = chart.time.rightIndex;
    chart.onPointerDown(press(x, 100));
    chart.onPointerMove(press(x - 30, 103));
    chart.onPointerMove(press(x - 90, 110));
    chart.onPointerUp(press(x - 90, 110));
    expect(chart.main.auto).toBe(true);
    expect(chart.time.rightIndex).not.toBe(before);
  });

  it('moves prices with a vertical drag on the chart, and keeps fitting through a sideways one', () => {
    const chart = chartOn();
    chart.setData(bars(300), context());
    flushFrames();
    chart.onPointerDown(press(300, 150));
    chart.onPointerMove(press(240, 155));
    chart.onPointerUp(press(240, 155));
    expect(chart.main.auto).toBe(true);
    const top = chart.main.max;
    chart.onPointerDown(press(300, 150));
    chart.onPointerMove(press(300, 200));
    chart.onPointerUp(press(300, 200));
    expect(chart.main.auto).toBe(false);
    expect(chart.main.max).toBeGreaterThan(top);
  });

  it('keeps fitting prices after a tap on the price axis, and stops once the axis is dragged', () => {
    const chart = chartOn();
    chart.setData(bars(300), context());
    flushFrames();
    const x = chart.plotW + 5;
    chart.onPointerDown(press(x, 100));
    chart.onPointerUp(press(x, 100));
    expect(chart.main.auto).toBe(true);
    chart.onPointerDown(press(x, 100));
    chart.onPointerMove(press(x, 130));
    chart.onPointerUp(press(x, 130));
    expect(chart.main.auto).toBe(false);
  });

  it('gives a hidden indicator’s pane no room while the legend is closed and its row isn’t shown', () => {
    const chart = chartOn();
    chart.setIndicators([{ uid: 'folded', id: 'rsi', params: {}, hidden: true }]);
    chart.setData(bars(300), context());
    flushFrames();
    const open = chart.main.height;
    expect(chart.subs[0].scale.height).toBeGreaterThan(0);
    chart.setLegendCollapsed(true);
    flushFrames();
    expect(chart.subs[0].scale.height).toBe(0);
    expect(chart.main.height).toBeGreaterThan(open);
  });

  it('keeps a fixed box that suits the prices', () => {
    const chart = chartOn();
    chart.setChartType('renko');
    chart.setRenkoBox(0.5);
    chart.setData(bars(300, 100), context());
    expect(chart.boxSize).toBe(0.5);
  });

  it('builds box charts from a young symbol’s few bars', () => {
    expect(atrBox(bars(10))).toBeGreaterThan(0);
    for (const type of ['renko', 'range']) {
      const chart = chartOn();
      chart.setChartType(type);
      chart.setData(bars(10), context());
      expect(chart.candles.length).toBeGreaterThan(0);
      expect(chart.candles.every((c: { close: number }) => Number.isFinite(c.close))).toBe(true);
    }
  });

  it('keeps a locked drawing through every way of removing drawings', () => {
    const chart = chartOn();
    chart.setData(bars(100), context());
    chart.setDrawings([{ id: 'a', kind: 'hline', price: 100, locked: true }, { id: 'b', kind: 'hline', price: 101 }]);
    chart.deleteDrawing('a');
    expect(chart.drawings).toHaveLength(2);
    expect(chart.removableDrawings()).toBe(1);
    chart.clearDrawings();
    expect(chart.drawings.map((d: { id: string }) => d.id)).toEqual(['a']);
    expect(chart.removableDrawings()).toBe(0);
    chart.updateDrawing('a', (d: object) => ({ ...d, locked: undefined }));
    chart.deleteDrawing('a');
    expect(chart.drawings).toHaveLength(0);
  });

  it('deletes an alert line clicked on, from the keyboard, and only that one', () => {
    const deleted: string[] = [];
    const chart = chartOn({ onAlertDelete: (id: string) => deleted.push(id) });
    chart.setData(bars(100), context());
    flushFrames();
    const [low, high] = [chart.main.min + (chart.main.max - chart.main.min) / 4, chart.main.max - (chart.main.max - chart.main.min) / 4];
    chart.setAlertLines([{ id: 'low', price: low, active: true }, { id: 'high', price: high, active: true }]);
    const del = () => chart.onKeyDown({ key: 'Delete', code: 'Delete', target: null, preventDefault() {} });
    del();
    expect(deleted).toEqual([]);
    chart.onPointerDown(press(100, chart.main.y(high)));
    chart.onPointerUp(press(100, chart.main.y(high)));
    del();
    del();
    expect(deleted).toEqual(['high']);
    chart.onPointerDown(press(100, chart.main.y(low)));
    chart.onPointerUp(press(100, chart.main.y(low)));
    chart.onPointerDown(press(100, chart.main.y((low + high) / 2)));
    chart.onPointerUp(press(100, chart.main.y((low + high) / 2)));
    del();
    expect(deleted).toEqual(['high']);
  });

  it('won’t delete a locked drawing from the keyboard', () => {
    const chart = chartOn();
    chart.setData(bars(100), context());
    chart.setDrawings([{ id: 'a', kind: 'hline', price: 100, locked: true }]);
    chart.selectedId = 'a';
    chart.onKeyDown({ key: 'Delete', code: 'Delete', target: null, preventDefault() {} });
    expect(chart.drawings).toHaveLength(1);
  });

  it('moves, with one drag, the drawings selected together, hidden ones too but not locked ones', async () => {
    const chart = chartOn();
    chart.setData(bars(100), context());
    flushFrames();
    const price = (chart.main.min + chart.main.max) / 2;
    const line = (id: string, more = {}) => ({ id, kind: 'hline', price: id === 'grip' ? price : chart.main.min - 50, ...more });
    chart.setDrawings([line('grip'), line('far'), line('hidden', { hidden: true }), line('locked', { locked: true }), line('other')]);
    await vi.waitFor(() => expect(chart.hitTest(100, chart.main.y(price))).not.toBeNull());
    const before = new Map(chart.listDrawings().map((d: { id: string; price: number }) => [d.id, d.price]));
    const moved = () => chart.listDrawings().filter((d: { id: string; price: number }) => d.price !== before.get(d.id)).map((d: { id: string }) => d.id);
    const drag = (from: number, to: number) => {
      chart.onPointerDown(press(100, from));
      chart.onPointerMove(press(100, to));
      chart.onPointerUp(press(100, to));
    };
    const y = chart.main.y(price);
    chart.selectDrawings(['grip', 'far', 'hidden', 'locked']);
    drag(y, y + 20);
    expect(moved()).toEqual(['grip', 'far', 'hidden']);
    chart.undo();
    expect(moved()).toEqual([]);
    drag(y, y + 20);
    expect(moved()).toEqual(['grip']);
  });

  it('moves a brush stroke without collapsing it onto the bars', () => {
    const chart = chartOn();
    chart.setData(bars(200), context());
    chart.time.barSpacing = 40;
    chart.time.rightIndex = 199;
    flushFrames();
    const points: number[] = [];
    for (let k = 0; k < 40; k++) {
      points.push(chart.indexToTime(190 - k * 0.1), 100 + Math.sin(k / 3));
    }
    chart.setDrawings([{ id: 'b', kind: 'brush', points }]);
    flushFrames();
    const xs = () => chart.drawings[0].points.filter((_: number, i: number) => i % 2 === 0).map((t: number) => Math.round(chart.time.x(chart.timeToIndex(t))));
    const count = new Set(xs()).size;
    const x = chart.time.x(chart.timeToIndex(points[40]));
    const y = chart.main.y(points[41]);
    chart.onPointerDown(press(x, y));
    chart.onPointerMove(press(x + 1, y));
    chart.onPointerUp(press(x + 1, y));
    expect(new Set(xs()).size).toBe(count);
  });

  it('starts a line on a double click instead of leaving one with no length', () => {
    const chart = chartOn();
    chart.setData(bars(100), context());
    flushFrames();
    for (const tool of ['trend', 'rect', 'fibfan', 'path']) {
      chart.setTool(tool);
      for (let i = 0; i < 2; i++) {
        chart.onPointerDown(press(300, 200));
        chart.onPointerUp(press(300, 200));
      }
      expect(chart.listDrawings()).toEqual([]);
      expect(chart.draft).not.toBeNull();
      chart.setTool('cursor');
    }
    chart.setTool('trend');
    for (const [x, y] of [[300, 200], [300, 200], [450, 260]]) {
      chart.onPointerDown(press(x, y));
      chart.onPointerUp(press(x, y));
    }
    expect(chart.listDrawings()).toHaveLength(1);
    expect(chart.listDrawings()[0].t2).toBeGreaterThan(chart.listDrawings()[0].t1);
  });

  it('adds an undo step only for an edit that changes a drawing', () => {
    const onDrawingsChange = vi.fn();
    const chart = chartOn({ onDrawingsChange });
    chart.setData(bars(100), context());
    chart.setDrawings([{ id: 'a', kind: 'hline', price: 100.123 }]);
    chart.updateDrawing('a', (d: { price: number }) => ({ ...d, label: undefined }));
    expect(chart.history.canUndo).toBe(false);
    expect(onDrawingsChange).not.toHaveBeenCalled();
    chart.updateDrawing('a', (d: { price: number }) => ({ ...d, price: 101 }));
    expect(chart.history.canUndo).toBe(true);
    chart.undo();
    expect(chart.drawings[0].price).toBe(100.123);
  });

  it('shows drawings and indicators only on their timeframes, and keeps them all', async () => {
    const chart = chartOn();
    const line = { id: 'a', kind: 'hline', price: 100, frames: { from: '1d' } };
    const openOn = (interval: string) => {
      chart.setInterval(interval);
      chart.setData(bars(100), context());
      chart.setDrawings([line]);
      chart.setIndicators([{ uid: 'r', id: 'rsi', params: {}, frames: { to: '1h' } }]);
      flushFrames();
    };
    openOn('1d');
    await vi.waitFor(() => expect(chart.hitTest(300, chart.main.y(100))).toBeTruthy());
    expect(chart.subs).toHaveLength(0);
    openOn('1h');
    expect(chart.hitTest(300, chart.main.y(100))).toBeNull();
    chart.selectDrawings(['a']);
    expect(chart.selectedDrawings).toEqual([]);
    expect(chart.subs).toHaveLength(1);
    expect(chart.listDrawings()).toEqual([line]);
  });

  it('selects several drawings with Ctrl, one by one or in a box, and copies and removes them together', async () => {
    const chart = chartOn();
    chart.setData(bars(100), context());
    chart.setDrawings([
      { id: 'a', kind: 'hline', price: 100 },
      { id: 'b', kind: 'hline', price: 101 },
      { id: 'c', kind: 'hline', price: 100.5, locked: true },
    ]);
    flushFrames();
    const [a, b] = [100, 101].map((p) => chart.main.y(p));
    await vi.waitFor(() => expect(chart.hitTest(300, a)).toBeTruthy());
    const ctrl = (x: number, y: number) => ({ ...press(x, y), ctrlKey: true });
    const click = (y: number) => {
      chart.onPointerDown(ctrl(300, y));
      chart.onPointerUp(ctrl(300, y));
    };
    click(a);
    click(b);
    expect(chart.selectedDrawings).toEqual(['a', 'b']);
    click(a);
    expect(chart.selectedDrawings).toEqual(['b']);

    chart.selectDrawings([]);
    const top = Math.min(a, b) - 20;
    chart.onPointerDown(ctrl(200, top));
    chart.onPointerMove(ctrl(260, Math.max(a, b) + 20));
    chart.onPointerUp(ctrl(260, Math.max(a, b) + 20));
    expect([...chart.selectedDrawings].sort()).toEqual(['a', 'b', 'c']);

    chart.cloneDrawings(['a', 'b']);
    expect(chart.selectedDrawings).toHaveLength(2);
    expect(chart.drawings).toHaveLength(5);
    chart.undo();
    expect(chart.drawings).toHaveLength(3);
    chart.deleteDrawings(['a', 'b', 'c']);
    expect(chart.drawings.map((d: { id: string }) => d.id)).toEqual(['c']);
  });

  it('drops a half-placed drawing when the symbol changes', async () => {
    const added: unknown[] = [];
    const chart = chartOn({ onDrawingAdded: (d: unknown) => added.push(d) });
    chart.setData(bars(100, 90_000), context());
    chart.setDrawings([]);
    flushFrames();
    chart.setTool('trend');
    await vi.dynamicImportSettled();
    chart.onPointerDown(press(300, 200));
    chart.onPointerUp(press(300, 200));
    expect(chart.draft).not.toBeNull();
    chart.setDrawings([]);
    expect(chart.draft).not.toBeNull();
    chart.cancelDraft();
    expect(chart.draft).toBeNull();
    expect(added).toEqual([]);
  });

  it('releases script workers when a symbol changes', () => {
    const chart = chartOn();
    const runner = Object.create(WorkerRunner.prototype) as WorkerRunner;
    const dispose = vi.spyOn(runner, 'dispose').mockImplementation(() => {});
    chart.overlays = [{ runner, key: 'k', uid: 'u', inst: {} }];
    chart.setData(bars(10), context());
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('labels every price step with the digits it needs', () => {
    expect(formatPrice(42.5, stepPrecision(2.5))).toBe('42.5');
    expect(formatPrice(0.25, stepPrecision(0.25))).toBe('0.25');
    expect(formatPrice(1.025, stepPrecision(0.025))).toBe('1.025');
    expect(stepPrecision(5)).toBe(0);
    expect(stepPrecision(2e-10)).toBe(10);
    expect(stepPrecision(0)).toBe(0);
    expect(stepPrecision(100)).toBe(0);
    expect(stepPrecision(0.05)).toBe(2);
  });

  it('measures TPO rows where the prices are, on a log scale too', () => {
    const scale = new PriceScale(0.1, 0.1);
    scale.top = 0;
    scale.height = 500;
    scale.mode = 'log';
    scale.fit(95_000, 100_000);
    expect(tpoRowHeight(scale, { base: 1940 } as never, 50)).toBeLessThan(10);
  });

  describe('an indicator reading another’s line', () => {
    const rsi = { uid: 'r', id: 'rsi', params: {} };
    const ema = { uid: 'e', id: 'ema', params: {}, sources: { source: { uid: 'r', line: 0 } } };
    const bb = { uid: 'b', id: 'bb', params: {}, sources: { source: { uid: 'e', line: 0 } } };
    const macd = { uid: 'm', id: 'macd', params: {}, sources: { source: { uid: 'e', line: 0 } } };
    const valuesOf = (chart: ReturnType<typeof chartOn>, uid: string) =>
      chart.order.find((a: { uid: string }) => a.uid === uid).runner.series.map((s: { values: number[] }) => [...s.values]);

    it('draws in the pane of the one it reads, and in its own when it isn’t an overlay', () => {
      const chart = chartOn();
      chart.setIndicators([bb, ema, macd, rsi]);
      chart.setData(bars(300), context());
      flushFrames();
      expect(chart.overlays).toEqual([]);
      expect(chart.subs.map((s: { ind: { uid: string }; guests: { uid: string }[] }) => [s.ind.uid, s.guests.map((g) => g.uid)])).toEqual([
        ['m', []],
        ['r', ['b', 'e']],
      ]);
      const rows = chart.legendData().rows;
      expect(rows.map((r: { label: string }) => r.label)).toEqual(['MACD 12 26 9 (EMA 9 (RSI 14: RSI))', 'RSI 14', 'BB 20 2 (EMA 9 (RSI 14: RSI))', 'EMA 9 (RSI 14: RSI)']);
      expect(chart.main.max).toBeGreaterThan(90);
    });

    it('follows live bars, older bars and the read one’s settings as a fresh chart would', () => {
      const all = bars(400);
      const chart = chartOn();
      chart.setIndicators([bb, ema, macd, rsi]);
      chart.setData(all.slice(100, 300), context());
      for (const c of all.slice(300)) {
        chart.update({ ...c, close: c.open });
        chart.update(c);
      }
      chart.prependData(all.slice(0, 100));
      while (chart.order.some((a: { runner: { pending: boolean } }) => a.runner.pending)) {
        chart.computeStudies(50);
      }
      const fresh = chartOn();
      fresh.setIndicators([rsi, ema, bb, macd]);
      fresh.setData(all, context());
      fresh.computeStudies(1000);
      for (const uid of ['r', 'e', 'b', 'm']) {
        expect(valuesOf(chart, uid), uid).toEqual(valuesOf(fresh, uid));
      }

      const slower = { ...rsi, params: { length: 21 } };
      chart.setIndicators([bb, ema, macd, slower]);
      fresh.setIndicators([slower, ema, bb, macd]);
      for (const c of [chart, fresh]) {
        c.computeStudies(1000);
      }
      expect(valuesOf(chart, 'b')).toEqual(valuesOf(fresh, 'b'));
      expect(chart.legendData().rows.at(-1).label).toBe('EMA 9 (RSI 21: RSI)');
    });

    it('keeps the pane open for it when the one it reads is hidden', () => {
      const chart = chartOn();
      chart.setIndicators([{ ...rsi, hidden: true }, ema]);
      chart.setData(bars(300), context());
      flushFrames();
      const open = chart.subs[0].scale.height;
      chart.setIndicators([{ ...rsi, hidden: true }, { ...ema, hidden: true }]);
      flushFrames();
      expect(chart.subs[0].scale.height).toBeLessThan(open);
    });
  });

  it('shows an indicator whose code is fetched on first use, once it’s here', async () => {
    const chart = chartOn();
    chart.setIndicators([{ uid: 'z', id: 'zigzag', params: { deviation: 0.5 } }]);
    chart.setData(bars(300), context());
    await vi.waitFor(() => expect(chart.overlays).toHaveLength(1));
    expect(chart.overlays[0].runner.drawings.lines.length).toBeGreaterThan(0);
  });
});
