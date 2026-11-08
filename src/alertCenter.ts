import { CONDITIONS, expired, type Alert, type AlertEvent, type AlertLine, type AlertStudy } from './alerts';
import { AlertSync } from './alertSync';
import type { AlertBell } from './chart/Chart';
import type { AlertResult } from './ui/alertDialog';
import { newId, type Drawing } from './chart/drawings';
import { formatPrice, pricePrecision } from './chart/format';
import { parseSymbol } from './data/symbols';
import type { DataFeed } from './data/types';
import { targetOf } from './drawingAlerts';
import type { IndicatorAlert } from './indicators/registry';
import { ListAlerts } from './listAlerts';
import type { ListAlert } from '../shared/listAlerts';
import { PortfolioAlertClient } from './portfolioAlert';
import type { PortfolioAlert } from '../shared/portfolioAlert';
import type { WatchlistData } from './store';
import { $ } from './ui/dom';
import { lazy } from './ui/lazy';
import { chime, desktopNotify, ensureNotificationPermission, toast, undoToast } from './ui/notify';

export interface AlertCenterOptions {
  scriptSource(hash: string): Promise<string | undefined>;
  watchlists(): WatchlistData[];
  openSymbol(symbol: string): void;
  newAlert(): void;
  onLines(): void;
  loadFailed(): void;
}

// Turning an alert back on after its expiry runs it with none, rather than letting it turn straight off again.
const unexpired = (a: Alert) => (expired(a, Date.now()) ? undefined : a.expires);

export class AlertCenter {
  private readonly sync: AlertSync;
  private readonly lists: ListAlerts;
  private readonly portfolio: PortfolioAlertClient;
  private readonly options: AlertCenterOptions;
  private readonly dialog;
  private readonly portfolioDialog;
  private readonly notifiers;
  private readonly ruleEditor;
  private readonly panel;

  constructor(feed: DataFeed, options: AlertCenterOptions) {
    this.options = options;
    this.sync = new AlertSync(feed, {
      onChange: () => {
        this.render();
        options.onLines();
      },
      onFire: (event) => this.notify(event),
      onError: (message) => toast('Alerts', message),
      onValues: () => this.render(),
      onServer: () => this.startServerRules(),
      scriptSource: options.scriptSource,
    });
    this.lists = new ListAlerts(() => this.render());
    this.portfolio = new PortfolioAlertClient(() => this.render());
    // Another device may have changed them.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.startServerRules();
      }
    });
    const { loadFailed } = options;
    this.dialog = lazy(async () => new (await import('./ui/alertDialog')).AlertDialog($<HTMLDialogElement>('#alert-dialog')), loadFailed);
    this.portfolioDialog = lazy(
      async () => new (await import('./ui/portfolioAlertDialog')).PortfolioAlertDialog($<HTMLDialogElement>('#portfolio-alert-dialog')),
      loadFailed,
    );
    this.notifiers = lazy(
      async () => new (await import('./ui/notifiersDialog')).NotifiersDialog($<HTMLDialogElement>('#notifiers')),
      loadFailed,
    );
    this.ruleEditor = lazy(async () => new (await import('./ui/ruleEditor')).RuleEditor(), loadFailed);
    this.panel = lazy(
      async () =>
        new (await import('./ui/alertsPanel')).AlertsPanel($('.side-pane[data-pane=alerts]'), {
          levelOf: (a) => this.sync.levelOf(a),
          onOpen: options.openSymbol,
          onToggle: (id) => this.toggle(id),
          onEdit: (id) => void this.edit(id),
          onDelete: (id) => this.remove(id),
          onNew: options.newAlert,
          onNotify: () => this.openNotifiers(),
          onClearLog: () => this.sync.clearLog(),
          onListToggle: (id) => void this.setLists(this.lists.list.map((a) => (a.id === id ? { ...a, active: !a.active } : a))),
          onListEdit: (id) => {
            const a = this.lists.list.find((x) => x.id === id);
            if (a) {
              void this.editList(a.listId, a);
            }
          },
          onListDelete: (id) => {
            const removed = this.lists.list.find((a) => a.id === id);
            if (!removed) {
              return;
            }
            void this.setLists(this.lists.list.filter((a) => a.id !== id));
            undoToast(`Deleted the alert on ${removed.listName}`, () => void this.setLists([...this.lists.list, removed]));
          },
          onPortfolioToggle: () => {
            const rule = this.portfolio.rule;
            if (rule) {
              void this.setPortfolio({ ...rule, active: !rule.active });
            }
          },
          onPortfolioEdit: () => void this.editPortfolioAlert(),
          onPortfolioDelete: () => {
            const removed = this.portfolio.rule;
            if (!removed) {
              return;
            }
            void this.setPortfolio(null);
            undoToast('Deleted the portfolio alert', () => void this.setPortfolio(removed));
          },
        }),
      loadFailed,
    );
    navigator.serviceWorker?.addEventListener('message', (e: MessageEvent<{ type?: string; symbol?: string }>) => {
      if (e.data?.type === 'open-symbol' && e.data.symbol) {
        options.openSymbol(e.data.symbol);
      }
    });
  }

  get alerts() {
    return this.sync.alerts;
  }

  get dialogOpen() {
    return !!(this.dialog.current?.isOpen || this.portfolioDialog.current?.isOpen);
  }

  // Without the server, alerts are already in the saved settings a backup carries.
  get serverAlerts() {
    return this.sync.mode === 'server' ? this.alerts : undefined;
  }

  start() {
    return this.sync.start();
  }

  get watchlistAlerts() {
    return this.lists.available ? this.lists.list : undefined;
  }

  // The reloaded page may not have heard from the server yet.
  async restoreLists(next: ListAlert[]) {
    await this.lists.start();
    if (!this.lists.available) {
      throw new Error('tickr’s server couldn’t be reached.');
    }
    await this.lists.set(next);
  }

  // Null when the server is there and has no rule, so a restore removes one; undefined when it isn't known.
  get portfolioAlert() {
    return this.portfolio.available ? this.portfolio.rule : undefined;
  }

  async restorePortfolioAlert(next: PortfolioAlert | null) {
    await this.portfolio.start();
    if (!this.portfolio.available) {
      throw new Error('tickr’s server couldn’t be reached.');
    }
    await this.portfolio.set(next);
  }

  private startServerRules() {
    void this.lists.start();
    void this.portfolio.start();
  }

  restore(alerts: Alert[]) {
    if (this.sync.mode !== 'server') {
      return false;
    }
    this.sync.set(alerts);
    return true;
  }

  showPanel() {
    void this.panel.use(() => this.render());
  }

  openNotifiers() {
    void this.notifiers.use((d) => d.open());
  }

  async create(symbol: string, price?: number) {
    if (price !== undefined) {
      this.add(await this.dialog.use((d) => d.open(symbol, price)));
    }
  }

  async createStudy(symbol: string, draft: AlertStudy, signals?: IndicatorAlert[]) {
    this.add(await this.dialog.use((d) => d.open(symbol, draft.value ?? 0, undefined, undefined, draft, signals)));
  }

  async createLine(symbol: string, line: AlertLine) {
    const draft: Alert = { id: '', symbol, condition: 'cross', price: 1, repeat: false, active: true, created: 0, line };
    this.add(await this.dialog.use((d) => d.open(symbol, this.sync.levelOf(draft), undefined, line)));
  }

  async edit(id: string) {
    const existing = this.alerts.find((a) => a.id === id);
    if (!existing) {
      return;
    }
    const alert = await this.dialog.use((d) => d.open(existing.symbol, existing.price, existing));
    if (alert === 'delete') {
      this.remove(id);
    } else if (alert) {
      this.update(id, () => alert);
    }
  }

  editBell(drawingId: string) {
    const alert = this.alerts.find((a) => a.line?.drawingId === drawingId);
    if (alert) {
      void this.edit(alert.id);
    }
  }

  move(id: string, price: number) {
    this.update(id, (a) => ({ ...a, price, active: true, fired: undefined, expires: unexpired(a) }));
  }

  toggle(id: string) {
    this.update(id, (a) =>
      a.active ? { ...a, active: false } : { ...a, active: true, fired: undefined, expires: unexpired(a) },
    );
  }

  remove(id: string) {
    const removed = this.alerts.find((a) => a.id === id);
    if (!removed) {
      return;
    }
    this.sync.set(this.alerts.filter((a) => a.id !== id));
    const price = formatPrice(removed.price, pricePrecision(removed.price));
    undoToast(`Deleted ${parseSymbol(removed.symbol).ticker} alert at ${price}`, () => {
      if (!this.alerts.some((a) => a.id === id)) {
        this.sync.set([...this.alerts, removed]);
      }
    });
  }

  lines(symbol: string) {
    return this.alerts.filter((a) => a.symbol === symbol && !a.line).map(({ id, price, active }) => ({ id, price, active }));
  }

  bells(symbol: string) {
    const bells = new Map<string, AlertBell>();
    for (const a of this.alerts) {
      const id = a.symbol === symbol ? a.line?.drawingId : undefined;
      if (!id || !a.line) {
        continue;
      }
      if (bells.get(id)?.active && !a.active) {
        continue;
      }
      const subject = a.line.label;
      bells.set(id, {
        active: a.active,
        title: `Alert: ${CONDITIONS[a.condition]} ${subject}${a.active ? '' : ' (paused)'}. Click to edit.`,
        price: a.line.part && a.line.p1 === a.line.p2 ? a.line.p1 : undefined,
      });
    }
    return bells;
  }

  followDrawings(symbol: string, drawings: Drawing[]) {
    const byId = new Map(drawings.map((d) => [d.id, d]));
    let changed = false;
    const next = this.alerts.map((a) => {
      const d = a.symbol === symbol && a.line?.drawingId ? byId.get(a.line.drawingId) : undefined;
      const target = d && a.line ? targetOf(d, a.line.part) : undefined;
      if (!target || !a.line) {
        return a;
      }
      const s = target.shape;
      const l = a.line;
      if (l.t1 === s.t1 && l.p1 === s.p1 && l.t2 === s.t2 && l.p2 === s.p2 && l.offset === s.offset && l.reach === s.reach) {
        return a;
      }
      changed = true;
      return { ...a, line: { ...l, ...s, offset: s.offset } };
    });
    if (changed) {
      this.sync.set(next);
    }
  }

  followLists(lists: WatchlistData[]) {
    this.lists.follow(lists);
  }

  async editList(listId: string, existing?: ListAlert) {
    const list = this.options.watchlists().find((l) => l.id === listId);
    if (!this.lists.available) {
      toast('Watchlist alerts need the tickr server', 'They are checked there, so they fire with the browser closed.');
      return;
    }
    const name = list?.name ?? existing?.listName;
    const result = await this.ruleEditor.use((e) => e.editAlert(existing?.rule ?? null, existing?.interval ?? '1d', name ?? 'list'));
    if (!result) {
      return;
    }
    const alert: ListAlert = {
      id: existing?.id ?? newId(),
      listId,
      listName: (name ?? 'List').slice(0, 60),
      symbols: list ? [...list.symbols] : (existing?.symbols ?? []),
      rule: result.rule,
      interval: result.interval,
      active: true,
      created: existing?.created ?? Date.now(),
    };
    const all = this.lists.list;
    await this.setLists(existing ? all.map((a) => (a.id === alert.id ? alert : a)) : [...all, alert]);
  }

  async editPortfolioAlert() {
    if (!this.portfolio.available) {
      toast('Portfolio alerts need the tickr server', 'It knows your trades and prices, so they fire with the browser closed.');
      return;
    }
    const result = await this.portfolioDialog.use((d) => d.open(this.portfolio.rule));
    if (!result) {
      return;
    }
    await this.setPortfolio(result === 'delete' ? null : result);
    if (result !== 'delete') {
      this.wantPush();
    }
  }

  private add(alert: AlertResult | undefined) {
    if (!alert || alert === 'delete') {
      return;
    }
    this.sync.set([...this.alerts, alert]);
    this.wantPush();
  }

  private wantPush() {
    void ensureNotificationPermission().then(() => this.sync.enablePush());
  }

  private update(id: string, change: (a: Alert) => Alert) {
    this.sync.set(this.alerts.map((a) => (a.id === id ? change(a) : a)));
  }

  private async setLists(next: ListAlert[]) {
    await this.lists.set(next).catch((e: unknown) => toast('Couldn’t save the alert', e instanceof Error ? e.message : String(e)));
  }

  private async setPortfolio(next: PortfolioAlert | null) {
    await this.portfolio.set(next).catch((e: unknown) => toast('Couldn’t save the portfolio alert', e instanceof Error ? e.message : String(e)));
  }

  private render() {
    this.panel.current?.render(this.alerts, this.sync.log, this.lists.list, this.portfolio.rule);
    const count =
      this.alerts.filter((a) => a.active).length + this.lists.list.filter((a) => a.active).length + Number(!!this.portfolio.rule?.active);
    $('.al-count').textContent = count ? String(count) : '';
  }

  // A portfolio-wide event names no symbol, so there is nothing to open.
  private notify(event: AlertEvent) {
    const body = event.message ?? `Price ${formatPrice(event.price, pricePrecision(event.price))}`;
    const open = event.symbol ? () => this.options.openSymbol(event.symbol) : undefined;
    toast(event.text, body, open);
    if (!this.sync.pushActive) {
      desktopNotify(event.text, body, open);
    }
    chime();
  }
}
