import { MAX_PANES, dividers, moveDivider, paneCount, placeCells, zoneAt, type DropZone, type Layout } from './layouts';
import { parseSymbol } from './data/symbols';
import { Pane, type PaneHost } from './pane';
import { paneSettings, type Settings } from './store';
import { $ } from './ui/dom';
import { toast, undoToast } from './ui/notify';
import { SYMBOL_DRAG_TYPE } from './ui/watchlist';

const LEAST_WIDTH = 160;
const LEAST_HEIGHT = 110;

export interface PaneGridOptions {
  settings: Settings;
  host: PaneHost;
  phone: MediaQueryList;
  persist(): void;
  prepare(pane: Pane): void;
  onActivate(pane: Pane): void;
  selectSymbol(symbol: string): void;
  loadFailed(): void;
}

export class PaneGrid {
  private list: Pane[] = [];
  private current: Pane | null = null;
  private readonly el = $('#panes');
  private readonly preview = Object.assign(document.createElement('div'), { className: 'drop-preview', hidden: true });
  private handles: HTMLElement[] = [];
  private dragged: string | null = null;

  constructor(private readonly opts: PaneGridOptions) {
    this.el.parentElement!.append(this.preview);
    document.addEventListener('dragstart', (e) => {
      const from = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-symbol]') : null;
      this.dragged = from?.dataset.symbol ?? null;
    });
    document.addEventListener('dragend', () => {
      this.dragged = null;
      this.preview.hidden = true;
    });
    this.el.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes(SYMBOL_DRAG_TYPE)) {
        return;
      }
      const target = this.dropTarget(e);
      if (!target) {
        return;
      }
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      this.showPreview(target);
    });
    this.el.addEventListener('dragleave', (e) => {
      if (!this.el.contains(e.relatedTarget as Node | null)) {
        this.preview.hidden = true;
      }
    });
    this.el.addEventListener('drop', (e) => {
      const symbol = e.dataTransfer?.getData(SYMBOL_DRAG_TYPE);
      const target = this.dropTarget(e);
      this.preview.hidden = true;
      if (!symbol || !target) {
        return;
      }
      e.preventDefault();
      void this.drop(symbol, this.list[target.index], target.zone);
    });
  }

  get panes(): readonly Pane[] {
    return this.list;
  }

  get activePane() {
    return this.current;
  }

  get active() {
    return this.current ?? this.list[0];
  }

  build() {
    const { settings } = this.opts;
    const count = paneCount(settings.layout);
    const template = this.active?.settings ?? settings.panes[0];
    while (settings.panes.length < count) {
      settings.panes.push(paneSettings(structuredClone(template)));
    }
    settings.panes.length = count;
    while (this.list.length > count) {
      this.list.pop()!.destroy();
    }
    for (let i = this.list.length; i < count; i++) {
      const pane = this.create(settings.panes[i]);
      this.list.push(pane);
      void pane.load();
    }
    this.arrange();
    this.current = null;
    this.activate(this.list[Math.min(settings.activePane, count - 1)]);
    this.opts.persist();
  }

  get maximized() {
    return this.el.classList.contains('maximized');
  }

  toggleMaximized(pane: Pane) {
    const on = !this.maximized;
    this.activate(pane);
    this.setMaximized(on);
  }

  private setMaximized(on: boolean) {
    this.el.classList.toggle('maximized', on);
    for (const p of this.list) {
      const button = p.root.querySelector<HTMLElement>('.pane-max')!;
      button.title = on ? 'Show all charts (Alt+Enter)' : 'Maximize chart (Alt+Enter)';
      button.setAttribute('aria-label', on ? 'Show all charts' : 'Maximize chart');
    }
  }

  rebuild() {
    this.list.forEach((p) => p.destroy());
    this.list = [];
    this.current = null;
    this.build();
  }

  setLayout(layout: Layout) {
    const { settings } = this.opts;
    if (layout !== settings.layout) {
      settings.splits = null;
    }
    settings.layout = layout;
    this.build();
  }

  activate(pane: Pane) {
    if (pane === this.current) {
      return;
    }
    this.current = pane;
    this.opts.settings.activePane = this.list.indexOf(pane);
    this.opts.persist();
    for (const p of this.list) {
      p.root.classList.toggle('active', p === pane && this.list.length > 1);
      p.chart.setFocused(p === pane);
      if (p !== pane) {
        p.chart.setTool('cursor');
      }
    }
    this.opts.onActivate(pane);
  }

  async close(pane: Pane) {
    const { settings } = this.opts;
    const plans = await this.plans();
    if (!plans) {
      return;
    }
    const index = this.list.indexOf(pane);
    const plan = plans.planClose(settings.layout, index);
    if (!plan) {
      return;
    }
    const before = { layout: settings.layout, splits: settings.splits, order: [...this.list] };
    const closedSettings = structuredClone(pane.settings);
    const wasActive = pane === this.active;
    pane.destroy();
    this.rearrange(plan.layout, plan.slots.map((slot) => before.order[slot as number]), wasActive ? undefined : this.active);
    undoToast(`Closed ${parseSymbol(closedSettings.symbol).ticker} chart`, () => {
      const survivors = before.order.filter((p) => p !== pane);
      if (survivors.length !== this.list.length || survivors.some((p) => !this.list.includes(p))) {
        return;
      }
      const restored = this.create(paneSettings(closedSettings));
      void restored.load();
      this.rearrange(before.layout, before.order.map((p) => (p === pane ? restored : p)), restored, before.splits);
    });
  }

  private plans() {
    return import('./layoutPlans').catch(() => this.opts.loadFailed());
  }

  private create(settings: Pane['settings']) {
    const pane = new Pane(this.el, settings, this.opts.host);
    this.opts.prepare(pane);
    return pane;
  }

  private arrange() {
    const { layout } = this.opts.settings;
    this.el.classList.toggle('multi', this.list.length > 1);
    this.setMaximized(false);
    this.handles.forEach((h) => h.remove());
    this.handles = dividers(layout).map((line, i) => this.handle(line.axis, i));
    this.el.append(...this.handles);
    this.place();
  }

  private place() {
    const { layout, splits } = this.opts.settings;
    const lines = dividers(layout);
    const cells = placeCells(layout, splits, lines);
    this.list.forEach((p, i) => {
      const { x, y, w, h } = cells[i];
      p.root.style.inset = `${y * 100}% ${(1 - x - w) * 100}% ${(1 - y - h) * 100}% ${x * 100}%`;
      p.root.classList.toggle('at-left', x === 0);
      p.root.classList.toggle('at-top', y === 0);
    });
    lines.forEach(({ axis, at, before, after }, i) => {
      const touching = [...before, ...after].map((k) => cells[k]);
      const [start, size] = axis === 'x' ? (['y', 'h'] as const) : (['x', 'w'] as const);
      const from = Math.min(...touching.map((c) => c[start]));
      const to = Math.max(...touching.map((c) => c[start] + c[size]));
      const place = splits?.[i] ?? at;
      Object.assign(
        this.handles[i].style,
        axis === 'x'
          ? { left: `${place * 100}%`, top: `${from * 100}%`, height: `${(to - from) * 100}%` }
          : { top: `${place * 100}%`, left: `${from * 100}%`, width: `${(to - from) * 100}%` },
      );
      this.handles[i].setAttribute('aria-valuenow', String(Math.round(place * 100)));
    });
  }

  private moveSplit(index: number, to: number, axis: 'x' | 'y') {
    const { settings } = this.opts;
    const room = axis === 'x' ? LEAST_WIDTH / this.el.clientWidth : LEAST_HEIGHT / this.el.clientHeight;
    settings.splits = moveDivider(settings.layout, settings.splits, index, to, room);
    this.place();
  }

  private handle(axis: 'x' | 'y', index: number) {
    const el = document.createElement('div');
    el.className = `pane-split ${axis}`;
    el.tabIndex = 0;
    el.title = 'Drag to resize, double-click to reset';
    el.setAttribute('role', 'separator');
    el.setAttribute('aria-label', 'Resize charts');
    el.setAttribute('aria-orientation', axis === 'x' ? 'vertical' : 'horizontal');
    el.addEventListener('pointerdown', (e) => {
      if (e.button === 0) {
        el.setPointerCapture(e.pointerId);
      }
    });
    el.addEventListener('pointermove', (e) => {
      if (!el.hasPointerCapture(e.pointerId)) {
        return;
      }
      const box = this.el.getBoundingClientRect();
      this.moveSplit(index, axis === 'x' ? (e.clientX - box.left) / box.width : (e.clientY - box.top) / box.height, axis);
    });
    el.addEventListener('lostpointercapture', () => this.opts.persist());
    el.addEventListener('dblclick', () => {
      this.moveSplit(index, dividers(this.opts.settings.layout)[index].at, axis);
      this.opts.persist();
    });
    el.addEventListener('keydown', (e) => {
      const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[e.key];
      if (step === undefined) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const { layout, splits } = this.opts.settings;
      this.moveSplit(index, (splits?.[index] ?? dividers(layout)[index].at) + step * 0.02, axis);
      this.opts.persist();
    });
    return el;
  }

  private rearrange(layout: Layout, order: Pane[], focus = order[0], splits: number[] | null = null) {
    const { settings } = this.opts;
    this.list = order;
    settings.panes = order.map((p) => p.settings);
    settings.layout = layout;
    settings.splits = splits;
    this.arrange();
    this.current = null;
    this.activate(focus);
    this.opts.persist();
  }

  private async drop(symbol: string, source: Pane, zone: DropZone) {
    const { settings } = this.opts;
    const plans = await this.plans();
    if (!plans) {
      return;
    }
    const index = this.list.indexOf(source);
    const plan = plans.planDrop(settings.layout, index, zone);
    if (!plan) {
      this.activate(source);
      this.opts.selectSymbol(symbol);
      return;
    }
    const fresh = this.create(paneSettings({ ...structuredClone(source.settings), symbol, comparisons: [] }));
    if (settings.syncSymbol) {
      settings.syncSymbol = false;
      toast('Symbol sync turned off', 'Each chart now keeps its own symbol.');
    }
    this.rearrange(plan.layout, plan.slots.map((slot) => (slot === 'new' ? fresh : this.list[slot])), fresh);
    void fresh.load();
  }

  private dropTarget(e: DragEvent): { index: number; zone: DropZone } | null {
    const index = this.list.findIndex((p) => p.root.contains(e.target as Node));
    if (index < 0) {
      return null;
    }
    const rect = this.list[index].root.getBoundingClientRect();
    const zone = zoneAt((e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height);
    return { index, zone: this.opts.phone.matches || this.maximized || this.list.length >= MAX_PANES ? 'center' : zone };
  }

  private showPreview({ index, zone }: { index: number; zone: DropZone }) {
    const pane = this.list[index].root.getBoundingClientRect();
    const wrap = this.el.getBoundingClientRect();
    const half = { left: [0, 0, 0.5, 1], right: [0.5, 0, 0.5, 1], top: [0, 0, 1, 0.5], bottom: [0, 0.5, 1, 0.5], center: [0, 0, 1, 1] }[zone];
    Object.assign(this.preview.style, {
      left: `${pane.left - wrap.left + half[0] * pane.width}px`,
      top: `${pane.top - wrap.top + half[1] * pane.height}px`,
      width: `${half[2] * pane.width}px`,
      height: `${half[3] * pane.height}px`,
    });
    const ticker = this.dragged ? parseSymbol(this.dragged).ticker : 'Symbol';
    this.preview.textContent = zone === 'center' ? `Show ${ticker} here` : `New ${ticker} chart`;
    this.preview.hidden = false;
  }
}
