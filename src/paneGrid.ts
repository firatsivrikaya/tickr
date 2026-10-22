import { LAYOUTS, MAX_PANES, areaName, paneCount, planClose, planDrop, zoneAt, type DropZone, type Layout } from './layouts';
import { parseSymbol } from './data/symbols';
import { Pane, type PaneHost } from './pane';
import { paneSettings, type Settings } from './store';
import { $ } from './ui/dom';
import { toast, undoToast } from './ui/notify';
import { SYMBOL_DRAG_TYPE } from './ui/watchlist';

export interface PaneGridOptions {
  settings: Settings;
  host: PaneHost;
  phone: MediaQueryList;
  persist(): void;
  // Applies the options every chart shares to a new one.
  prepare(pane: Pane): void;
  onActivate(pane: Pane): void;
  selectSymbol(symbol: string): void;
}

// The charts on screen in their layout: which one is active, and charts added by dropping a symbol on an edge or
// closed, with undo.
export class PaneGrid {
  private list: Pane[] = [];
  private current: Pane | null = null;
  private readonly el = $('#panes');
  private readonly preview = Object.assign(document.createElement('div'), { className: 'drop-preview', hidden: true });
  private dragged: string | null = null;

  constructor(private readonly opts: PaneGridOptions) {
    this.el.parentElement!.append(this.preview);
    document.addEventListener('dragstart', (e) => {
      this.dragged = (e.target as HTMLElement).closest<HTMLElement>('[data-symbol]')?.dataset.symbol ?? null;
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
      this.drop(symbol, target.index, target.zone);
    });
  }

  get panes(): readonly Pane[] {
    return this.list;
  }

  // The active chart; null only while the grid is being rebuilt.
  get activePane() {
    return this.current;
  }

  get active() {
    return this.current ?? this.list[0];
  }

  // Makes the chart count match the layout, keeping the charts that fit.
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

  // Starts over from the charts in the settings, as when another layout opens.
  rebuild() {
    this.list.forEach((p) => p.destroy());
    this.list = [];
    this.current = null;
    this.build();
  }

  setLayout(layout: Layout) {
    this.opts.settings.layout = layout;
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

  close(pane: Pane) {
    const { settings } = this.opts;
    const index = this.list.indexOf(pane);
    const plan = planClose(settings.layout, index);
    if (!plan) {
      return;
    }
    const before = { layout: settings.layout, order: [...this.list] };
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
      this.rearrange(before.layout, before.order.map((p) => (p === pane ? restored : p)), restored);
    });
  }

  private create(settings: Pane['settings']) {
    const pane = new Pane(this.el, settings, this.opts.host);
    this.opts.prepare(pane);
    return pane;
  }

  private arrange() {
    const { layout } = this.opts.settings;
    this.el.dataset.layout = layout;
    this.el.classList.toggle('multi', this.list.length > 1);
    this.el.style.gridTemplate = LAYOUTS[layout].template;
    this.list.forEach((p, i) => (p.root.style.gridArea = areaName(i)));
  }

  private rearrange(layout: Layout, order: Pane[], focus = order[0]) {
    const { settings } = this.opts;
    this.list = order;
    settings.panes = order.map((p) => p.settings);
    settings.layout = layout;
    this.arrange();
    this.current = null;
    this.activate(focus);
    this.opts.persist();
  }

  private drop(symbol: string, index: number, zone: DropZone) {
    const { settings } = this.opts;
    const source = this.list[index];
    const plan = planDrop(settings.layout, index, zone);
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
    return { index, zone: this.opts.phone.matches || this.list.length >= MAX_PANES ? 'center' : zone };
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
