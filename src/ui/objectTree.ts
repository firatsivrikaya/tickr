export interface TreeIndicator {
  uid: string;
  label: string;
  hidden: boolean;
}

export interface TreeDrawing {
  id: string;
  label: string;
  detail: string;
  icon: string;
  hidden: boolean;
  locked: boolean;
}

export interface ObjectTreeState {
  indicators: TreeIndicator[];
  drawings: TreeDrawing[];
  selected: string | null;
  drawingsHidden: boolean;
}

export type IndicatorAct = 'toggle' | 'settings' | 'remove';
export type DrawingAct = 'select' | 'toggle' | 'lock' | 'remove';

export interface ObjectTreeOptions {
  onIndicator(uid: string, act: IndicatorAct): void;
  onReorderIndicators(uids: string[]): void;
  onDrawing(id: string, act: DrawingAct): void;
  onRemoveDrawings(): void;
  onShowDrawings(): void;
}

const ICONS = {
  eye: '<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>',
  hidden: '<path d="M2 2l12 12M6.4 3.7A6.7 6.7 0 0 1 8 3.5C12.1 3.5 14.5 8 14.5 8a11 11 0 0 1-1.8 2.4M4.1 5A11 11 0 0 0 1.5 8S3.9 12.5 8 12.5a6.6 6.6 0 0 0 3-.7"/>',
  settings: '<circle cx="8" cy="8" r="2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"/>',
  locked: '<rect x="3.5" y="7" width="9" height="6.5" rx="1"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>',
  unlocked: '<rect x="3.5" y="7" width="9" height="6.5" rx="1"/><path d="M5.5 7V5a2.5 2.5 0 0 1 4.9-.7"/>',
  remove: '<path d="M4 4l8 8M12 4l-8 8"/>',
};

const svg = (body: string) => `<svg viewBox="0 0 16 16" aria-hidden="true">${body}</svg>`;
const button = (act: string, title: string, icon: keyof typeof ICONS, on = false) =>
  `<button class="icon-btn${on ? ' on' : ''}" data-act="${act}" title="${title}" aria-label="${title}">${svg(ICONS[icon])}</button>`;

// Everything on the active chart: its indicators and drawings, each with show/hide, and for drawings, lock and select.
export class ObjectTree {
  private readonly indicators: HTMLUListElement;
  private readonly drawings: HTMLUListElement;
  private readonly indicatorCount: HTMLElement;
  private readonly drawingCount: HTMLElement;
  private readonly clear: HTMLButtonElement;
  private readonly notice: HTMLElement;

  constructor(
    root: HTMLElement,
    opts: ObjectTreeOptions,
  ) {
    root.innerHTML =
      '<div class="ot-head">Indicators <span class="ot-count"></span></div><ul class="ot-list" data-list="indicators"></ul>' +
      '<div class="ot-head">Drawings <span class="ot-count"></span>' +
      '<button class="btn" data-act="clear" title="Remove every drawing on this symbol">Remove all</button></div>' +
      '<p class="ot-notice" hidden>All drawings are hidden. <button class="link" data-act="show">Show them</button></p>' +
      '<ul class="ot-list" data-list="drawings"></ul>';
    this.indicators = root.querySelector('[data-list=indicators]')!;
    this.drawings = root.querySelector('[data-list=drawings]')!;
    [this.indicatorCount, this.drawingCount] = root.querySelectorAll<HTMLElement>('.ot-count');
    this.clear = root.querySelector('[data-act=clear]')!;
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
      const row = target.closest<HTMLElement>('li[data-id]');
      if (!row) {
        return;
      }
      const id = row.dataset.id!;
      if (row.parentElement === this.indicators) {
        if (act === 'toggle' || act === 'settings' || act === 'remove') {
          opts.onIndicator(id, act);
        } else {
          opts.onIndicator(id, 'settings');
        }
      } else if (act === 'toggle' || act === 'lock' || act === 'remove') {
        opts.onDrawing(id, act);
      } else {
        opts.onDrawing(id, 'select');
      }
    });
    this.dragToReorder(opts);
  }

  // Indicator rows move under the pointer as they're dragged, so the list shows the order a drop gives; Escape puts
  // them back.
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

  render(state: ObjectTreeState) {
    this.indicatorCount.textContent = String(state.indicators.length);
    this.indicators.replaceChildren(
      ...state.indicators.map((ind) => {
        const li = this.row(ind.uid, ind.hidden, false);
        li.draggable = true;
        li.innerHTML =
          '<span class="ot-name"></span>' +
          button('toggle', ind.hidden ? 'Show' : 'Hide', ind.hidden ? 'hidden' : 'eye', ind.hidden) +
          button('settings', 'Settings', 'settings') +
          button('remove', 'Remove', 'remove');
        li.querySelector('.ot-name')!.textContent = ind.label;
        return li;
      }),
    );
    this.indicators.classList.toggle('empty', state.indicators.length === 0);

    this.drawingCount.textContent = String(state.drawings.length);
    this.clear.hidden = state.drawings.length === 0;
    this.notice.hidden = !state.drawingsHidden || state.drawings.length === 0;
    // Newest first, the order they stack on the chart.
    this.drawings.replaceChildren(
      ...state.drawings
        .slice()
        .reverse()
        .map((d) => {
          const li = this.row(d.id, d.hidden, d.id === state.selected);
          li.innerHTML =
            `<span class="ot-icon">${d.icon}</span><span class="ot-name"><span></span><small></small></span>` +
            button('toggle', d.hidden ? 'Show' : 'Hide', d.hidden ? 'hidden' : 'eye', d.hidden) +
            button('lock', d.locked ? 'Unlock' : 'Lock', d.locked ? 'locked' : 'unlocked', d.locked) +
            button('remove', 'Delete', 'remove');
          li.querySelector('.ot-name span')!.textContent = d.label;
          li.querySelector('.ot-name small')!.textContent = d.detail;
          return li;
        }),
    );
    this.drawings.classList.toggle('empty', state.drawings.length === 0);
  }

  select(id: string | null) {
    for (const li of this.drawings.querySelectorAll<HTMLElement>('li')) {
      li.classList.toggle('selected', li.dataset.id === id);
    }
  }

  private row(id: string, hidden: boolean, selected: boolean) {
    const li = document.createElement('li');
    li.dataset.id = id;
    li.classList.toggle('dim', hidden);
    li.classList.toggle('selected', selected);
    return li;
  }
}
