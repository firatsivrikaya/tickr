// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Chart } from '../chart/Chart';
import type { Drawing } from '../chart/drawings';
import { lightTheme } from '../chart/theme';
import { editDrawing } from './drawingSettings';

function setup(start: Drawing) {
  let drawing = start;
  const chart = {
    colors: lightTheme,
    getDrawing: () => structuredClone(drawing),
    updateDrawing: (_id: string, change: (d: Drawing) => Drawing) => (drawing = change(structuredClone(drawing))),
  } as unknown as Chart;
  document.body.innerHTML = '<dialog><h3></h3><div class="prompt-fields"></div></dialog>';
  const dialog = document.querySelector('dialog')!;
  const remember = vi.fn();
  const done = editDrawing({ chart, dialog, remember }, start.id);
  const field = (label: string) => [...dialog.querySelectorAll('.prompt-field')].find((row) => row.textContent!.startsWith(label))!;
  const ok = async () => {
    dialog.returnValue = 'ok';
    dialog.dispatchEvent(new Event('close'));
    await done;
    return drawing;
  };
  return { field, ok, remember };
}

const trend: Drawing = { id: 't', kind: 'trend', t1: 1, p1: 10.123, t2: 2, p2: 20.456 };

describe('a line’s settings', () => {
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
  });

  it('sets its ends and stats, and remembers them for the next one', async () => {
    const { field, ok, remember } = setup(trend);
    field('#2 end').querySelector('select')!.value = 'extend';
    const boxes = [...field('Stats').querySelectorAll('input')];
    boxes[1].checked = true;
    boxes[3].checked = true;
    const style = { ends: ['plain', 'extend'], stats: ['percent', 'angle'] };
    expect(await ok()).toEqual({ ...trend, style });
    expect(remember).toHaveBeenCalledWith('trend', style);
  });

  it('starts from what the line has and can clear it', async () => {
    const { field, ok } = setup({ ...trend, kind: 'ray', style: { stats: ['price'] } });
    expect(field('#2 end').querySelector('select')!.value).toBe('extend');
    const [price] = field('Stats').querySelectorAll('input');
    expect(price.checked).toBe(true);
    price.checked = false;
    expect((await ok()).style?.stats).toEqual([]);
  });

  it('changes nothing on OK without an edit', async () => {
    const { ok, remember } = setup(trend);
    expect(await ok()).toEqual(trend);
    expect(remember).not.toHaveBeenCalled();
  });

  it('offers ends and stats only on lines', () => {
    const { field } = setup({ id: 'r', kind: 'rect', t1: 1, p1: 1, t2: 2, p2: 2 });
    expect(field('Stats')).toBeUndefined();
  });
});
