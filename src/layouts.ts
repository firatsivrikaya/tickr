export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface LayoutDef {
  label: string;
  cells: Rect[];
}

const r = (x: number, y: number, w: number, h: number): Rect => ({ x, y, w, h });
const third = 1 / 3;

const FIXED = {
  '1': { label: 'Single chart', cells: [r(0, 0, 1, 1)] },
  '2v': { label: 'Two side by side', cells: [r(0, 0, 0.5, 1), r(0.5, 0, 0.5, 1)] },
  '2h': { label: 'Two stacked', cells: [r(0, 0, 1, 0.5), r(0, 0.5, 1, 0.5)] },
  '3': {
    label: 'Three, large left',
    cells: [r(0, 0, 0.6, 1), r(0.6, 0, 0.4, 0.5), r(0.6, 0.5, 0.4, 0.5)],
  },
  '3r': {
    label: 'Three, large right',
    cells: [r(0, 0, 0.4, 0.5), r(0.4, 0, 0.6, 1), r(0, 0.5, 0.4, 0.5)],
  },
  '3t': {
    label: 'Three, large top',
    cells: [r(0, 0, 1, 0.6), r(0, 0.6, 0.5, 0.4), r(0.5, 0.6, 0.5, 0.4)],
  },
  '3b': {
    label: 'Three, large bottom',
    cells: [r(0, 0, 0.5, 0.4), r(0.5, 0, 0.5, 0.4), r(0, 0.4, 1, 0.6)],
  },
  '3v': {
    label: 'Three columns',
    cells: [r(0, 0, third, 1), r(third, 0, third, 1), r(2 * third, 0, third, 1)],
  },
  '3h': {
    label: 'Three rows',
    cells: [r(0, 0, 1, third), r(0, third, 1, third), r(0, 2 * third, 1, third)],
  },
} satisfies Record<string, LayoutDef>;

function grid(count: number): LayoutDef {
  const rows = count <= 8 ? 2 : count <= 12 ? 3 : 4;
  const perRow = Array.from({ length: rows }, (_, i) => Math.floor(count / rows) + (i < count % rows ? 1 : 0));
  const cells = perRow.flatMap((n, row) => Array.from({ length: n }, (_, i) => r(i / n, row / rows, 1 / n, 1 / rows)));
  return { label: `${count} charts`, cells };
}

const GRIDS = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [String(i + 4), grid(i + 4)])) as Record<
  `${4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15 | 16}`,
  LayoutDef
>;

export const LAYOUTS: Record<keyof typeof FIXED | keyof typeof GRIDS, LayoutDef> = { ...FIXED, ...GRIDS };
export type Layout = keyof typeof LAYOUTS;
export const isLayout = (value: unknown): value is Layout => typeof value === 'string' && Object.hasOwn(LAYOUTS, value);
export const paneCount = (layout: Layout) => LAYOUTS[layout].cells.length;
export const MAX_PANES = 16;

// A straight line between charts. Moving it resizes every chart that touches it.
export interface Divider {
  axis: 'x' | 'y';
  at: number;
  before: number[];
  after: number[];
}

const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;
const SIDES = { x: ['x', 'w', 'y', 'h'], y: ['y', 'h', 'x', 'w'] } as const;

export function dividers(layout: Layout): Divider[] {
  const { cells } = LAYOUTS[layout];
  const found: Divider[] = [];
  for (const axis of ['x', 'y'] as const) {
    const [start, size, across, length] = SIDES[axis];
    const places = cells.map((c) => c[start]).filter((v, i, all) => v > 0 && all.findIndex((o) => near(o, v)) === i);
    for (const at of places.sort((a, b) => a - b)) {
      const touching = cells
        .map((c, i) => ({ c, i, after: near(c[start], at) }))
        .filter(({ c, after }) => after || near(c[start] + c[size], at))
        .sort((a, b) => a.c[across] - b.c[across]);
      let end = -1;
      for (const { c, i, after } of touching) {
        if (c[across] > end + 1e-6) {
          found.push({ axis, at, before: [], after: [] });
        }
        found[found.length - 1][after ? 'after' : 'before'].push(i);
        end = Math.max(end, c[across] + c[length]);
      }
    }
  }
  return found;
}

export function placeCells(layout: Layout, splits: readonly number[] | null, lines = dividers(layout)): Rect[] {
  const cells = LAYOUTS[layout].cells.map(() => ({ x: 0, y: 0, x2: 1, y2: 1 }));
  lines.forEach((line, i) => {
    const at = splits?.[i] ?? line.at;
    line.after.forEach((k) => (cells[k][line.axis] = at));
    line.before.forEach((k) => (cells[k][line.axis === 'x' ? 'x2' : 'y2'] = at));
  });
  return cells.map((c) => r(c.x, c.y, c.x2 - c.x, c.y2 - c.y));
}

export function parseSplits(raw: unknown, layout: Layout): number[] | null {
  const lines = dividers(layout);
  if (!Array.isArray(raw) || raw.length !== lines.length || !raw.every(Number.isFinite)) {
    return null;
  }
  return placeCells(layout, raw, lines).every((c) => c.w > 0.01 && c.h > 0.01) ? raw : null;
}

export function moveDivider(layout: Layout, splits: readonly number[] | null, index: number, to: number, least: number): number[] {
  const lines = dividers(layout);
  const cells = placeCells(layout, splits, lines);
  const { axis, before, after } = lines[index];
  const [start, size] = SIDES[axis];
  const low = Math.max(...before.map((k) => cells[k][start])) + least;
  const high = Math.min(...after.map((k) => cells[k][start] + cells[k][size])) - least;
  const next = lines.map((line, i) => splits?.[i] ?? line.at);
  if (low <= high) {
    next[index] = Math.min(high, Math.max(low, to));
  }
  return next;
}

export function layoutIcon(layout: Layout) {
  const rects = LAYOUTS[layout].cells
    .map((c) => `<rect x="${c.x * 20 + 0.6}" y="${c.y * 14 + 0.6}" width="${c.w * 20 - 1.2}" height="${c.h * 14 - 1.2}" rx="1"/>`)
    .join('');
  return `<svg viewBox="0 0 20 14" aria-hidden="true">${rects}</svg>`;
}

export type DropZone = 'center' | 'left' | 'right' | 'top' | 'bottom';
export type DropSlot = number | 'new';

export interface DropPlan {
  layout: Layout;
  slots: DropSlot[];
}

export function zoneAt(fx: number, fy: number, edge = 0.25): DropZone {
  const distances: [DropZone, number][] = [
    ['left', fx],
    ['right', 1 - fx],
    ['top', fy],
    ['bottom', 1 - fy],
  ];
  const [zone, d] = distances.reduce((best, cur) => (cur[1] < best[1] ? cur : best));
  return d < edge ? zone : 'center';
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
