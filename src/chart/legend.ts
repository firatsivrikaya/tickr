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
// A phone either way up. Its legend folds to a count and doesn't share the desktop's folded state.
const PHONE = matchMedia('(hover: none) and (max-width: 600px), (hover: none) and (max-height: 500px)');

const icon = (name: LegendAction | 'hidden') => `<svg viewBox="0 0 16 16" aria-hidden="true">${ICONS[name]}</svg>`;

interface RowElements {
  el: HTMLDivElement;
  label: HTMLSpanElement;
  values: HTMLSpanElement;
  toggle: HTMLButtonElement;
  key: string;
  shown: LegendText[];
}

export class Legend {
  private readonly root: HTMLDivElement;
  private readonly header: HTMLDivElement;
  private readonly stack: HTMLDivElement;
  private readonly fold: HTMLButtonElement;
  private readonly rows = new Map<string, RowElements>();
  private readonly headerParts: { values: HTMLElement; shown: LegendText[] };
  private focused: string | null = null;
  private foldKey = '';
  private inspecting = false;
  private open = false;
  private height = NaN;
  private fitKey = '';
  collapsed = false;

  constructor(
    container: HTMLElement,
    private readonly onAction: (uid: string, action: LegendAction, x: number, y: number) => void,
    private readonly onContextMenu: (uid: string, x: number, y: number) => void,
    onCollapse: (collapsed: boolean) => void,
    onFold: () => void,
  ) {
    this.root = document.createElement('div');
    this.root.className = 'legend';
    this.header = document.createElement('div');
    this.header.className = 'lg-header';
    this.headerParts = { values: this.header, shown: [] };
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
      } else {
        this.setCollapsed(!this.collapsed);
        onCollapse(this.collapsed);
      }
      onFold();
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
    setValues(this.headerParts, parts);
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
      const top = row.top === undefined ? '' : `${row.top}px`;
      if (els.el.style.top !== top) {
        els.el.style.top = top;
      }
      const key = `${row.label}|${row.hidden}|${row.actions?.join(',')}`;
      if (key !== els.key) {
        els.key = key;
        els.label.textContent = row.label;
        els.el.setAttribute('aria-label', `${row.label}${row.hidden ? ', hidden' : ''}`);
        els.el.classList.toggle('hidden', row.hidden);
        els.toggle.innerHTML = icon(row.hidden ? 'hidden' : 'toggle');
        els.toggle.title = row.hidden ? 'Show' : 'Hide';
        for (const b of els.el.querySelectorAll<HTMLButtonElement>('[data-act]')) {
          b.hidden = !!row.actions && !row.actions.includes(b.dataset.act as LegendAction);
        }
      }
      setValues(els, row.hidden ? [] : row.values);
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

  // The overlays' rows stay within the price pane, above the indicator panes and their own rows, and scroll when
  // there are more than fit.
  setHeight(px: number) {
    if (px !== this.height) {
      this.height = px;
      this.root.style.maxHeight = `${px}px`;
      this.fit();
    }
  }

  // Only a list that scrolls takes touches and the wheel; otherwise the chart under its gaps does.
  private fit() {
    const key = `${this.height}|${this.rows.size}|${this.open}|${this.collapsed}`;
    if (key === this.fitKey) {
      return;
    }
    this.fitKey = key;
    this.stack.classList.toggle('scrolls', this.stack.scrollHeight > this.stack.clientHeight);
  }

  get closed() {
    return PHONE.matches ? !this.open : this.collapsed;
  }

  setCollapsed(collapsed: boolean) {
    this.collapsed = collapsed;
    this.root.classList.toggle('collapsed', collapsed);
    this.renderFold();
  }

  private renderFold() {
    const phone = PHONE.matches;
    const count = this.rows.size;
    const key = `${phone}|${count}|${this.collapsed}|${this.open}`;
    if (key === this.foldKey) {
      return;
    }
    this.foldKey = key;
    this.fit();
    this.fold.hidden = count === 0;
    const { closed } = this;
    const label = closed ? `Show indicators (${count})` : 'Hide indicators';
    this.fold.title = label;
    this.fold.setAttribute('aria-label', label);
    this.fold.setAttribute('aria-expanded', String(!closed));
    this.fold.innerHTML =
      `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${closed ? 'M4 6l4 4 4-4' : 'M4 10l4-4 4 4'}"/></svg>` +
      (closed ? `<span>${count}</span>` : '');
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
      shown: [],
    };
    this.rows.set(uid, els);
    return els;
  }
}

// Values change on nearly every crosshair move, so their spans are kept and only their text and colour rewritten.
function setValues(els: { values: HTMLElement; shown: LegendText[] }, parts: LegendText[]) {
  if (parts.length !== els.shown.length) {
    els.values.replaceChildren(...parts.map(span));
  } else {
    for (let i = 0; i < parts.length; i++) {
      const s = els.values.children[i] as HTMLElement;
      if (parts[i].text !== els.shown[i].text) {
        s.textContent = parts[i].text;
      }
      if (parts[i].color !== els.shown[i].color) {
        s.style.color = parts[i].color;
      }
    }
  }
  els.shown = parts;
}

function span(part: LegendText) {
  const s = document.createElement('span');
  s.textContent = part.text;
  s.style.color = part.color;
  return s;
}
