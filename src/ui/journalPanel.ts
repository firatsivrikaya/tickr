import './journal.css';
import { formatPrice, pricePrecision } from '../chart/format';
import { tickerOf } from '../data/symbols';
import { exitsOf, GROUPINGS, groupsOf, lessonOf, openBuys, readTags, resultsOf, tagsOf, type Exit, type GroupBy } from '../journal';
import { KEYS } from '../keys';
import { everyPortfolio, type Portfolio, type Trade } from '../portfolio';
import { statementPeriods } from '../portfolioStatement';
import { read, write } from '../storage';
import { MAX_NOTE } from '../../shared/trades';
import { setHtml, setText } from './dom';
import { escapeHtml } from './html';
import { qtyText, signedMoney, tone } from './money';
import { dateText } from '../../shared/localeText';

export interface JournalOptions {
  trades(): Trade[];
  shares(trades: Trade[]): Trade[];
  portfolios(): Portfolio[];
  save(trades: Trade[]): void;
  onSelect(symbol: string): void;
}

const SAVE_MS = 600;
const SHOWN = 100;
const CURVE_W = 300;
const CURVE_H = 56;
const EVERY = 'all';

const price = (v: number) => formatPrice(v, pricePrecision(v));
const percent = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(1)}%`;
const share = (v: number) => (Number.isFinite(v) ? `${v.toFixed(0)}%` : '—');
const dollars = (v: number) => (Number.isFinite(v) ? signedMoney(v) : '—');
const ratio = (v: number) => (v === Infinity ? '∞' : Number.isFinite(v) ? v.toFixed(2) : '—');
const days = (v: number) => (!Number.isFinite(v) ? '—' : v < 0.5 ? 'same day' : `${Math.round(v)} day${Math.round(v) === 1 ? '' : 's'}`);
const dayText = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const periodText = (p: string) =>
  p.length === 4 ? p : dateText(new Date(+p.slice(0, 4), +p.slice(5) - 1), undefined, { month: 'long', year: 'numeric' });

function curve(exits: readonly Exit[]) {
  let total = 0;
  const totals = [0, ...[...exits].reverse().map((e) => (total += e.net))];
  const [low, high] = [Math.min(...totals), Math.max(...totals)];
  const y = (v: number) => (high > low ? 2 + ((high - v) / (high - low)) * (CURVE_H - 4) : CURVE_H / 2).toFixed(1);
  const points = totals.map((v, i) => `${((i / (totals.length - 1)) * CURVE_W).toFixed(1)},${y(v)}`).join(' ');
  return (
    `<svg viewBox="0 0 ${CURVE_W} ${CURVE_H}" preserveAspectRatio="none" role="img" aria-label="Your result, trade by trade">` +
    `<line x1="0" x2="${CURVE_W}" y1="${y(0)}" y2="${y(0)}" /><polyline points="${points}" /></svg>`
  );
}

export class JournalPanel {
  private period: string | null = null;
  private portfolio = EVERY;
  private by: GroupBy;
  private open: string | null = null;
  private limit = SHOWN;
  // Drawing the list again would take the field being typed in away, so that waits until it is left.
  private writing = false;
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly root: HTMLElement,
    private readonly opts: JournalOptions,
  ) {
    const by = read<string>(KEYS.journalBy);
    this.by = by && Object.hasOwn(GROUPINGS, by) ? (by as GroupBy) : 'symbol';
    root.innerHTML = `
      <div class="jr-bar"><select name="period" aria-label="Period"></select><select name="portfolio" aria-label="Portfolio"></select></div>
      <p class="jr-empty">Record your trades in Portfolio. What you sold shows up here with its result, for your notes and tags.</p>
      <div class="jr-results">
        <div class="pt-account jr-figures"></div>
        <div class="jr-curve"></div>
        <p class="jr-lesson"></p>
        <div class="search-tabs jr-by" role="group" aria-label="Group by">${Object.entries(GROUPINGS)
          .map(([key, g]) => `<button type="button" data-by="${key}">${g.label}</button>`)
          .join('')}</div>
        <table class="jr-groups"><thead><tr><th></th><th>Trades</th><th>Won</th><th>Average</th><th>Result</th></tr></thead><tbody></tbody></table>
      </div>
      <section class="jr-closed"><h4>Closed</h4><ul class="pt-list" data-list="exits"></ul><button type="button" class="btn jr-more">Show more</button></section>
      <section class="jr-open"><h4>Still held</h4><ul class="pt-list" data-list="open"></ul></section>`;
    root.addEventListener('change', (e) => this.onChange(e.target as HTMLInputElement));
    root.addEventListener('input', (e) => this.onInput(e.target as HTMLInputElement));
    root.addEventListener('focusin', (e) => (this.writing = (e.target as HTMLElement).matches('[data-write]')));
    root.addEventListener('focusout', (e) => {
      this.keep((e.target as HTMLInputElement).dataset.write ?? '');
      if (this.writing && !root.contains(e.relatedTarget as Node | null)) {
        this.writing = false;
        this.update();
      }
    });
    root.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && (e.target as HTMLElement).matches('[data-exit]')) {
        e.preventDefault();
        this.onClick(e.target as HTMLElement);
      }
    });
    root.addEventListener('click', (e) => this.onClick(e.target as HTMLElement));
  }

  update() {
    if (this.writing) {
      return;
    }
    const all = this.opts.trades();
    const portfolios = everyPortfolio(this.opts.portfolios());
    const known = new Set(portfolios.map((p) => p.id));
    if (!known.has(this.portfolio)) {
      this.portfolio = EVERY;
    }
    const placeOf = (t: Trade) => (known.has(t.portfolio ?? '') ? (t.portfolio ?? '') : '');
    const trades = this.portfolio === EVERY ? all : all.filter((t) => placeOf(t) === this.portfolio);
    const shares = this.opts.shares(trades);
    const every = exitsOf(trades, shares, null);
    const periods = statementPeriods(every.map((e) => e.trade));
    if (this.period && !periods.includes(this.period)) {
      this.period = null;
    }
    this.fill('period', [['', 'All time'], ...periods.map((p): [string, string] => [p, periodText(p)])], this.period ?? '');
    this.fill('portfolio', [[EVERY, 'All portfolios'], ...portfolios.map((p): [string, string] => [p.id, p.name])], this.portfolio);
    this.el('[name=portfolio]').hidden = portfolios.length < 2;
    const exits = this.period ? exitsOf(trades, shares, this.period) : every;
    const held = openBuys(trades, shares);
    this.el('.jr-empty').hidden = every.length > 0;
    this.el('.jr-results').hidden = exits.length === 0;
    this.el('.jr-closed').hidden = exits.length === 0;
    this.el('.jr-open').hidden = held.length === 0;
    if (exits.length) {
      this.renderResults(exits);
    }
    setHtml(this.el('[data-list=exits]'), exits.slice(0, this.limit).map((e) => this.exitRow(e)).join(''));
    this.el('.jr-more').hidden = exits.length <= this.limit;
    setHtml(this.el('[data-list=open]'), held.map((t) => this.openRow(t)).join(''));
  }

  private el(selector: string) {
    return this.root.querySelector<HTMLElement>(selector)!;
  }

  private fill(name: string, options: [value: string, label: string][], value: string) {
    const select = this.root.querySelector<HTMLSelectElement>(`[name=${name}]`)!;
    setHtml(select, options.map(([v, label]) => `<option value="${escapeHtml(v)}">${escapeHtml(label)}</option>`).join(''));
    select.value = value;
  }

  private renderResults(exits: Exit[]) {
    const r = resultsOf(exits);
    const figure = (label: string, text: string, cls = '', title = '', below = '') =>
      `<div title="${title}"><small>${label}</small><strong class="${cls}">${text}</strong>${below ? `<small>${below}</small>` : ''}</div>`;
    setHtml(
      this.el('.jr-figures'),
      figure('Result', signedMoney(r.net), tone(r.net), 'What your sales earned, after fees') +
        figure('Won', share(r.winRate), '', 'How many of your sales made money', `of ${r.count}`) +
        figure('Profit factor', ratio(r.profitFactor), '', 'All gains divided by all losses. Above 1 you earn more than you lose.') +
        figure('Average win', dollars(r.averageWin), 'up', '', `held ${days(r.daysWon)}`) +
        figure('Average loss', dollars(r.averageLoss), 'down', '', `held ${days(r.daysLost)}`) +
        figure('Per trade', dollars(r.average), tone(r.average), 'The average result of a sale'),
    );
    setHtml(this.el('.jr-curve'), exits.length > 1 ? curve(exits) : '');
    const lesson = lessonOf(exits);
    setText(this.el('.jr-lesson'), lesson ?? '');
    this.el('.jr-lesson').hidden = !lesson;
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-by]')) {
      b.classList.toggle('active', b.dataset.by === this.by);
      b.setAttribute('aria-pressed', String(b.dataset.by === this.by));
    }
    setHtml(
      this.el('.jr-groups tbody'),
      groupsOf(exits, this.by)
        .map(
          ({ name, results: g }) =>
            `<tr><th scope="row">${escapeHtml(name)}</th><td>${g.count}</td><td>${share(g.winRate)}</td>` +
            `<td>${dollars(g.average)}</td><td class="${tone(g.net)}">${signedMoney(g.net)}</td></tr>`,
        )
        .join(''),
    );
  }

  private exitRow(e: Exit) {
    const { trade: t, sale } = e;
    const isOpen = this.open === t.id;
    const written = [...e.buys, t].some((x) => x.note);
    return (
      `<li data-exit="${escapeHtml(t.id)}" class="${isOpen ? 'active' : ''}" role="button" tabindex="0" aria-expanded="${isOpen}">` +
      `<span class="pt-main"><strong>${escapeHtml(tickerOf(t.symbol))}${written ? '<i class="jr-noted" title="Has a note"></i>' : ''}</strong>` +
      `<small>${dayText.format(t.time)} · held ${days(sale.days)}${e.tags.length ? ` · ${escapeHtml(e.tags.join(', '))}` : ''}</small></span>` +
      `<span class="pf-value"><span class="${tone(e.net)}">${signedMoney(e.net)}</span>${e.pct === null ? '' : `<small>${percent(e.pct)}</small>`}</span></li>` +
      (isOpen ? this.entry([...e.buys.map((b) => ({ trade: b, ask: 'Why you bought' })), { trade: t, ask: 'What you learned' }], t.symbol) : '')
    );
  }

  private openRow(t: Trade) {
    const isOpen = this.open === t.id;
    return (
      `<li data-exit="${escapeHtml(t.id)}" class="${isOpen ? 'active' : ''}" role="button" tabindex="0" aria-expanded="${isOpen}">` +
      `<span class="pt-main"><strong>${escapeHtml(tickerOf(t.symbol))}${t.note ? '<i class="jr-noted" title="Has a note"></i>' : ''}</strong>` +
      `<small>${dayText.format(t.time)}${t.tags?.length ? ` · ${escapeHtml(t.tags.join(', '))}` : ''}</small></span>` +
      `<span class="pf-value"><span>${qtyText(t.qty)} × ${price(t.price)}</span></span></li>` +
      (isOpen ? this.entry([{ trade: t, ask: 'Why you bought' }], t.symbol) : '')
    );
  }

  private entry(asked: { trade: Trade; ask: string }[], symbol: string) {
    const known = tagsOf(this.opts.trades());
    const field = ({ trade: t, ask }: { trade: Trade; ask: string }) => {
      const id = escapeHtml(t.id);
      const what = `${ask} · ${dayText.format(t.time)}, ${qtyText(t.qty)} × ${price(t.price)}`;
      return (
        `<label>${what}<textarea data-write="${id}" data-field="note" rows="2" maxlength="${MAX_NOTE}">${escapeHtml(t.note ?? '')}</textarea></label>` +
        `<input data-write="${id}" data-field="tags" list="jr-tags" value="${escapeHtml((t.tags ?? []).join(', '))}" placeholder="Tags, with commas between" aria-label="Tags" autocomplete="off" />`
      );
    };
    return (
      `<li class="jr-entry">${asked.map(field).join('')}` +
      `<datalist id="jr-tags">${known.map((t) => `<option value="${escapeHtml(t)}"></option>`).join('')}</datalist>` +
      `<button type="button" class="btn" data-chart="${escapeHtml(symbol)}">Open chart</button></li>`
    );
  }

  private onChange(field: HTMLInputElement) {
    if (field.name === 'period') {
      this.period = field.value || null;
    } else if (field.name === 'portfolio') {
      this.portfolio = field.value;
    } else {
      return;
    }
    this.limit = SHOWN;
    this.update();
  }

  private onInput(field: HTMLInputElement) {
    const id = field.dataset.write;
    if (id) {
      clearTimeout(this.timers.get(id));
      this.timers.set(id, setTimeout(() => this.keep(id), SAVE_MS));
    }
  }

  // Saves what was written about a trade, if anything was since the last time.
  private keep(id: string) {
    if (!this.timers.has(id)) {
      return;
    }
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    const field = (name: string) => this.root.querySelector<HTMLInputElement>(`[data-write="${CSS.escape(id)}"][data-field=${name}]`)!;
    const note = field('note').value.trim();
    const trades = this.opts.trades();
    const tags = readTags(field('tags').value, tagsOf(trades.filter((t) => t.id !== id)));
    this.opts.save(trades.map((t) => (t.id === id ? { ...t, note, tags } : t)));
  }

  private onClick(target: HTMLElement) {
    const { by } = target.closest<HTMLElement>('[data-by]')?.dataset ?? {};
    const row = target.closest<HTMLElement>('[data-exit]')?.dataset.exit;
    const chart = target.closest<HTMLElement>('[data-chart]')?.dataset.chart;
    if (by) {
      this.by = by as GroupBy;
      write(KEYS.journalBy, by);
    } else if (row) {
      this.open = this.open === row ? null : row;
    } else if (chart) {
      this.opts.onSelect(chart);
      return;
    } else if (target.closest('.jr-more')) {
      this.limit += SHOWN;
    } else {
      return;
    }
    this.update();
  }
}
