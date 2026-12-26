import { LAYOUTS, MAX_PANES, rect as r, type DropZone, type Layout, type LayoutDef, type Rect } from './layouts';

export type DropSlot = number | 'new';

export interface DropPlan {
  layout: Layout;
  slots: DropSlot[];
}

function splitRect(cell: Rect, zone: Exclude<DropZone, 'center'>): [kept: Rect, added: Rect] {
  const { x, y, w, h } = cell;
  if (zone === 'left') {
    return [r(x + w / 2, y, w / 2, h), r(x, y, w / 2, h)];
  }
  if (zone === 'right') {
    return [r(x, y, w / 2, h), r(x + w / 2, y, w / 2, h)];
  }
  if (zone === 'top') {
    return [r(x, y + h / 2, w, h / 2), r(x, y, w, h / 2)];
  }
  return [r(x, y, w, h / 2), r(x, y + h / 2, w, h / 2)];
}

const mismatch = (a: Rect, b: Rect) =>
  Math.abs(a.x + a.w / 2 - (b.x + b.w / 2)) + Math.abs(a.y + a.h / 2 - (b.y + b.h / 2)) + Math.abs(a.w - b.w) + Math.abs(a.h - b.h);

function* permutations(n: number, prefix: number[] = []): Generator<number[]> {
  if (prefix.length === n) {
    yield prefix;
  }
  for (let i = 0; i < n; i++) {
    if (!prefix.includes(i)) {
      yield* permutations(n, [...prefix, i]);
    }
  }
}

function readingOrder(rects: Rect[]) {
  return rects
    .map((rect, i) => ({ i, cy: rect.y + rect.h / 2, cx: rect.x + rect.w / 2 }))
    .sort((a, b) => a.cy - b.cy || a.cx - b.cx)
    .map((p) => p.i);
}

export function planDrop(layout: Layout, target: number, zone: DropZone): DropPlan | null {
  const cells = LAYOUTS[layout].cells;
  if (zone === 'center' || cells.length >= MAX_PANES || !cells[target]) {
    return null;
  }
  const [kept, added] = splitRect(cells[target], zone);
  const wanted = cells.map((c, i) => (i === target ? kept : c)).concat(added);
  const items: DropSlot[] = [...cells.map((_, i) => i), 'new'];
  let best: { plan: DropPlan; cost: number } | null = null;
  for (const [name, def] of Object.entries(LAYOUTS) as [Layout, LayoutDef][]) {
    if (def.cells.length !== wanted.length) {
      continue;
    }
    const orders = wanted.length > 4 ? [readingOrder(wanted)] : permutations(wanted.length);
    for (const order of orders) {
      const cost = order.reduce((sum, item, slot) => sum + mismatch(def.cells[slot], wanted[item]), 0);
      if (!best || cost < best.cost - 1e-9) {
        best = { plan: { layout: name, slots: order.map((i) => items[i]) }, cost };
      }
    }
  }
  return best?.plan ?? null;
}

const centreDistance = (a: Rect, b: Rect) => Math.hypot(a.x + a.w / 2 - (b.x + b.w / 2), a.y + a.h / 2 - (b.y + b.h / 2));

export function planClose(layout: Layout, closed: number): DropPlan | null {
  const cells = LAYOUTS[layout].cells;
  if (cells.length < 2 || !cells[closed]) {
    return null;
  }
  const remaining = cells.map((c, i) => ({ c, i })).filter((p) => p.i !== closed);
  let best: { plan: DropPlan; cost: number } | null = null;
  for (const [name, def] of Object.entries(LAYOUTS) as [Layout, LayoutDef][]) {
    if (def.cells.length !== remaining.length) {
      continue;
    }
    const orders = remaining.length > 4 ? [readingOrder(remaining.map((p) => p.c))] : permutations(remaining.length);
    for (const order of orders) {
      const cost = order.reduce((sum, item, slot) => sum + centreDistance(def.cells[slot], remaining[item].c), 0);
      if (!best || cost < best.cost - 1e-9) {
        best = { plan: { layout: name, slots: order.map((i) => remaining[i].i) }, cost };
      }
    }
  }
  return best?.plan ?? null;
}
