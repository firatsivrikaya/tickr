import type { DataColumn, DataColumns } from '../chart/Chart';
import { intervalLabel } from '../data/intervals';
import { parseSymbol } from '../data/symbols';
import type { Pane } from '../pane';
import { escapeHtml } from './html';
import './barTable.css';

interface Row {
  el: HTMLTableRowElement;
  html: string;
}

interface Sort {
  /** The column, or -1 for the time. */
  by: number;
  dir: 1 | -1;
}

const ROW = 28;
const SPARE_ROWS = 3;
const REFRESH_MS = 250;
const SAMPLES = 60;
const NEWEST_FIRST: Sort = { by: -1, dir: -1 };

/** The bars in the order they are listed, those without a value last. */
export function orderOf(count: number, sort: Sort, value: (i: number) => number): Uint32Array {
  if (sort.by < 0) {
    return Uint32Array.from({ length: count }, (_, k) => (sort.dir === 1 ? k : count - 1 - k));
  }
  const values = Float64Array.from({ length: count }, (_, i) => value(i));
  const known = Uint32Array.from({ length: count }, (_, i) => count - 1 - i);
  return known.sort((a, b) => {
    const [x, y] = [values[a], values[b]];
    const [noX, noY] = [!Number.isFinite(x), !Number.isFinite(y)];
    return noX || noY ? Number(noX) - Number(noY) : sort.dir * (x - y);
  });
}

export class BarTable {
  private readonly dialog = Object.assign(document.createElement('dialog'), { className: 'search is-dialog bt-dialog' });
  private readonly scroller: HTMLElement;
  private readonly table: HTMLTableElement;
  private readonly body: HTMLTableSectionElement;
  private readonly note: HTMLElement;
  private readonly older: HTMLButtonElement;
  private pane!: Pane;
  private data!: DataColumns;
  private columns: DataColumn[] = [];
  private sort = NEWEST_FIRST;
  private order: Uint32Array = new Uint32Array();
  private newest = 0;
  private headKey = '';
  /** Where each column but the time ends, in pixels from the left. */
  private ends: number[] = [];
  private from = 0;
  private to = 0;
  private readonly rows = new Map<number, Row>();
  private frame = 0;
  private timer = 0;

  constructor() {
    const { dialog } = this;
    dialog.setAttribute('aria-labelledby', 'bt-title');
    dialog.innerHTML =
      '<h3 class="is-title" id="bt-title"></h3>' +
      '<div class="bt-scroll" tabindex="0" role="region" aria-labelledby="bt-title"><table><thead></thead>' +
      '<tbody><tr class="bt-gap" aria-hidden="true"></tr><tr class="bt-gap" aria-hidden="true"></tr></tbody></table></div>' +
      '<footer class="is-footer"><span class="bt-note" role="status"></span><button class="btn" data-act="older">Load more</button>' +
      '<span class="spacer"></span><button class="btn" data-act="csv">Save as CSV</button><button class="btn" data-act="close">Close</button></footer>';
    document.body.append(dialog);
    this.scroller = dialog.querySelector('.bt-scroll')!;
    this.table = dialog.querySelector('table')!;
    this.body = dialog.querySelector('tbody')!;
    this.note = dialog.querySelector('.bt-note')!;
    this.older = dialog.querySelector('[data-act=older]')!;
    this.scroller.addEventListener('scroll', () => this.schedule());
    this.older.addEventListener('click', () => void this.loadOlder());
    dialog.querySelector('[data-act=csv]')!.addEventListener('click', () => this.pane.exportCsv());
    dialog.querySelector('[data-act=close]')!.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      clearInterval(this.timer);
      this.rows.forEach((row) => row.el.remove());
      this.rows.clear();
    });
    dialog.querySelector('thead')!.addEventListener('click', (e) => {
      const by = (e.target as HTMLElement).closest<HTMLElement>('button[data-by]')?.dataset.by;
      if (by) {
        this.sortBy(Number(by));
      }
    });
    this.body.addEventListener('click', (e) => {
      const time = (e.target as HTMLElement).closest<HTMLElement>('tr[data-time]')?.dataset.time;
      if (time) {
        dialog.close();
        this.pane.chart.showTime(Number(time));
      }
    });
  }

  open(pane: Pane) {
    this.pane = pane;
    this.sort = NEWEST_FIRST;
    this.headKey = '';
    this.dialog.querySelector('h3')!.textContent = `${parseSymbol(pane.symbol).ticker}, ${intervalLabel(pane.settings.interval)} bars`;
    this.dialog.showModal();
    this.scroller.scrollTo(0, 0);
    this.scroller.focus();
    this.refresh();
    this.timer = window.setInterval(() => this.refresh(), REFRESH_MS);
  }

  private sortBy(by: number) {
    this.sort = { by, dir: this.sort.by === by && this.sort.dir === -1 ? 1 : -1 };
    this.scroller.scrollTop = 0;
    this.arrange();
    this.paint();
  }

  private schedule() {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      if (this.dialog.open) {
        this.paint();
      }
    });
  }

  private refresh() {
    const data = this.pane.chart.dataColumns();
    this.data = data;
    const groups = data.groups.filter((g) => !g.hidden && g.columns.length);
    const bar = data.bar.filter((c) => c.label !== 'Volume' || this.hasVolume(c));
    this.columns = [...bar, ...groups.flatMap((g) => g.columns)];
    const headKey = JSON.stringify([bar.length, groups.map((g) => [g.label, g.columns.map((c) => c.label)])]);
    if (headKey !== this.headKey) {
      this.headKey = headKey;
      this.head([{ label: '', columns: bar }, ...groups]);
    }
    const newest = data.count ? data.time(data.count - 1) : 0;
    if (this.order.length !== data.count || newest !== this.newest) {
      const top = this.scroller.scrollTop;
      const added = this.newest && this.sort.by < 0 && this.sort.dir === -1 ? this.barsAfter(this.newest) : 0;
      this.newest = newest;
      this.arrange();
      if (top > 0 && added) {
        this.scroller.scrollTop = top + added * ROW;
      }
    }
    this.paint();
  }

  private hasVolume(volume: DataColumn) {
    for (let i = this.data.count - 1; i >= Math.max(0, this.data.count - SAMPLES); i--) {
      if (volume.value(i)) {
        return true;
      }
    }
    return false;
  }

  private barsAfter(time: number) {
    let n = 0;
    while (n < this.data.count && this.data.time(this.data.count - 1 - n) > time) {
      n++;
    }
    return n === this.data.count ? 0 : n;
  }

  private head(groups: { label: string; columns: DataColumn[] }[]) {
    const { count } = this.data;
    const step = Math.max(1, Math.floor(count / SAMPLES));
    const widest = (label: string, text: (i: number) => string) => {
      let chars = label.length + 2;
      for (let i = count - 1; i >= 0; i -= step) {
        chars = Math.max(chars, text(i).length);
      }
      return chars * 7 + 20;
    };
    const wide = (c: DataColumn) => widest(c.label, (i) => c.text(c.value(i)));
    const widths = groups.map((g) => {
      const own = g.columns.map(wide);
      const lacking = g.label.length * 6.5 + 20 - own.reduce((sum, w) => sum + w, 0);
      return own.map((w) => w + Math.max(0, lacking) / own.length);
    });
    const all = [widest('Time', (i) => this.pane.describeTime(this.data.time(i))) + 8, ...widths.flat()];
    this.table.style.setProperty('--columns', all.map((w) => `minmax(${Math.ceil(w)}px, ${Math.ceil(w)}fr)`).join(' '));
    let end = Math.ceil(all[0]);
    this.ends = all.slice(1).map((w) => (end += Math.ceil(w)));
    this.table.style.width = `${end}px`;
    this.table.setAttribute('aria-colcount', String(all.length));
    const title = (label: string, by: number) => `<th scope="col"><button data-by="${by}">${escapeHtml(label)}</button></th>`;
    const names = groups.map((g) => `<th scope="colgroup" colspan="${g.columns.length}" style="grid-column:span ${g.columns.length}"><span>${escapeHtml(g.label)}</span></th>`);
    this.table.tHead!.innerHTML =
      (groups.length > 1 ? `<tr class="bt-groups"><td></td>${names.join('')}</tr>` : '') +
      `<tr>${title('Time', -1)}${groups.flatMap((g) => g.columns).map((c, k) => title(c.label, k)).join('')}</tr>`;
    this.sort = this.sort.by < this.columns.length ? this.sort : NEWEST_FIRST;
    this.arrange();
  }

  private arrange() {
    this.order = orderOf(this.data.count, this.sort, (i) => this.columns[this.sort.by].value(i));
    this.table.setAttribute('aria-rowcount', String(this.data.count));
    for (const button of this.table.tHead!.querySelectorAll<HTMLElement>('[data-by]')) {
      const dir = Number(button.dataset.by) === this.sort.by ? this.sort.dir : 0;
      button.parentElement!.setAttribute('aria-sort', dir ? (dir === 1 ? 'ascending' : 'descending') : 'none');
    }
  }

  private row(i: number) {
    const cells = this.columns.slice(this.from, this.to).map((c, k) => {
      const v = c.value(i);
      const tone = c.label.startsWith('Change') && v ? ` class="${v > 0 ? 'up' : 'down'}"` : '';
      const place = k === 0 && this.from ? ` style="grid-column-start:${this.from + 2}" aria-colindex="${this.from + 2}"` : '';
      return Number.isFinite(v) ? `<td${tone}${place}>${c.text(v)}</td>` : `<td class="none"${place}>–</td>`;
    });
    return `<th scope="row"><button>${this.pane.describeTime(this.data.time(i))}</button></th>${cells.join('')}`;
  }

  private fill(row: Row, i: number, place: number) {
    row.el.setAttribute('aria-rowindex', String(place + 1));
    const html = this.row(i);
    if (html === row.html) {
      return;
    }
    const focused = row.el.contains(document.activeElement);
    row.el.innerHTML = row.html = html;
    row.el.dataset.time = String(this.data.time(i));
    if (focused) {
      row.el.querySelector('button')!.focus();
    }
  }

  /** Cells out of sight to the side cost as much as the others, so only the columns in sight are made. */
  private findColumns() {
    const { scrollLeft, clientWidth } = this.scroller;
    const isWide = (this.ends.at(-1) ?? 0) > clientWidth;
    this.table.classList.toggle('wide', isWide);
    const hidden = isWide ? this.ends.findIndex((end) => end > scrollLeft + clientWidth) : -1;
    this.from = isWide ? Math.max(0, this.ends.findIndex((end) => end > scrollLeft)) : 0;
    this.to = hidden < 0 ? this.ends.length : hidden + 1;
  }

  private paint() {
    const { order, scroller, body } = this;
    this.findColumns();
    const first = Math.max(0, Math.min(order.length, Math.floor(scroller.scrollTop / ROW)) - SPARE_ROWS);
    const last = Math.min(order.length, first + Math.ceil(scroller.clientHeight / ROW) + 2 * SPARE_ROWS);
    const shown = new Set(order.subarray(first, last));
    const spare = [...this.rows].filter(([i]) => !shown.has(i));
    spare.forEach(([i]) => this.rows.delete(i));
    let before: Element = body.firstElementChild!;
    for (let k = first; k < last; k++) {
      const i = order[k];
      const row = this.rows.get(i) ?? spare.pop()?.[1] ?? { el: document.createElement('tr'), html: '' };
      this.rows.set(i, row);
      if (before.nextElementSibling !== row.el) {
        before.after(row.el);
      }
      before = row.el;
      this.fill(row, i, k);
    }
    spare.forEach(([, row]) => row.el.remove());
    (body.firstElementChild as HTMLElement).style.height = `${first * ROW}px`;
    (body.lastElementChild as HTMLElement).style.height = `${(order.length - last) * ROW}px`;
    this.older.hidden = !this.pane.hasOlder;
    const { count } = this.data;
    const words = count ? `${count.toLocaleString('en-US')} bars since ${this.pane.describeTime(this.data.time(0))}` : 'No bars yet.';
    if (this.note.textContent !== words) {
      this.note.textContent = words;
    }
    if (last === order.length && this.sort.by < 0 && this.sort.dir === -1 && this.pane.hasOlder) {
      void this.loadOlder();
    }
  }

  private async loadOlder() {
    this.older.disabled = true;
    await this.pane.loadHistory();
    this.older.disabled = false;
  }
}
