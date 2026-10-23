export interface LegendText {
  text: string;
  color: string;
}

export interface LegendRow {
  uid: string;
  label: string;
  hidden: boolean;
  values: LegendText[];
  top?: number;
  actions?: LegendAction[];
}

export type LegendAction = 'toggle' | 'settings' | 'remove' | 'more';

const ICONS: Record<LegendAction | 'hidden', string> = {
  toggle: '<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>',
  hidden: '<path d="M2 2l12 12M6.4 3.7A6.7 6.7 0 0 1 8 3.5C12.1 3.5 14.5 8 14.5 8a11 11 0 0 1-1.8 2.4M4.1 5A11 11 0 0 0 1.5 8S3.9 12.5 8 12.5a6.6 6.6 0 0 0 3-.7"/>',
  settings: '<circle cx="8" cy="8" r="2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"/>',
  remove: '<path d="M4 4l8 8M12 4l-8 8"/>',
  more: '<circle cx="3.5" cy="8" r=".9" class="fill"/><circle cx="8" cy="8" r=".9" class="fill"/><circle cx="12.5" cy="8" r=".9" class="fill"/>',
};

const TITLES: Record<LegendAction, string> = { toggle: 'Hide', settings: 'Settings', remove: 'Remove', more: 'More' };

const TOUCH = matchMedia('(hover: none)');
// A phone either way up. Its legend keeps to names, and the fold opens every row's buttons instead of hiding the rows,
// as TradingView's app does.
const PHONE = matchMedia('(hover: none) and (max-width: 600px), (hover: none) and (max-height: 500px)');

const icon = (name: LegendAction | 'hidden') => `<svg viewBox="0 0 16 16" aria-hidden="true">${ICONS[name]}</svg>`;

interface RowElements {
  el: HTMLDivElement;
  label: HTMLSpanElement;
  values: HTMLSpanElement;
  toggle: HTMLButtonElement;
  key: string;
}

export class Legend {
  private readonly root: HTMLDivElement;
  private readonly header: HTMLDivElement;
  private readonly stack: HTMLDivElement;
  private readonly fold: HTMLButtonElement;
  private readonly rows = new Map<string, RowElements>();
  private headerKey = '';
  private focused: string | null = null;
  private foldKey = '';
  private inspecting = false;
  private open = false;
  collapsed = false;

  constructor(
    container: HTMLElement,
    private readonly onAction: (uid: string, action: LegendAction, x: number, y: number) => void,
    private readonly onContextMenu: (uid: string, x: number, y: number) => void,
    onCollapse: (collapsed: boolean) => void,
  ) {
    this.root = document.createElement('div');
    this.root.className = 'legend';
    this.header = document.createElement('div');
    this.header.className = 'lg-header';
    this.stack = document.createElement('div');
    this.stack.className = 'lg-stack';
    this.fold = document.createElement('button');
    this.fold.className = 'lg-fold';
    this.fold.hidden = true;
    this.root.append(this.header, this.stack, this.fold);
    container.appendChild(this.root);

    this.fold.addEventListener('click', () => {
      if (PHONE.matches) {
        this.open = !this.open;
        this.root.classList.toggle('open', this.open);
        this.renderFold();
        return;
      }
      this.setCollapsed(!this.collapsed);
      onCollapse(this.collapsed);
    });
    this.root.addEventListener('contextmenu', (e) => {
      const uid = (e.target as HTMLElement).closest<HTMLElement>('[data-uid]')?.dataset.uid;
      if (!uid) {
        return;
      }
      e.preventDefault();
      onContextMenu(uid, e.clientX, e.clientY);
    });
  }

  setHeader(parts: LegendText[]) {
    const key = parts.map((p) => p.text + p.color).join('|');
    if (key === this.headerKey) {
      return;
    }
    this.headerKey = key;
    this.header.replaceChildren(...parts.map(span));
  }

  // While the crosshair is out, a phone's legend shows overlays' values; otherwise just their names.
  setInspecting(on: boolean) {
    if (on !== this.inspecting) {
      this.inspecting = on;
      this.root.classList.toggle('inspecting', on);
    }
  }

  // The indicator whose pane the pointer is over shows its buttons, as hovering its row would.
  focus(uid: string | null) {
    if (uid === this.focused) {
      return;
    }
    if (this.focused) {
      this.rows.get(this.focused)?.el.classList.remove('focused');
    }
    this.focused = uid;
    if (uid) {
      this.rows.get(uid)?.el.classList.add('focused');
    }
  }

  setRows(rows: LegendRow[]) {
    const seen = new Set<string>();
    for (const row of rows) {
      seen.add(row.uid);
      const els = this.rows.get(row.uid) ?? this.createRow(row.uid);
      const parent = row.top === undefined ? this.stack : this.root;
      if (els.el.parentElement !== parent) {
        parent.appendChild(els.el);
      }
      els.el.style.top = row.top === undefined ? '' : `${row.top}px`;
      const key = `${row.label}|${row.hidden}|${row.values.map((v) => v.text + v.color).join('|')}`;
      if (key === els.key) {
        continue;
      }
      els.key = key;
      els.label.textContent = row.label;
      els.el.setAttribute('aria-label', `${row.label}${row.hidden ? ', hidden' : ''}`);
      els.el.classList.toggle('hidden', row.hidden);
      els.toggle.innerHTML = icon(row.hidden ? 'hidden' : 'toggle');
      els.toggle.title = row.hidden ? 'Show' : 'Hide';
      els.values.replaceChildren(...(row.hidden ? [] : row.values.map(span)));
      for (const b of els.el.querySelectorAll<HTMLButtonElement>('[data-act]')) {
        b.hidden = !!row.actions && !row.actions.includes(b.dataset.act as LegendAction);
      }
    }
    for (const [uid, els] of this.rows) {
      if (seen.has(uid)) {
        continue;
      }
      els.el.remove();
      this.rows.delete(uid);
    }
    let order = this.stack.firstElementChild;
    for (const row of rows) {
      if (row.top !== undefined) {
        continue;
      }
      const el = this.rows.get(row.uid)!.el;
      if (el !== order) {
        this.stack.insertBefore(el, order);
      }
      order = el.nextElementSibling;
    }
    this.renderFold();
  }

  setCollapsed(collapsed: boolean) {
    this.collapsed = collapsed;
    this.root.classList.toggle('collapsed', collapsed);
    this.renderFold();
  }

  private renderFold() {
    const phone = PHONE.matches;
    const count = phone ? this.rows.size : this.stack.childElementCount;
    const key = `${phone}|${count}|${this.collapsed}|${this.open}`;
    if (key === this.foldKey) {
      return;
    }
    this.foldKey = key;
    this.fold.hidden = count === 0;
    // Pointing down while there's more to show: the rows on a desktop, their buttons on a phone.
    const closed = phone ? !this.open : this.collapsed;
    const label = phone
      ? this.open ? 'Hide indicator buttons' : 'Show indicator buttons'
      : this.collapsed ? `Show indicators (${count})` : 'Hide indicators';
    this.fold.title = label;
    this.fold.setAttribute('aria-label', label);
    this.fold.setAttribute('aria-expanded', String(!closed));
    this.fold.innerHTML =
      `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${closed ? 'M4 6l4 4 4-4' : 'M4 10l4-4 4 4'}"/></svg>` +
      (this.collapsed && !phone ? `<span>${count}</span>` : '');
  }

  private onRowClick(row: HTMLElement, uid: string, e: MouseEvent) {
    const button = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-act]');
    if (button) {
      const r = button.getBoundingClientRect();
      this.onAction(uid, button.dataset.act as LegendAction, r.left, r.bottom + 4);
    } else if (TOUCH.matches) {
      // Touch has no hover to reveal a row's buttons, so tapping the row opens its menu.
      const r = row.getBoundingClientRect();
      this.onContextMenu(uid, r.left, r.bottom + 4);
    }
  }

  private createRow(uid: string): RowElements {
    const el = document.createElement('div');
    el.className = 'lg-row';
    el.dataset.uid = uid;
    el.tabIndex = 0;
    el.setAttribute('role', 'group');
    el.innerHTML =
      '<span class="lg-label"></span><span class="lg-values"></span><span class="lg-actions">' +
      (['toggle', 'settings', 'remove', 'more'] as const)
        .map((a) => `<button data-act="${a}" title="${TITLES[a]}" aria-label="${TITLES[a]}">${icon(a)}</button>`)
        .join('') +
      '</span>';
    // On the row itself rather than delegated from the legend: iOS Safari only sends a tap's click to an element that
    // listens for it (or looks clickable).
    el.addEventListener('click', (e) => this.onRowClick(el, uid, e));
    const els: RowElements = {
      el,
      label: el.querySelector('.lg-label')!,
      values: el.querySelector('.lg-values')!,
      toggle: el.querySelector('[data-act=toggle]')!,
      key: '',
    };
    this.rows.set(uid, els);
    return els;
  }
}

function span(part: LegendText) {
  const s = document.createElement('span');
  s.textContent = part.text;
  s.style.color = part.color;
  return s;
}
