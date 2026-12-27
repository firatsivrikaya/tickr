import { CONDITIONS, expired, termsOf, type Alert, type AlertEvent, type AlertLine, type AlertStudy } from './alerts';
import { AlertSync } from './alertSync';
import type { AlertBell } from './chart/Chart';
import type { AlertChoices, AlertResult } from './ui/alertDialog';
import { newId, type Drawing } from './chart/drawings';
import { formatPrice, pricePrecision } from './chart/format';
import { parseSymbol } from './data/symbols';
import type { DataFeed } from './data/types';
import { followDrawings } from './drawingAlerts';
import type { IndicatorAlert } from './indicators/registry';
import { ListAlerts } from './listAlerts';
import type { ListAlert } from '../shared/listAlerts';
import { ServerRule } from './serverRule';
import type { NewsAlert } from '../shared/newsAlert';
import type { PortfolioAlert } from '../shared/portfolioAlert';
import type { WatchlistData } from './store';
import { $ } from './ui/dom';
import { lazy } from './ui/lazy';
import { chime, desktopNotify, ensureNotificationPermission, toast, undoToast } from './ui/notify';

export interface AlertCenterOptions {
  scriptSource(hash: string): Promise<string | undefined>;
  watchlists(): WatchlistData[];
  choices(symbol: string): AlertChoices;
  openSymbol(symbol: string): void;
  newAlert(): void;
  onLines(): void;
  loadFailed(): void;
}

const unexpired = (a: Alert) => (expired(a, Date.now()) ? undefined : a.expires);

export class AlertCenter {
  private readonly sync: AlertSync;
  private readonly lists: ListAlerts;
  private readonly portfolio: ServerRule<PortfolioAlert>;
  private readonly news: ServerRule<NewsAlert>;
  private readonly options: AlertCenterOptions;
  private readonly dialog;
  private readonly portfolioDialog;
  private readonly newsDialog;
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
    this.portfolio = new ServerRule('/api/portfolio-alert', () => this.render());
    this.news = new ServerRule('/api/news-alert', () => this.render());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.startServerRules();
      }
    });
    const { loadFailed } = options;
    this.dialog = lazy(
      async () => 
        new (await import('./ui/alertDialog')).AlertDialog($<HTMLDialogElement>('#alert-dialog'), {
          choices: options.choices,
          levelOf: (symbol, term) => this.sync.termLevel(symbol, term),
        }),
      loadFailed,
    );
    this.portfolioDialog = lazy(
      async () => new (await import('./ui/portfolioAlertDialog')).PortfolioAlertDialog($<HTMLDialogElement>('#portfolio-alert-dialog')),
      loadFailed,
    );
    this.newsDialog = lazy(async () => new (await import('./ui/newsAlertDialog')).NewsAlertDialog(), loadFailed);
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
          onNewsToggle: () => {
            const { rule } = this.news;
            if (rule) {
              void this.setNews({ ...rule, active: !rule.active });
            }
          },
          onNewsEdit: () => void this.editNewsAlert(),
          onNewsDelete: () => this.removeNews(),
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
    return !!(this.dialog.current?.isOpen || this.portfolioDialog.current?.isOpen || this.newsDialog.current?.isOpen);
  }

  get serverAlerts() {
    return this.sync.mode === 'server' ? this.alerts : undefined;
  }

  start() {
    return this.sync.start();
  }

  get watchlistAlerts() {
    return this.lists.available ? this.lists.list : undefined;
  }

  async restoreLists(next: ListAlert[]) {
    await this.lists.start();
    if (!this.lists.available) {
      throw new Error('tickr’s server couldn’t be reached.');
    }
    await this.lists.set(next);
  }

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

  get newsAlert() {
    return this.news.available ? this.news.rule : undefined;
  }

  async restoreNewsAlert(next: NewsAlert | null) {
    await this.news.start();
    if (!this.news.available) {
      throw new Error('tickr’s server couldn’t be reached.');
    }
    await this.news.set(next);
  }

  private startServerRules() {
    void this.news.start();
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
      this.add(await this.dialog.use((d) => d.open(symbol, { price })));
    }
  }

  async createStudy(symbol: string, source: { study: AlertStudy; signals?: IndicatorAlert[] }) {
    this.add(await this.dialog.use((d) => d.open(symbol, source)));
  }

  async createLine(symbol: string, line: AlertLine) {
    this.add(await this.dialog.use((d) => d.open(symbol, { line })));
  }

  async edit(id: string) {
    const existing = this.alerts.find((a) => a.id === id);
    if (!existing) {
      return;
    }
    const alert = await this.dialog.use((d) => d.open(existing.symbol, {}, existing));
    if (alert === 'delete') {
      this.remove(id);
    } else if (alert) {
      this.update(id, () => alert);
    }
  }

  editBell(drawingId: string) {
    const alert = this.alerts.find((a) => termsOf(a).some((t) => t.line?.drawingId === drawingId));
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
    const at = removed.study || removed.also ? '' : ` at ${formatPrice(removed.price, pricePrecision(removed.price))}`;
    undoToast(`Deleted ${parseSymbol(removed.symbol).ticker} alert${at}`, () => {
      if (!this.alerts.some((a) => a.id === id)) {
        this.sync.set([...this.alerts, removed]);
      }
    });
  }

  lines(symbol: string) {
    return this.alerts.filter((a) => a.symbol === symbol && !a.line && !a.study).map(({ id, price, active }) => ({ id, price, active }));
  }

  bells(symbol: string) {
    const bells = new Map<string, AlertBell>();
    for (const a of this.alerts) {
      for (const { line, condition } of a.symbol === symbol ? termsOf(a) : []) {
        const id = line?.drawingId;
        if (!id || (bells.get(id)?.active && !a.active)) {
          continue;
        }
        bells.set(id, {
          active: a.active,
          title: `Alert: ${CONDITIONS[condition]} ${line.label}${a.active ? '' : ' (paused)'}. Click to edit.`,
          price: line.part && line.p1 === line.p2 ? line.p1 : undefined,
        });
      }
    }
    return bells;
  }

  followDrawings(symbol: string, drawings: Drawing[]) {
    const next = followDrawings(this.alerts, symbol, drawings);
    if (next !== this.alerts) {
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

  async editNewsAlert(list?: string) {
    if (!this.news.available) {
      toast('Earnings and news alerts need the tickr server', 'It watches for them, so they fire with the browser closed.');
      return;
    }
    const result = await this.newsDialog.use((d) => d.open(this.news.rule, this.options.watchlists(), list));
    if (result === 'delete') {
      this.removeNews();
    } else if (result) {
      await this.setNews(result);
      this.wantPush();
    }
  }

  private removeNews() {
    const removed = this.news.rule;
    if (removed) {
      void this.setNews(null);
      undoToast('Deleted the earnings and news alert', () => void this.setNews(removed));
    }
  }

  private async setNews(next: NewsAlert | null) {
    await this.news.set(next).catch((e: unknown) => toast('Couldn’t save the alert', e instanceof Error ? e.message : String(e)));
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
    this.panel.current?.render(this.alerts, this.sync.log, this.lists.list, this.portfolio.rule, this.news.rule);
    const count =
      this.alerts.filter((a) => a.active).length + this.lists.list.filter((a) => a.active).length + Number(!!this.portfolio.rule?.active) + Number(!!this.news.rule?.active);
    $('.al-count').textContent = count ? String(count) : '';
  }

  private notify(event: AlertEvent) {
    const body = event.message ?? `Price ${formatPrice(event.price, pricePrecision(event.price))}`;
    const open = event.symbol ? () => this.options.openSymbol(event.symbol) : undefined;
    toast(event.text, body, open);
    if (event.quiet) {
      return;
    }
    if (!this.sync.pushActive) {
      desktopNotify(event.text, body, open);
    }
    chime();
  }
}
