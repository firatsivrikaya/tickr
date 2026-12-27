import {
  DRAWING_COLORS,
  drawingPrices,
  flipPosition,
  isNote,
  isPosition,
  labelable,
  styleable,
  type DashStyle,
  type Drawing,
  type DrawingKind,
  type DrawingStyle,
} from '../chart/drawings';
import type { Chart } from '../chart/Chart';
import { alertTargets, type AlertTarget } from '../drawingAlerts';
import { groupItems, loadGroups, newName, saveGroups } from '../drawingGroups';
import type { MenuItem } from './contextMenu';

export interface DrawingMenuHost {
  chart: Chart;
  symbol: string;
  frames: MenuItem;
  edit(id: string): void;
  size(id: string): void;
  remember(kind: DrawingKind, patch: DrawingStyle): void;
  alertOn(d: Drawing, target: AlertTarget): string | undefined;
  editAlert(id: string): void;
  addAlert(d: Drawing, target: AlertTarget): void;
  prompt(title: string, initial: string, action: string): Promise<string | null>;
  onGroups(): void;
}

const uncolored = (d: Drawing) => d.kind === 'fib' || d.kind === 'fibext';

function shared<T>(values: (T | undefined)[]) {
  return values.every((v) => v === values[0]) ? values[0] : undefined;
}

export function drawingMenu(host: DrawingMenuHost, ids: string[]): MenuItem[] {
  const drawings = ids.flatMap((id) => host.chart.getDrawing(id) ?? []);
  const [only] = drawings.length === 1 ? drawings : [];
  const locked = drawings.every((d) => d.locked);
  return [
    ...(only ? ownItems(host, only) : [{ heading: `${drawings.length} drawings` }]),
    { label: 'Clone', action: () => host.chart.cloneDrawings(ids) },
    { label: locked ? 'Unlock' : 'Lock', action: () => host.chart.updateDrawings(ids, (d) => ({ ...d, locked: !locked || undefined })) },
    ...(only ? [] : [{ label: 'Group…', action: () => void group(host, ids) }]),
    host.frames,
    ...styleItems(host, drawings.filter((d) => styleable(d.kind))),
    ...(only ? alertItems(host, only) : []),
    'separator',
    {
      label: only ? 'Delete drawing' : `Delete ${drawings.length} drawings`,
      hint: locked ? 'Locked' : 'Del',
      danger: true,
      disabled: locked,
      action: () => host.chart.deleteDrawings(ids),
    },
  ];
}

function ownItems({ chart, edit, size }: DrawingMenuHost, d: Drawing): MenuItem[] {
  const items: MenuItem[] = [];
  if (isNote(d) && !d.locked) {
    items.push({ label: 'Edit text…', action: () => chart.editText(d.id) });
  }
  if (isPosition(d)) {
    items.push(
      { label: 'Position size…', action: () => size(d.id) },
      { label: `Flip to ${d.kind === 'long' ? 'short' : 'long'}`, action: () => chart.updateDrawing(d.id, (x) => (isPosition(x) ? flipPosition(x) : x)) },
      'separator',
    );
  }
  if ((drawingPrices(d).length || labelable(d.kind) || styleable(d.kind)) && !d.locked) {
    items.push({ label: 'Settings…', action: () => edit(d.id) });
  }
  return items;
}

function styleItems({ chart, remember }: DrawingMenuHost, drawings: Drawing[]): MenuItem[] {
  if (!drawings.length) {
    return [];
  }
  const restyle = (own: Drawing[], patch: DrawingStyle) => {
    chart.updateDrawings(own.map((d) => d.id), (d) => ({ ...d, style: { ...d.style, ...patch } }));
    for (const kind of new Set(own.map((d) => d.kind))) {
      remember(kind, patch);
    }
  };
  const colored = drawings.filter((d) => !uncolored(d));
  const lines = drawings.filter((d) => !isNote(d));
  const width = shared(drawings.map((d) => d.style?.width));
  const items: MenuItem[] = ['separator'];
  if (colored.length) {
    items.push({
      caption: 'Color',
      choices: DRAWING_COLORS.map((color) => ({ value: color, color })),
      selected: shared(colored.map((d) => d.style?.color)),
      anyColor: true,
      pick: (color) => restyle(colored, { color }),
    });
  }
  items.push({
    caption: lines.length ? 'Width' : 'Size',
    choices: [1, 2, 3, 4].map((w) => ({ value: String(w), label: String(w) })),
    selected: width === undefined ? undefined : String(width),
    pick: (w) => restyle(drawings, { width: Number(w) }),
  });
  if (lines.length) {
    items.push({
      caption: 'Line',
      choices: [
        { value: 'solid', label: '—', title: 'Solid' },
        { value: 'dashed', label: '- -', title: 'Dashed' },
        { value: 'dotted', label: '···', title: 'Dotted' },
      ],
      selected: shared(lines.map((d) => d.style?.dash ?? 'solid')),
      pick: (dash) => restyle(lines, { dash: dash as DashStyle }),
    });
  }
  return items;
}

function alertItems({ alertOn, editAlert, addAlert }: DrawingMenuHost, d: Drawing): MenuItem[] {
  const targets = alertTargets(d);
  const items = targets.map((target): MenuItem => {
    const existing = alertOn(d, target);
    const on = targets.length > 1 ? ` on ${target.label}` : '';
    return {
      label: existing ? `Edit alert${on}…` : `Add alert${on}…`,
      action: () => (existing ? editAlert(existing) : addAlert(d, target)),
    };
  });
  return items.length ? ['separator', ...items] : [];
}

async function group({ chart, symbol, prompt, onGroups }: DrawingMenuHost, ids: string[]) {
  const name = (await prompt('New group', newName(loadGroups(symbol)), 'Create'))?.trim();
  if (name) {
    const existing = new Set(chart.listDrawings().map((d) => d.id));
    saveGroups(symbol, groupItems(loadGroups(symbol), { groups: [], drawings: ids }, name, existing));
    onGroups();
  }
}
