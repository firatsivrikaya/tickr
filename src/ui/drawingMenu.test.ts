import { expect, it, vi } from 'vitest';
import type { Drawing } from '../chart/drawings';
import { drawingMenu, type DrawingMenuHost } from './drawingMenu';

function menuOf(drawings: Drawing[]) {
  let all = drawings;
  const remember = vi.fn();
  const chart = {
    getDrawing: (id: string) => all.find((d) => d.id === id),
    updateDrawings: (ids: string[], change: (d: Drawing) => Drawing) => {
      all = all.map((d) => (ids.includes(d.id) ? change(d) : d));
    },
  };
  const host = { chart, frames: 'separator', alertOn: () => undefined, remember } as unknown as DrawingMenuHost;
  const items = drawingMenu(host, drawings.map((d) => d.id));
  const find = (name: string) => items.find((i) => i !== 'separator' && (('label' in i && i.label === name) || ('caption' in i && i.caption === name))) as never;
  return { find, all: () => all };
}

it('changes several drawings at once, each only where it can be', () => {
  const line = { id: 'a', kind: 'hline', price: 1, style: { width: 2 } } as Drawing;
  const fib = { id: 'b', kind: 'fib', t1: 0, p1: 1, t2: 1, p2: 2 } as Drawing;
  const { find, all } = menuOf([line, fib]);
  const color = find('Color') as { pick(v: string): void };
  color.pick('#ff0000');
  expect(all().map((d) => d.style)).toEqual([{ width: 2, color: '#ff0000' }, undefined]);
  expect((find('Width') as { selected?: string }).selected).toBeUndefined();
  (find('Lock') as { action(): void }).action();
  expect(all().every((d) => d.locked)).toBe(true);
  expect(find('Delete 2 drawings')).toBeTruthy();
  expect(find('Settings…')).toBeUndefined();
});

it('locks the rest when only some are locked', () => {
  const at = (id: string, locked?: true) => ({ id, kind: 'hline', price: 1, locked }) as Drawing;
  expect(menuOf([at('a', true), at('b')]).find('Lock')).toBeTruthy();
  expect(menuOf([at('a', true), at('b', true)]).find('Unlock')).toBeTruthy();
});
