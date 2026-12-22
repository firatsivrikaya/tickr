import { formatPrice, pricePrecision } from '../chart/format';
import { isNote, isPosition, type Drawing } from '../chart/drawings';
import {
  groupItems,
  groupById,
  loadGroups,
  moveItems,
  newName,
  pickedItems,
  renameGroup,
  saveGroups,
  treeRows,
  ungroup,
  within,
  type DrawingGroups,
  type Picked,
  type TreeRow,
} from '../drawingGroups';
import type { Pane } from '../pane';
import { framesLabel } from '../frames';
import { showContextMenu, type MenuItem } from './contextMenu';
import { toolIcon, toolInfo } from './drawingTools';

export interface TreeIndicator {
  uid: string;
  label: string;
  hidden: boolean;
  away: string;
}

export interface ObjectTreeState {
  indicators: TreeIndicator[];
  drawingsHidden: boolean;
}

export type IndicatorAct = 'toggle' | 'settings' | 'remove';

export interface ObjectTreeOptions {
  pane(): Pick<Pane, 'symbol' | 'chart' | 'describeTime'>;
  prompt(title: string, initial: string, action?: string): Promise<string | null>;
  onIndicator(uid: string, act: IndicatorAct): void;
  onIndicatorMenu(uid: string, x: number, y: number): void;
  framesItem(ids: string[]): MenuItem;
  onReorderIndicators(uids: string[]): void;
  onRemoveDrawings(): void;
  onShowDrawings(): void;
}

function drawingStart(d: Drawing): number | null {
  if ('t1' in d) {
    return d.t1;
  }
  if (isPosition(d)) {
    return d.start;
  }
  if ('points' in d) {
    return d.points[0] ?? null;
  }
  if (isNote(d)) {
    return d.t;
  }
  return 'time' in d ? d.time : null;
}

function drawingDetail(d: Drawing, describeTime: (t: number) => string) {
  if (isNote(d)) {
    return d.text.split('\n')[0];
  }
  const price = (p: number) => formatPrice(p, pricePrecision(p));
  if (d.kind === 'hline') {
    return price(d.price);
  }
  const start = drawingStart(d);
  const when = start === null ? '' : describeTime(start);
  if (d.kind === 'hray') {
    return `${price(d.price)} · ${when}`;
  }
  if (isPosition(d)) {
    return `Entry ${price(d.entry)} · ${when}`;
  }
  return when;
}

const drawingName = (d: Drawing) => toolInfo(d.kind)?.label ?? (d.kind === 'long' ? 'Long position' : d.kind === 'short' ? 'Short position' : d.kind);

const ICONS = {
  eye: '<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>',
  hidden: '<path d="M2 2l12 12M6.4 3.7A6.7 6.7 0 0 1 8 3.5C12.1 3.5 14.5 8 14.5 8a11 11 0 0 1-1.8 2.4M4.1 5A11 11 0 0 0 1.5 8S3.9 12.5 8 12.5a6.6 6.6 0 0 0 3-.7"/>',
  settings: '<circle cx="8" cy="8" r="2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"/>',
  locked: '<rect x="3.5" y="7" width="9" height="6.5" rx="1"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>',
  unlocked: '<rect x="3.5" y="7" width="9" height="6.5" rx="1"/><path d="M5.5 7V5a2.5 2.5 0 0 1 4.9-.7"/>',
  remove: '<path d="M4 4l8 8M12 4l-8 8"/>',
  group: '<path d="M1.5 12.5v-9h4.2l1.5 2h7.3v7z"/>',
  fold: '<path d="M4 6l4 4 4-4"/>',
  unfold: '<path d="M6 4l4 4-4 4"/>',
};

const svg = (body: string) => `<svg viewBox="0 0 16 16" aria-hidden="true">${body}</svg>`;
const button = (act: string, title: string, icon: keyof typeof ICONS, on = false, off = false, also = '') =>
  `<button class="icon-btn${on ? ' on' : ''} ${also}" data-act="${act}" title="${title}" aria-label="${title}"${off ? ' disabled' : ''}>${svg(ICONS[icon])}</button>`;

export class ObjectTree {
  private readonly indicators: HTMLUListElement;
  private readonly drawings: HTMLUListElement;
  private readonly indicatorCount: HTMLElement;
  private readonly drawingCount: HTMLElement;
  private readonly clear: HTMLButtonElement;
  private readonly notice: HTMLElement;
  private readonly group: HTMLButtonElement;
  private readonly folded = new Set<string>();
  private selected = new Set<string>();
  private anchor = '';
  private held: DrawingGroups = { groups: [], members: {} };
  private list: Drawing[] = [];
  private rows: TreeRow<Drawing>[] = [];

  constructor(
    root: HTMLElement,
    private readonly opts: ObjectTreeOptions,
  ) {
    root.innerHTML =
      '<div class="ot-head">Indicators <span class="ot-count"></span></div><ul class="ot-list" data-list="indicators"></ul>' +
      '<div class="ot-head">Drawings <span class="ot-count"></span>' +
      '<button class="btn" data-act="group" title="Put the selected drawings in a group (Ctrl or Shift selects several)">Group</button>' +
      '<button class="btn" data-act="clear" title="Remove every unlocked drawing on this symbol">Remove all</button></div>' +
      '<p class="ot-notice" hidden>All drawings are hidden. <button class="link" data-act="show">Show them</button></p>' +
      '<ul class="ot-list" data-list="drawings"></ul>';
    this.indicators = root.querySelector('[data-list=indicators]')!;
    this.drawings = root.querySelector('[data-list=drawings]')!;
    [this.indicatorCount, this.drawingCount] = root.querySelectorAll<HTMLElement>('.ot-count');
    this.clear = root.querySelector('[data-act=clear]')!;
    this.group = root.querySelector('[data-act=group]')!;
    this.notice = root.querySelector('.ot-notice')!;
    root.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const act = target.closest<HTMLElement>('[data-act]')?.dataset.act;
      if (act === 'clear') {
        return opts.onRemoveDrawings();
      }
      if (act === 'show') {
        return opts.onShowDrawings();
      }
      if (act === 'group' && target.closest('.ot-head')) {
        return void this.createGroup(this.picked());
      }
      const row = target.closest<HTMLElement>('li[data-id]');
      if (!row) {
        return;
      }
      const id = row.dataset.id!;
      if (row.parentElement === this.indicators) {
        return opts.onIndicator(id, act === 'toggle' || act === 'remove' ? act : 'settings');
      }
      this.onDrawingRow(id, act, e);
    });
    this.indicators.addEventListener('contextmenu', (e) => {
      const uid = (e.target as HTMLElement).closest<HTMLElement>('li[data-id]')?.dataset.id;
      if (uid) {
        e.preventDefault();
        opts.onIndicatorMenu(uid, e.clientX, e.clientY);
      }
    });
    this.drawings.addEventListener('contextmenu', (e) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>('li[data-id]')?.dataset.id;
      if (id) {
        e.preventDefault();
        this.openMenu(id, e.clientX, e.clientY);
      }
    });
    this.dragToGroup();
    this.dragToReorder(opts);
  }

  private dragToReorder(opts: ObjectTreeOptions) {
    const list = this.indicators;
    let dragged: HTMLElement | null = null;
    let before: Element[] = [];
    let dropped = false;
    list.addEventListener('dragstart', (e) => {
      dragged = (e.target as HTMLElement).closest('li');
      before = [...list.children];
      dropped = false;
      e.dataTransfer?.setData('text/plain', '');
      dragged?.classList.add('dragging');
    });
    list.addEventListener('dragover', (e) => {
      if (!dragged) {
        return;
      }
      e.preventDefault();
      const row = (e.target as HTMLElement).closest('li');
      if (!row || row === dragged) {
        return;
      }
      const box = row.getBoundingClientRect();
      if (e.clientY > box.top + box.height / 2) {
        row.after(dragged);
      } else {
        row.before(dragged);
      }
    });
    list.addEventListener('drop', (e) => {
      e.preventDefault();
      dropped = true;
    });
    list.addEventListener('dragend', () => {
      dragged?.classList.remove('dragging');
      dragged = null;
      if (!dropped) {
        list.replaceChildren(...before);
        return;
      }
      opts.onReorderIndicators([...list.children].map((li) => (li as HTMLElement).dataset.id!));
    });
  }

  private idsOf(row: TreeRow<Drawing>) {
    return row.kind === 'group' ? row.drawings.map((d) => d.id) : [row.drawing.id];
  }

  private rowOf(id: string) {
    return this.rows.find((r) => (r.kind === 'group' ? r.group.id : r.drawing.id) === id);
  }

  private onDrawingRow(id: string, act: string | undefined, e: MouseEvent) {
    const row = this.rowOf(id);
    if (!row) {
      return;
    }
    const { chart } = this.opts.pane();
    const ids = this.idsOf(row);
    const all = row.kind === 'group' ? row.drawings : [row.drawing];
    if (act === 'fold') {
      if (!this.folded.delete(id)) {
        this.folded.add(id);
      }
      this.renderDrawings();
    } else if (act === 'toggle') {
      const hidden = all.every((d) => d.hidden) ? undefined : true;
      chart.updateDrawings(ids, (d) => ({ ...d, hidden }));
    } else if (act === 'lock') {
      const locked = all.every((d) => d.locked) ? undefined : true;
      chart.updateDrawings(ids, (d) => ({ ...d, locked }));
    } else if (act === 'remove') {
      chart.deleteDrawings(ids);
    } else if (act === 'group') {
      const box = (e.target as HTMLElement).closest('button')!.getBoundingClientRect();
      this.openMenu(id, box.left, box.bottom);
    } else {
      this.pick(id, ids, e);
    }
  }

  private pick(id: string, ids: string[], e: MouseEvent) {
    const index = (key: string) => this.rows.findIndex((r) => r === this.rowOf(key));
    if (e.shiftKey && index(this.anchor) >= 0) {
      const [from, to] = [index(this.anchor), index(id)].sort((a, b) => a - b);
      this.selected = new Set(this.rows.slice(from, to + 1).flatMap((r) => this.idsOf(r)));
    } else {
      this.anchor = id;
      const add = e.ctrlKey || e.metaKey;
      const on = add && ids.every((d) => this.selected.has(d));
      this.selected = new Set(add ? [...this.selected].filter((d) => !ids.includes(d)).concat(on ? [] : ids) : ids);
    }
    this.markSelected();
    this.opts.pane().chart.selectDrawings([...this.selected]);
  }

  private picked() {
    return pickedItems(this.held, this.list, this.selected);
  }

  private pickedWith(id: string): Picked {
    const picked = this.picked();
    if (picked.groups.includes(id) || picked.drawings.includes(id)) {
      return picked;
    }
    return groupById(this.held, id) ? { groups: [id], drawings: [] } : { groups: [], drawings: [id] };
  }

  private change(next: DrawingGroups) {
    saveGroups(this.opts.pane().symbol, next);
    this.renderDrawings();
  }

  private async createGroup(items: Picked) {
    const { symbol } = this.opts.pane();
    const name = (await this.opts.prompt('New group', newName(this.held), 'Create'))?.trim();
    if (name && symbol === this.opts.pane().symbol) {
      this.change(groupItems(loadGroups(symbol), items, name, new Set(this.list.map((d) => d.id))));
    }
  }

  private async rename(id: string) {
    const { symbol } = this.opts.pane();
    const name = (await this.opts.prompt('Rename group', groupById(this.held, id)?.name ?? ''))?.trim();
    if (name && symbol === this.opts.pane().symbol) {
      this.change(renameGroup(loadGroups(symbol), id, name));
    }
  }

  private openMenu(id: string, x: number, y: number) {
    const items = this.pickedWith(id);
    const homes = new Set([...items.groups.map((g) => groupById(this.held, g)?.parent), ...items.drawings.map((d) => this.held.members[d])]);
    const path = (g: string): string => {
      const group = groupById(this.held, g)!;
      return group.parent === undefined ? group.name : `${path(group.parent)} / ${group.name}`;
    };
    const everything = treeRows(this.held, this.list, new Set());
    const targets = everything.flatMap((r) =>
      r.kind === 'group' && !items.groups.some((g) => within(this.held, r.group.id, g)) ? [r.group.id] : [],
    );
    const menu: MenuItem[] = [{ label: 'New group…', action: () => void this.createGroup(items) }];
    if (this.rowOf(id)?.kind === 'group') {
      menu.push(
        { label: 'Rename…', action: () => void this.rename(id) },
        { label: 'Ungroup', action: () => this.change(ungroup(this.held, id)) },
      );
    }
    if (targets.length) {
      menu.push({ heading: 'Move to' });
      const move = (to: string | undefined) => () => this.change(moveItems(this.held, items, to));
      for (const to of targets) {
        menu.push({ label: path(to), checked: homes.size === 1 && homes.has(to), action: move(to) });
      }
      menu.push({ label: 'No group', checked: homes.size === 1 && homes.has(undefined), action: move(undefined) });
    }
    const ids = [...items.drawings, ...everything.flatMap((r) => (r.kind === 'group' && items.groups.includes(r.group.id) ? this.idsOf(r) : []))];
    if (ids.length) {
      menu.push('separator', this.opts.framesItem(ids));
    }
    showContextMenu(x, y, menu);
  }

  private dragToGroup() {
    const list = this.drawings;
    let items: Picked | null = null;
    let over: HTMLElement | null = null;
    const mark = (li: HTMLElement | null) => {
      over?.classList.remove('drop');
      over = li;
      over?.classList.add('drop');
    };
    const rowAt = (e: DragEvent) => (e.target as HTMLElement).closest<HTMLElement>('li[data-id]');
    const homeAt = (li: HTMLElement | null) => {
      const row = li && this.rowOf(li.dataset.id!);
      return !row ? undefined : row.kind === 'group' ? row.group.id : this.held.members[row.drawing.id];
    };
    list.addEventListener('dragstart', (e) => {
      const li = rowAt(e);
      items = li && this.pickedWith(li.dataset.id!);
      e.dataTransfer?.setData('text/plain', '');
    });
    list.addEventListener('dragover', (e) => {
      const home = homeAt(rowAt(e));
      if (items && !items.groups.some((g) => within(this.held, home, g))) {
        e.preventDefault();
        mark(home === undefined ? null : list.querySelector<HTMLElement>(`li[data-id="${CSS.escape(home)}"]`));
      } else {
        mark(null);
      }
    });
    list.addEventListener('drop', (e) => {
      e.preventDefault();
      if (items) {
        this.change(moveItems(this.held, items, homeAt(rowAt(e))));
      }
    });
    list.addEventListener('dragend', () => {
      items = null;
      mark(null);
    });
  }

  render(state: ObjectTreeState) {
    this.indicatorCount.textContent = String(state.indicators.length);
    this.indicators.replaceChildren(
      ...state.indicators.map((ind) => {
        const li = this.row(ind.uid, ind.hidden || !!ind.away, false);
        li.draggable = true;
        li.innerHTML =
          '<span class="ot-name"></span>' +
          button('toggle', ind.hidden ? 'Show' : 'Hide', ind.hidden ? 'hidden' : 'eye', ind.hidden) +
          button('settings', 'Settings', 'settings') +
          button('remove', 'Remove', 'remove');
        li.querySelector('.ot-name')!.textContent = ind.away ? `${ind.label} · ${ind.away}` : ind.label;
        return li;
      }),
    );
    this.indicators.classList.toggle('empty', state.indicators.length === 0);

    this.renderDrawings();
    this.notice.hidden = !state.drawingsHidden || this.list.length === 0;
  }

  private renderDrawings() {
    const pane = this.opts.pane();
    this.held = loadGroups(pane.symbol);
    this.list = pane.chart.listDrawings().reverse();
    this.rows = treeRows(this.held, this.list, this.folded);
    this.drawingCount.textContent = String(this.list.length);
    this.clear.hidden = this.list.length === 0;
    this.drawings.replaceChildren(
      ...this.rows.map((r) => {
        const group = r.kind === 'group';
        const all = group ? r.drawings : [r.drawing];
        const hidden = all.every((d) => d.hidden);
        const locked = all.every((d) => d.locked);
        const li = this.row(group ? r.group.id : r.drawing.id, all.every((d) => d.hidden || !pane.chart.onTimeframe(d)), false);
        li.draggable = true;
        li.style.setProperty('--depth', String(r.depth));
        const lead = group
          ? button('fold', r.folded ? 'Open group' : 'Fold group', r.folded ? 'unfold' : 'fold', false, false, 'ot-fold')
          : `<span class="ot-icon">${toolIcon(r.drawing.kind)}</span>`;
        li.innerHTML =
          `${lead}<span class="ot-name"><span></span><small></small></span>` +
          button('group', group ? 'Group options' : 'Move to a group', 'group') +
          button('toggle', hidden ? 'Show' : 'Hide', hidden ? 'hidden' : 'eye', hidden) +
          button('lock', locked ? 'Unlock' : 'Lock', locked ? 'locked' : 'unlocked', locked) +
          button('remove', locked ? 'Unlock it to delete' : 'Delete', 'remove', false, locked);
        li.classList.toggle('ot-group', group);
        li.querySelector('.ot-name span')!.textContent = group ? r.group.name : drawingName(r.drawing);
        li.querySelector('.ot-name small')!.textContent = group
          ? String(all.length)
          : (r.drawing.frames ? `${framesLabel(r.drawing.frames)} · ` : '') + drawingDetail(r.drawing, (time) => pane.describeTime(time));
        return li;
      }),
    );
    this.drawings.classList.toggle('empty', this.list.length === 0);
    this.select(pane.chart.selectedDrawings);
  }

  select(ids: string[]) {
    const left = this.list.filter((d) => (d.hidden || !this.opts.pane().chart.onTimeframe(d)) && this.selected.has(d.id));
    this.selected = new Set(ids.length ? ids : left.length === this.selected.size ? left.map((d) => d.id) : []);
    this.markSelected();
  }

  private markSelected() {
    this.rows.forEach((row, i) => {
      this.drawings.children[i].classList.toggle('selected', this.idsOf(row).every((d) => this.selected.has(d)));
    });
    this.group.hidden = this.selected.size === 0;
  }

  private row(id: string, hidden: boolean, selected: boolean) {
    const li = document.createElement('li');
    li.dataset.id = id;
    li.classList.toggle('dim', hidden);
    li.classList.toggle('selected', selected);
    return li;
  }
}
