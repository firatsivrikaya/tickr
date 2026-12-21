// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Drawing } from '../chart/drawings';
import { saveDrawings } from '../store';
import { shownOn } from '../frames';
import { ObjectTree } from './objectTree';

const SYMBOL = 'NASDAQ:AAPL';

beforeEach(() => {
  const held = new Map<string, string>();
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => held.get(k) ?? null,
    setItem: (k: string, v: string) => held.set(k, v),
    removeItem: (k: string) => held.delete(k),
  });
});

function setup(drawings: Drawing[]) {
  let list = drawings;
  let selected: string[] = [];
  const chart = {
    listDrawings: () => structuredClone(list),
    onTimeframe: (d: Drawing) => shownOn(d.frames, '1h'),
    get selectedDrawings() {
      return selected;
    },
    selectDrawings: (ids: string[]) => (selected = ids),
    updateDrawings: (ids: string[], change: (d: Drawing) => Drawing) => (list = list.map((d) => (ids.includes(d.id) ? change(d) : d))),
    deleteDrawings: (ids: string[]) => (list = list.filter((d) => !ids.includes(d.id) || d.locked)),
  };
  const open = () => {
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    const tree = new ObjectTree(root, {
      pane: () => ({ symbol: SYMBOL, chart, describeTime: String }) as never,
      prompt: async () => 'Levels',
      onIndicator: () => {},
      onIndicatorMenu: () => {},
      framesItem: (ids) => ({ label: `Show ${ids.join()} on`, action: () => {} }),
      onReorderIndicators: () => {},
      onRemoveDrawings: () => {},
      onShowDrawings: () => {},
    });
    const render = () => tree.render({ indicators: [], drawingsHidden: false });
    render();
    const rows = () => [...root.querySelectorAll<HTMLElement>('[data-list=drawings] li')];
    return { root, render, rows, names: () => rows().map((li) => li.querySelector('.ot-name')!.textContent) };
  };
  return { open, list: () => list, selected: () => selected };
}

const line = (id: string, price: number): Drawing => ({ id, kind: 'hline', price });
const click = (el: Element, more: MouseEventInit = {}) => el.dispatchEvent(new MouseEvent('click', { bubbles: true, ...more }));

describe('the object tree', () => {
  it('groups the selected drawings, hides, locks and deletes them together, and keeps the group when another tab saves the drawings', async () => {
    const app = setup([line('a', 1), line('b', 2), line('c', 3)]);
    const { root, rows, names } = app.open();
    click(rows()[0]);
    click(rows()[1], { ctrlKey: true });
    expect(app.selected()).toEqual(['c', 'b']);
    click(root.querySelector('.ot-head [data-act=group]')!);
    await vi.waitFor(() => expect(rows()).toHaveLength(4));
    expect(names()[0]).toBe('Levels2');

    saveDrawings(SYMBOL, app.list());
    const again = app.open();
    expect(again.names()[0]).toBe('Levels2');

    click(again.rows()[0].querySelector('[data-act=toggle]')!);
    expect(app.list().map((d) => !!d.hidden)).toEqual([false, true, true]);
    again.render();
    click(again.rows()[0].querySelector('[data-act=lock]')!);
    expect(app.list().map((d) => !!d.locked)).toEqual([false, true, true]);
    again.render();
    expect(again.rows()[0].querySelector<HTMLButtonElement>('[data-act=remove]')!.disabled).toBe(true);
    click(again.rows()[0].querySelector('[data-act=lock]')!);
    again.render();
    click(again.rows()[0].querySelector('[data-act=remove]')!);
    expect(app.list().map((d) => d.id)).toEqual(['a']);
  });

  it('dims what isn’t shown on this timeframe, says where it is, and sets a whole folded group at once', async () => {
    const app = setup([{ ...line('a', 1), frames: { from: '1d' } }, line('b', 2)]);
    const { root, rows, names } = app.open();
    expect(rows().map((li) => li.classList.contains('dim'))).toEqual([false, true]);
    expect(names()[1]).toContain('1D and longer');
    click(rows()[0]);
    click(rows()[1], { ctrlKey: true });
    click(root.querySelector('.ot-head [data-act=group]')!);
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    click(rows()[0].querySelector('[data-act=fold]')!);
    rows()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true }));
    expect(document.querySelector('.ctx-menu')!.textContent).toContain('Show b,a on');
  });

  it('selects everything in a group from its row', async () => {
    const app = setup([line('a', 1), line('b', 2)]);
    const { root, rows } = app.open();
    click(rows()[0]);
    click(rows()[1], { shiftKey: true });
    click(root.querySelector('.ot-head [data-act=group]')!);
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    click(rows()[1]);
    expect(app.selected()).toEqual(['b']);
    click(rows()[0]);
    expect(app.selected()).toEqual(['b', 'a']);
  });
});
