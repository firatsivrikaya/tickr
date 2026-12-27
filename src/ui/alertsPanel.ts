import { CONDITIONS, describeAlert, expired, studiesOf, type Alert, type AlertEvent } from '../alerts';
import { formatPrice, pricePrecision } from '../chart/format';
import { intervalLabel } from '../data/intervals';
import { tickerOf } from '../data/symbols';
import { describeRule } from '../indicators/rules';
import type { ListAlert } from '../../shared/listAlerts';
import { describeNewsAlert, type NewsAlert } from '../../shared/newsAlert';
import { describePortfolioAlert, type PortfolioAlert } from '../../shared/portfolioAlert';
import { dateText } from '../../shared/localeText';

const expiryText = (t: number) =>
  dateText(t, undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export interface AlertsPanelOptions {
  onOpen(symbol: string): void;
  onToggle(id: string): void;
  onEdit(id: string): void;
  onDelete(id: string): void;
  onNew(): void;
  onNotify(): void;
  onClearLog(): void;
  levelOf(alert: Alert): number;
  onListToggle(id: string): void;
  onListEdit(id: string): void;
  onListDelete(id: string): void;
  onPortfolioToggle(): void;
  onPortfolioEdit(): void;
  onPortfolioDelete(): void;
  onNewsToggle(): void;
  onNewsEdit(): void;
  onNewsDelete(): void;
}

const ICONS = {
  pause: '<path d="M5.5 3.5v9M10.5 3.5v9" />',
  play: '<path d="M5 3.5v9l7-4.5z" />',
  edit: '<path d="M10.5 2.5l3 3-8 8H2.5v-3z" />',
  remove: '<path d="M4 4l8 8M12 4l-8 8" />',
};

const icon = (name: keyof typeof ICONS) => `<svg viewBox="0 0 16 16" aria-hidden="true">${ICONS[name]}</svg>`;
const time = (ms: number) => dateText(ms, undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export class AlertsPanel {
  private readonly list: HTMLUListElement;
  private readonly log: HTMLUListElement;

  constructor(
    root: HTMLElement,
    private readonly opts: AlertsPanelOptions,
  ) {
    this.list = root.querySelector('.al-list')!;
    this.log = root.querySelector('.al-log')!;
    root.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const act = target.closest<HTMLElement>('[data-act]')?.dataset.act;
      const item = target.closest<HTMLElement>('[data-id], [data-list-alert], [data-portfolio-alert], [data-news-alert]');
      const id = item?.dataset.id;
      const list = item?.dataset.listAlert;
      if (item?.dataset.portfolioAlert !== undefined) {
        if (act === 'toggle') {
          opts.onPortfolioToggle();
        } else if (act === 'edit') {
          opts.onPortfolioEdit();
        } else if (act === 'delete') {
          opts.onPortfolioDelete();
        }
      } else if (item?.dataset.newsAlert !== undefined) {
        if (act === 'toggle') {
          opts.onNewsToggle();
        } else if (act === 'edit') {
          opts.onNewsEdit();
        } else if (act === 'delete') {
          opts.onNewsDelete();
        }
      } else if (list) {
        if (act === 'toggle') {
          opts.onListToggle(list);
        } else if (act === 'edit') {
          opts.onListEdit(list);
        } else if (act === 'delete') {
          opts.onListDelete(list);
        }
      } else if (act === 'new-news-alert') {
        opts.onNewsEdit();
      } else if (act === 'new-alert') {
        opts.onNew();
      } else if (act === 'notify') {
        opts.onNotify();
      } else if (act === 'clear-log') {
        opts.onClearLog();
      } else if (act === 'toggle' && id) {
        opts.onToggle(id);
      } else if (act === 'edit' && id) {
        opts.onEdit(id);
      } else if (act === 'delete' && id) {
        opts.onDelete(id);
      } else if (item?.dataset.symbol) {
        opts.onOpen(item.dataset.symbol);
      }
    });
  }

  render(alerts: Alert[], events: AlertEvent[], lists: ListAlert[] = [], portfolio: PortfolioAlert | null = null, news: NewsAlert | null = null) {
    this.list.replaceChildren(
      ...(portfolio ? [this.ruleRow('portfolio', 'Portfolio', describePortfolioAlert(portfolio), portfolio)] : []),
      ...(news ? [this.ruleRow('news', news.name, describeNewsAlert(news), news)] : []),
      ...lists.map((a) => {
        const li = document.createElement('li');
        li.dataset.listAlert = a.id;
        li.className = a.active ? 'al-watchlist' : 'al-watchlist paused';
        li.innerHTML =
          '<span class="al-main"><strong></strong><span class="al-cond"></span><small></small></span>' +
          `<span class="al-state">${a.active ? 'Active' : 'Paused'}</span>` +
          `<button class="icon-btn" data-act="toggle" title="${a.active ? 'Pause' : 'Resume'}">${icon(a.active ? 'pause' : 'play')}</button>` +
          `<button class="icon-btn" data-act="edit" title="Edit">${icon('edit')}</button>` +
          `<button class="icon-btn" data-act="delete" title="Delete">${icon('remove')}</button>`;
        li.querySelector('strong')!.textContent = a.listName;
        li.querySelector('.al-cond')!.textContent = `Any of ${a.symbols.length}: ${describeRule(a.rule)} · ${intervalLabel(a.interval)} close`;
        li.querySelector('small')!.textContent = a.message ?? '';
        return li;
      }),
      ...alerts.map((a) => {
        const li = document.createElement('li');
        li.dataset.id = a.id;
        li.dataset.symbol = a.symbol;
        li.className = a.active ? '' : 'paused';
        const state = a.active ? 'Active' : expired(a, Date.now()) ? 'Expired' : a.fired && !a.repeat ? 'Triggered' : 'Paused';
        li.innerHTML =
          '<span class="al-main"><strong></strong><span class="al-cond"></span><small></small></span>' +
          `<span class="al-state">${state}</span>` +
          `<button class="icon-btn" data-act="toggle" title="${a.active ? 'Pause' : 'Resume'}">${icon(a.active ? 'pause' : 'play')}</button>` +
          `<button class="icon-btn" data-act="edit" title="Edit">${icon('edit')}</button>` +
          `<button class="icon-btn" data-act="delete" title="Delete">${icon('remove')}</button>`;
        li.querySelector('strong')!.textContent = tickerOf(a.symbol);
        const until = a.active && a.expires !== undefined ? ` · until ${expiryText(a.expires)}` : '';
        li.querySelector('.al-cond')!.textContent = `${this.condition(a)}${a.repeat ? ' · every time' : ''}${until}`;
        li.querySelector('small')!.textContent = a.message ?? '';
        return li;
      }),
    );
    this.list.classList.toggle('empty', alerts.length + lists.length === 0 && !portfolio && !news);
    this.log.replaceChildren(
      ...events.map((ev) => {
        const li = document.createElement('li');
        li.dataset.symbol = ev.symbol;
        li.innerHTML = '<span></span><time></time>';
        li.querySelector('span')!.textContent = ev.text;
        li.querySelector('time')!.textContent = time(ev.time);
        return li;
      }),
    );
    this.log.classList.toggle('empty', events.length === 0);
  }

  private ruleRow(kind: 'portfolio' | 'news', name: string, what: string, a: { active: boolean; message?: string }) {
    const li = document.createElement('li');
    li.setAttribute(`data-${kind}-alert`, '');
    li.className = `al-${kind}${a.active ? '' : ' paused'}`;
    li.innerHTML =
      '<span class="al-main"><strong></strong><span class="al-cond"></span><small></small></span>' +
      `<span class="al-state">${a.active ? 'Active' : 'Paused'}</span>` +
      `<button class="icon-btn" data-act="toggle" title="${a.active ? 'Pause' : 'Resume'}">${icon(a.active ? 'pause' : 'play')}</button>` +
      `<button class="icon-btn" data-act="edit" title="Edit">${icon('edit')}</button>` +
      `<button class="icon-btn" data-act="delete" title="Delete">${icon('remove')}</button>`;
    li.querySelector('strong')!.textContent = name;
    li.querySelector('.al-cond')!.textContent = what;
    li.querySelector('small')!.textContent = a.message ?? '';
    return li;
  }

  private condition(a: Alert) {
    const price = (p: number) => formatPrice(p, pricePrecision(p));
    if (a.also) {
      const studies = studiesOf(a);
      const text = describeAlert(a, '', price(a.line ? this.opts.levelOf(a) : a.price)).trim();
      return `${text[0].toUpperCase()}${text.slice(1)}${studies.length > 0 && studies.every((s) => s.onClose) ? ' · bar close' : ''}`;
    }
    if (a.study) {
      const text = describeAlert(a, '', '').trim();
      const value = this.opts.levelOf(a);
      const when = `${intervalLabel(a.study.interval)}${a.study.onClose ? ' close' : ''}`;
      const now = !Number.isFinite(value) ? '' : a.study.script ? ` · ${value >= 0.5 ? 'on' : 'off'} now` : ` · now ${price(value)}`;
      return `${text[0].toUpperCase()}${text.slice(1)} · ${when}${now}`;
    }
    if (!a.line) {
      return `${CONDITIONS[a.condition]} ${price(a.price)}`;
    }
    const level = this.opts.levelOf(a);
    const verb = a.line.offset !== undefined ? `${CONDITIONS[a.condition]} channel` : `${CONDITIONS[a.condition]} ${a.line.label}`;
    return Number.isFinite(level) ? `${verb} · now ${price(level)}` : `${verb} · line has ended`;
  }
}
