import { beforeEach, describe, expect, it, vi } from 'vitest';

const at = (x: number, y: number) => ({ button: 0, pointerId: 1, pointerType: 'mouse', clientX: x, clientY: y });

describe('the first drawing, placed before the drawing code has loaded', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  async function emptyChart() {
    const { bars, chartOn, context, flushFrames } = await import('./testkit');
    const chart = chartOn();
    chart.setData(bars(100), context());
    flushFrames();
    return chart;
  }

  it.each(['trend', 'channel', 'long', 'hline', 'rect'])('keeps a %s', async (tool) => {
    const chart = await emptyChart();
    chart.setTool(tool);
    chart.onPointerDown(at(300, 200));
    chart.onPointerMove(at(400, 150));
    chart.onPointerUp(at(400, 150));
    if (tool === 'channel') {
      chart.onPointerDown(at(400, 250));
      chart.onPointerUp(at(400, 250));
    }
    expect(chart.listDrawings()).toMatchObject([{ kind: tool }]);
  });

  it('opens the text editor once, where the note was placed', async () => {
    const chart = await emptyChart();
    chart.editor = vi.fn(() => Promise.resolve('note'));
    chart.setTool('text');
    chart.onPointerDown(at(300, 200));
    chart.onPointerUp(at(300, 200));
    chart.onPointerDown(at(500, 200));
    chart.onPointerUp(at(500, 200));
    await vi.waitFor(() => expect(chart.listDrawings()).toMatchObject([{ kind: 'text', text: 'note' }]));
    expect(chart.editor).toHaveBeenCalledTimes(1);
    expect(chart.time.x(chart.timeToIndex(chart.listDrawings()[0].t))).toBeCloseTo(300, -1);
  });

  it('drops a waiting note when another tool is picked', async () => {
    const chart = await emptyChart();
    chart.editor = vi.fn(() => Promise.resolve('note'));
    chart.setTool('text');
    chart.onPointerDown(at(300, 200));
    chart.setTool('cursor');
    await vi.dynamicImportSettled();
    expect(chart.editor).not.toHaveBeenCalled();
  });
});
