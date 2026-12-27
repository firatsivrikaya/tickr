import { formatPrice, pricePrecision } from '../chart/format';
import type { ScreenerInfo, ScreenerListener, ScreenerMarket, ScreenerRow } from '../data/screener';
import { feedErrorKind, type Candle, type ConnectionState } from '../data/types';
import { intervalLabel, intervalMs, isInterval, type Interval } from '../data/intervals';
import { STALE_AFTER_MS } from '../data/stocksScreener';
import { batches } from '../data/stocks';
import { showContextMenu, type MenuItem } from './contextMenu';
import { applyQuery, formatUsd, type ScreenerQuery, type ScreenerSortKey } from './screenerQuery';
import { escapeHtml } from './html';
import { PLUS_ICON, REMOVE_ICON } from './icons';
import { RuleEditor } from './ruleEditor';
import { KEYS } from '../keys';
import { read, write } from '../storage';
import {
  barsFor,
  describeRule,
  evaluateRule,
  lastOutputs,
  readRule,
  ruleContext,
  isScriptRule,
  RULE_PRESETS,
  ruleIndicators,
  ruleScripts,
  sameRule,
  signalOf,
  shownLabel,
  type RuleResult,
  type ScreenRule,
} from '../indicators/rules';
import { indicatorById } from '../indicators/registry';
import { startListScreener } from '../data/listScreener';
import { parseSymbol } from '../data/symbols';
import type { DataFeed } from '../data/types';
import { download, fileStem } from '../export';
import type { WatchlistData } from '../store';
import { RuleScan } from './ruleScan';
import { ScreenerCharts } from './screenerCharts';
import { screenerCsv } from './screenerExport';
import { SYMBOL_DRAG_TYPE } from './watchlist';
import { numberText } from '../../shared/localeText';

export interface ScreenerOptions {
  start(market: ScreenerMarket, onRows: ScreenerListener, onState: (s: ConnectionState) => void): (() => void) | null;
  onSelect(symbol: string): void;
  watchlistMenu(symbol: string): MenuItem[];
  candles(symbol: string, interval: Interval, limit: number, background: boolean): Promise<Candle[]>;
  openHeatmap(market: ScreenerMarket): void;
  watchlists(): WatchlistData[];
  tickers: DataFeed['subscribeTickers'];
  scripts(): Promise<void>;
  prefetch(symbol: string): void;
}

interface Prefs extends ScreenerQuery {
  market: ScreenerMarket | 'list';
  watchlist: string;
  rules: ScreenRule[];
  ruleInterval: Interval;
}

const RULE_INTERVALS: Interval[] = ['15m', '1h', '4h', '1d', '1w'];
const RULE_TTL_MS = 120_000;
const RULE_RETRY_MS = 5000;
// Binance answers many requests at once over one connection, and its weight meter turns background ones away before
// the limit, so a crypto scan isn't held back to a few at a time.
const RULE_CONCURRENCY: Record<Prefs['market'], number> = { crypto: 64, perps: 32, us: 2, list: 16 };
const BATCH_CONCURRENCY = 100;
const RECENT_BARS = 90;

interface Slot {
  el: HTMLDivElement;
  ticker: HTMLSpanElement;
  quote: HTMLSpanElement;
  price: HTMLSpanElement;
  pct: HTMLSpanElement;
  volume: HTMLSpanElement;
  range: HTMLSpanElement;
  value: HTMLSpanElement;
  shown: { id: string; price: string; pct: string; volume: string; range: number; value: string; index: number };
}

const SLOW_NOTICE_MS = 3000;
const STALLED_NOTICE_MS = 15_000;
const ROW_H = 30;
const OVERSCAN = 6;
const IDLE_STOP_MS = 30_000;
const QUOTES = ['USDT', 'USDC', 'FDUSD', 'BTC', 'ETH', 'EUR', 'TRY', ''];
const US_LISTS: [list: string, label: string, sort: ScreenerSortKey, dir: 1 | -1][] = [
  ['active', 'Most active', 'volumeUsd', -1],
  ['gainers', 'Gainers', 'changePct', -1],
  ['losers', 'Losers', 'changePct', 1],
  ['gaps', 'Gaps', 'gap', -1],
  ['volume', 'Unusual volume', 'relVolume', -1],
  ['', 'All', 'volumeUsd', -1],
];
const SORT_KEYS: ScreenerSortKey[] = ['ticker', 'price', 'changePct', 'volumeUsd', 'range', 'gap', 'relVolume', 'rule'];
// What a list is about, shown in the place of the range.
const OWN_COLUMN: Record<string, { sort: 'gap' | 'relVolume'; label: string; title: string }> = {
  gaps: { sort: 'gap', label: 'Gap', title: 'How far from the last close the day opened' },
  volume: { sort: 'relVolume', label: '× usual', title: 'Volume today, as times the average whole day over the last 20' },
};
const DEFAULTS: Prefs = {
  market: 'crypto',
  watchlist: '',
  quote: 'USDT',
  list: 'active',
  text: '',
  minVolume: 1e6,
  sort: 'volumeUsd',
  dir: -1,
  rules: [],
  ruleInterval: '1d',
};

const hasScriptId = (r: unknown): r is ScreenRule => typeof (r as ScreenRule)?.id === 'string' && isScriptRule(r as ScreenRule);

function loadPrefs(): Prefs {
  const saved = read<Partial<Prefs>>(KEYS.screener) ?? {};
  return {
    ...DEFAULTS,
    market: saved.market === 'us' || saved.market === 'perps' || saved.market === 'list' ? saved.market : 'crypto',
    watchlist: typeof saved.watchlist === 'string' ? saved.watchlist : '',
    quote: typeof saved.quote === 'string' && QUOTES.includes(saved.quote) ? saved.quote : DEFAULTS.quote,
    list: typeof saved.list === 'string' && US_LISTS.some(([l]) => l === saved.list) ? saved.list : DEFAULTS.list,
    minVolume: typeof saved.minVolume === 'number' && saved.minVolume >= 0 ? saved.minVolume : DEFAULTS.minVolume,
    sort: saved.sort && SORT_KEYS.includes(saved.sort) ? saved.sort : DEFAULTS.sort,
    dir: saved.dir === 1 ? 1 : -1,
    rules: Array.isArray(saved.rules) ? saved.rules.flatMap((r) => readRule(r) ?? (hasScriptId(r) ? [r] : [])) : [],
    ruleInterval: isInterval(saved.ruleInterval) && RULE_INTERVALS.includes(saved.ruleInterval) ? saved.ruleInterval : DEFAULTS.ruleInterval,
  };
}

function savePrefs({ text: _, ...prefs }: Prefs) {
  write(KEYS.screener, prefs);
}

const dayFormats = new Map<string, Intl.DateTimeFormat>();

function tradingDay({ asOf, timeZone }: ScreenerInfo) {
  let format = dayFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', { weekday: 'short', day: 'numeric', month: 'short', timeZone });
    dayFormats.set(timeZone, format);
  }
  return format.format(asOf);
}

export class Screener {
  private readonly prefs = loadPrefs();
  private readonly list: HTMLElement;
  private readonly spacer: HTMLElement;
  private readonly status: HTMLElement;
  private readonly empty: HTMLElement;
  private readonly slots: Slot[] = [];
  private rows: ScreenerRow[] = [];
  private view: ScreenerRow[] = [];
  private activeId: string | null = null;
  private state: ConnectionState | 'unsupported' = 'connecting';
  private stop: (() => void) | null = null;
  private info: ScreenerInfo | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private waitTimers: ReturnType<typeof setTimeout>[] = [];
  private startedAt = 0;
  private readonly retry: HTMLButtonElement;
  private frame = 0;
  private dirty = false;
  private base: ScreenerRow[] = [];
  private checked = new Map<string, { at: number; results: (RuleResult | null)[]; recent?: Candle[] }>();
  private editor: RuleEditor | null = null;
  private queue: string[] = [];
  private queued = new Set<string>();
  private inflight = 0;
  private scanGen = 0;
  private refilterFrame = 0;
  private awaitingScripts = this.prefs.rules.some(isScriptRule);
  private readonly scripted = new RuleScan();
  private charts: ScreenerCharts | null = null;
  private scriptError = '';
  private listed = '';

  constructor(
    private readonly root: HTMLElement,
    private readonly opts: ScreenerOptions,
  ) {
    this.list = root.querySelector('.sc-list')!;
    this.spacer = root.querySelector('.sc-spacer')!;
    this.status = root.querySelector('.sc-status')!;
    this.empty = root.querySelector('.sc-empty')!;
    this.retry = root.querySelector('.sc-retry')!;
    this.retry.addEventListener('click', () => this.restart());
    root.querySelector('.sc-heatmap')!.addEventListener('click', () => this.opts.openHeatmap(this.prefs.market === 'list' ? 'us' : this.prefs.market));
    root.querySelector('.sc-charts-btn')!.addEventListener('click', () => {
      this.charts ??= new ScreenerCharts({
        candles: (symbol, interval, limit) => opts.candles(symbol, interval, limit, false),
        known: (id, interval) => (interval === this.prefs.ruleInterval ? (this.checked.get(id)?.recent ?? null) : null),
        onSelect: opts.onSelect,
      });
      this.charts.open(this.view);
    });
    root.querySelector('.sc-csv')!.addEventListener('click', () => this.exportCsv());

    const market = root.querySelector<HTMLSelectElement>('.sc-market')!;
    this.fillMarkets();
    market.addEventListener('pointerdown', () => this.fillMarkets());
    market.addEventListener('focus', () => this.fillMarkets());
    market.addEventListener('change', () => {
      const [kind, list = ''] = market.value.split(/:(.*)/);
      this.prefs.market = kind as Prefs['market'];
      this.prefs.watchlist = list;
      this.persist();
      this.restart();
    });
    const search = root.querySelector<HTMLInputElement>('.sc-search')!;
    search.addEventListener('input', () => {
      this.prefs.text = search.value;
      this.refilter();
    });
    const volume = root.querySelector<HTMLSelectElement>('.sc-volume')!;
    volume.value = String(this.prefs.minVolume);
    if (volume.selectedIndex < 0) {
      volume.value = String((this.prefs.minVolume = DEFAULTS.minVolume));
    }
    volume.addEventListener('change', () => {
      this.prefs.minVolume = Number(volume.value);
      this.persist();
      this.refilter();
    });
    root.querySelector('.sc-rules')!.addEventListener('click', (e) => void this.onRuleClick(e));
    root.querySelector('.sc-rules')!.addEventListener('change', (e) => {
      const select = e.target as HTMLSelectElement;
      if (!select.matches('.sc-rule-tf')) {
        return;
      }
      this.prefs.ruleInterval = select.value;
      this.rulesChanged();
    });
    const quotes = root.querySelector<HTMLElement>('.sc-quotes')!;
    quotes.addEventListener('click', (e) => {
      const b = (e.target as HTMLElement).closest<HTMLElement>('[data-quote], [data-list]');
      if (!b) {
        return;
      }
      if (b.dataset.quote !== undefined) {
        this.prefs.quote = b.dataset.quote;
      } else {
        const [list, , sort, dir] = US_LISTS.find(([l]) => l === b.dataset.list)!;
        Object.assign(this.prefs, { list, sort, dir });
      }
      this.persist();
      this.refilter();
    });
    root.querySelector('.sc-cols')!.addEventListener('click', (e) => {
      const key = (e.target as HTMLElement).closest<HTMLElement>('[data-sort]')?.dataset.sort as ScreenerSortKey | undefined;
      if (!key) {
        return;
      }
      if (this.prefs.sort === key) {
        this.prefs.dir = this.prefs.dir === 1 ? -1 : 1;
      } else {
        [this.prefs.sort, this.prefs.dir] = [key, key === 'ticker' ? 1 : -1];
      }
      this.persist();
      this.refilter();
    });

    this.list.addEventListener('scroll', () => this.schedule());
    this.list.addEventListener('click', (e) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>('[data-symbol]')?.dataset.symbol;
      if (!id) {
        return;
      }
      this.setActive(id);
      this.opts.onSelect(id);
    });
    this.list.addEventListener('keydown', (e) => this.onKey(e));
    this.list.addEventListener('pointerover', (e) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>('[data-symbol]')?.dataset.symbol;
      if (id && e.pointerType !== 'touch') {
        this.opts.prefetch(id);
      }
    });
    this.list.addEventListener('contextmenu', (e) => this.onContextMenu(e));
    this.list.addEventListener('dragstart', (e) => {
      const id = (e.target as HTMLElement).closest<HTMLElement>('[data-symbol]')?.dataset.symbol;
      if (!id || !e.dataTransfer) {
        return;
      }
      e.dataTransfer.setData(SYMBOL_DRAG_TYPE, id);
      e.dataTransfer.setData('text/plain', this.rows.find((r) => r.id === id)?.ticker ?? id);
      e.dataTransfer.effectAllowed = 'copy';
    });
    // Restarting renders into the list being observed; doing it inside the callback trips the browser's
    // "ResizeObserver loop" error, so it waits for the next frame.
    new ResizeObserver(() => requestAnimationFrame(() => this.onVisibility())).observe(this.list);
    this.renderRules();
    this.renderControls();
    if (this.awaitingScripts) {
      void this.readScriptRules();
    }
  }

  private async readScriptRules() {
    await this.opts.scripts();
    const defs = [...ruleIndicators(), ...ruleScripts()];
    this.prefs.rules = this.prefs.rules.flatMap((r) => readRule(r, defs) ?? []);
    this.awaitingScripts = false;
    this.renderRules();
    this.refilter();
  }

  showGainers(market: ScreenerMarket) {
    const moved = this.prefs.market !== market;
    Object.assign(this.prefs, { market, sort: 'changePct', dir: -1, ...(market === 'us' ? { list: 'gainers' } : {}) });
    this.fillMarkets();
    this.persist();
    if (moved) {
      this.restart();
    } else {
      this.refilter();
    }
  }

  private fillMarkets() {
    const select = this.root.querySelector<HTMLSelectElement>('.sc-market')!;
    const group = select.querySelector('optgroup')!;
    group.replaceChildren(...this.opts.watchlists().map((l) => new Option(l.name, `list:${l.id}`)));
    if (this.prefs.market === 'list' && !this.watchlist) {
      this.prefs.market = DEFAULTS.market;
    }
    select.value = this.prefs.market === 'list' ? `list:${this.prefs.watchlist}` : this.prefs.market;
  }

  private get watchlist() {
    return this.opts.watchlists().find((l) => l.id === this.prefs.watchlist);
  }

  private exportCsv() {
    const csv = screenerCsv(this.view, this.prefs.rules, (id) => this.checked.get(id)?.results);
    const name = this.prefs.market === 'list' ? this.watchlist?.name.replace(/[\\/:*?"<>|\s]+/g, '-') || 'list' : this.prefs.market;
    download(`${fileStem(`screener_${name}`, this.prefs.ruleInterval)}.csv`, new Blob([csv], { type: 'text/csv' }));
  }

  private onVisibility() {
    const visible = this.list.clientHeight > 0;
    clearTimeout(this.idleTimer);
    if (visible) {
      this.fillMarkets();
      const moved = this.prefs.market === 'list' && this.watchlist?.symbols.join() !== this.listed;
      if (moved || (!this.stop && this.state !== 'unsupported')) {
        this.restart();
      }
      this.schedule();
    } else if (this.stop) {
      this.idleTimer = setTimeout(() => this.halt(), IDLE_STOP_MS);
    }
  }

  private halt() {
    this.stop?.();
    this.stop = null;
    this.queue = [];
    this.queued.clear();
    this.waitTimers.forEach(clearTimeout);
    this.waitTimers = [];
  }

  private restart() {
    this.halt();
    this.scanGen++;
    this.checked.clear();
    this.rows = [];
    this.info = null;
    this.state = 'connecting';
    this.scriptError = '';
    const { market } = this.prefs;
    const symbols = this.watchlist?.symbols ?? [];
    this.listed = symbols.join();
    const start: ScreenerOptions['start'] = (m, onRows, onState) =>
      market === 'list' ? startListScreener(this.opts.tickers, symbols, onRows, onState) : this.opts.start(m, onRows, onState);
    const stop = start(
      market as ScreenerMarket,
      (rows, _changed, info) => {
        if (market === 'list' && this.watchlist?.symbols.join() !== this.listed) {
          return this.restart();
        }
        this.rows = rows;
        this.info = info ?? null;
        this.refilter();
      },
      (state) => {
        this.state = state;
        this.renderStatus();
      },
    );
    this.stop = stop;
    if (!stop) {
      this.state = 'unsupported';
    }
    this.startedAt = Date.now();
    this.waitTimers = [SLOW_NOTICE_MS, STALLED_NOTICE_MS].map((ms) => setTimeout(() => this.renderStatus(), ms));
    this.refilter();
  }

  private persist() {
    savePrefs(this.prefs);
    this.renderRules();
    this.renderControls();
  }

  private refilter() {
    const { market } = this.prefs;
    const us = market === 'us';
    const query = us ? { ...this.prefs, quote: '' } : market === 'list' ? { ...this.prefs, quote: '', list: '', minVolume: 0 } : { ...this.prefs, list: '' };
    const known = query.sort === 'rule' ? this.prefs.rules.length > 0 : us || (query.sort !== 'gap' && query.sort !== 'relVolume');
    if (!known) {
      query.sort = 'volumeUsd';
    }
    this.base = applyQuery(this.rows, query, (id) => this.checked.get(id)?.results[0]?.value ?? NaN);
    this.view = this.prefs.rules.length ? this.base.filter((r) => this.passes(r.id)) : this.base;
    if (this.prefs.rules.length && this.stop && !this.awaitingScripts) {
      this.scan();
    }
    this.spacer.style.height = `${this.view.length * ROW_H}px`;
    const mixed = us || market === 'list';
    this.list.classList.toggle('show-quote', mixed || !this.prefs.quote);
    this.list.classList.toggle('us', mixed);
    this.list.setAttribute('aria-rowcount', String(this.view.length));
    this.renderStatus();
    this.schedule();
    if (this.charts?.isOpen) {
      this.charts.update(this.view);
    }
  }

  private passes(id: string) {
    const entry = this.checked.get(id);
    return !!entry && entry.results.every((r) => r?.pass);
  }

  private rulesChanged() {
    this.scriptError = '';
    this.scanGen++;
    this.checked.clear();
    this.queue = [];
    this.queued.clear();
    this.persist();
    this.refilter();
  }

  private scan() {
    const now = Date.now();
    for (const r of this.base) {
      const entry = this.checked.get(r.id);
      if (this.queued.has(r.id) || (entry && now - entry.at < RULE_TTL_MS)) {
        continue;
      }
      this.queued.add(r.id);
      this.queue.push(r.id);
    }
    this.pump();
  }

  private pump() {
    const { market, ruleInterval } = this.prefs;
    const stocks = market === 'us' || (market === 'list' && this.base.every((r) => parseSymbol(r.id).market === 'us'));
    const limit = stocks && batches(ruleInterval) ? BATCH_CONCURRENCY : RULE_CONCURRENCY[market];
    while (this.inflight < limit && this.queue.length) {
      const id = this.queue.shift()!;
      this.inflight++;
      void this.check(id, this.scanGen).finally(() => {
        this.inflight--;
        this.pump();
      });
    }
  }

  private async check(id: string, gen: number) {
    const { rules, ruleInterval } = this.prefs;
    try {
      const candles = await this.opts.candles(id, ruleInterval, barsFor(rules), true);
      if (gen !== this.scanGen) {
        return;
      }
      const recent = candles.slice(-RECENT_BARS);
      if (rules.some(isScriptRule)) {
        const { results, error } = await this.scripted.evaluate(rules, candles, intervalMs(ruleInterval), parseSymbol(id).market === 'us');
        if (gen !== this.scanGen) {
          return;
        }
        this.scriptError = error ?? this.scriptError;
        this.checked.set(id, { at: Date.now(), results, recent });
      } else {
        const outputs = lastOutputs(rules, candles, ruleContext(intervalMs(ruleInterval)));
        this.checked.set(id, { at: Date.now(), results: rules.map((r) => evaluateRule(r, candles, outputs)), recent });
      }
    } catch (e) {
      if (gen !== this.scanGen) {
        return;
      }
      const kind = feedErrorKind(e);
      if (kind === 'busy' || kind === 'network') {
        setTimeout(() => {
          if (gen !== this.scanGen) {
            return;
          }
          this.queue.push(id);
          this.pump();
        }, RULE_RETRY_MS);
        return;
      }
      this.checked.set(id, { at: Date.now(), results: rules.map(() => null) });
    }
    this.queued.delete(id);
    this.refilterFrame ||= requestAnimationFrame(() => {
      this.refilterFrame = 0;
      this.refilter();
    });
  }

  private renderRules() {
    const el = this.root.querySelector<HTMLElement>('.sc-rules')!;
    const { rules, ruleInterval } = this.prefs;
    const options = RULE_INTERVALS.map(
      (iv) => `<option value="${iv}"${iv === ruleInterval ? ' selected' : ''}>${intervalLabel(iv)}</option>`,
    ).join('');
    el.innerHTML =
      rules
        .map((r, i) => ({ r, i }))
        .filter(({ r }) => !this.awaitingScripts || !isScriptRule(r))
        .map(
          ({ r, i }) =>
            `<span class="sc-rule"><button data-rule="${i}" title="Edit this rule">${escapeHtml(describeRule(r))}</button>` +
            `<button data-remove="${i}" title="Remove" aria-label="Remove ${escapeHtml(describeRule(r))}">${REMOVE_ICON}</button></span>`,
        )
        .join('') +
      `<button class="sc-add-rule" data-add-rule title="Only show rows whose indicators or scripts pass a rule">${PLUS_ICON}Indicator</button>` +
      (this.awaitingScripts ? '<span class="sc-waiting">Loading scripts…</span>' : '') +
      (rules.length ? `<select class="sc-rule-tf" aria-label="Timeframe the rules check">${options}</select>` : '');
    this.root.querySelector('.sc-grid')!.classList.toggle('rules', rules.length > 0);
    const column = this.root.querySelector<HTMLElement>('.sc-extra')!;
    const own = this.ownColumn;
    this.root.querySelector('.sc-grid')!.classList.toggle('own', !!own);
    column.dataset.sort = own?.sort ?? 'rule';
    column.textContent = rules.length ? shownLabel(rules[0]) || 'Value' : (own?.label ?? '');
    column.title = rules.length ? `${describeRule(rules[0])}: the value on the latest bar` : (own?.title ?? '');
  }

  private async onRuleClick(e: Event) {
    const target = e.target as HTMLElement;
    const button = target.closest<HTMLElement>('button');
    if (!button) {
      return;
    }
    const { rules } = this.prefs;
    if (button.dataset.remove !== undefined) {
      this.prefs.rules = rules.filter((_, i) => i !== Number(button.dataset.remove));
      return this.rulesChanged();
    }
    if (button.dataset.addRule !== undefined) {
      const r = button.getBoundingClientRect();
      showContextMenu(
        r.left,
        r.bottom + 4,
        [
          { label: 'Any indicator or script…', action: () => void this.editRule(null) },
          'separator',
          ...RULE_PRESETS.map((preset) => ({
            label: describeRule(preset),
            disabled: rules.some((x) => sameRule(x, preset)),
            action: () => this.setRules([...rules, preset]),
          })),
        ],
      );
      return;
    }
    if (button.dataset.rule === undefined) {
      return;
    }
    await this.editRule(Number(button.dataset.rule));
  }

  private async editRule(index: number | null) {
    this.editor ??= new RuleEditor();
    const rule = await this.editor.editWithScripts(
      index === null ? null : this.prefs.rules[index],
      this.opts.scripts(),
    );
    if (!rule) {
      return;
    }
    const { rules } = this.prefs;
    if (index === null) {
      if (!rules.some((x) => sameRule(x, rule))) {
        this.setRules([...rules, rule]);
      }
    } else if (!sameRule(rules[index], rule)) {
      this.setRules(rules.map((x, k) => (k === index ? rule : x)));
    }
  }

  private setRules(rules: ScreenRule[]) {
    this.prefs.rules = rules;
    this.rulesChanged();
  }

  private get ownColumn() {
    const { market, list, rules } = this.prefs;
    return market === 'us' && !rules.length && Object.hasOwn(OWN_COLUMN, list) ? OWN_COLUMN[list] : undefined;
  }

  private valueText({ id, gap = NaN, relVolume = NaN }: ScreenerRow) {
    const own = this.ownColumn;
    if (own) {
      return own.sort === 'gap' ? `${gap > 0 ? '+' : ''}${gap.toFixed(1)}%` : `${relVolume.toFixed(1)}×`;
    }
    const rule = this.prefs.rules[0];
    const entry = rule && this.checked.get(id);
    if (!entry) {
      return '';
    }
    if (signalOf(rule)) {
      return entry.results[0]?.pass ? 'Yes' : '—';
    }
    const v = entry.results[0]?.value;
    if (v === undefined || !Number.isFinite(v)) {
      return '—';
    }
    if (indicatorById(rule.id)?.overlay) {
      return formatPrice(v, pricePrecision(v));
    }
    const abs = Math.abs(v);
    if (abs >= 1e5) {
      return formatUsd(v).slice(1);
    }
    return v.toFixed(abs >= 100 ? 1 : 2);
  }

  private schedule() {
    this.dirty = true;
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      if (this.dirty) {
        this.renderWindow();
      }
    });
  }

  private renderControls() {
    const us = this.prefs.market === 'us';
    const chips = this.root.querySelector<HTMLElement>('.sc-quotes')!;
    const list = this.prefs.market === 'list';
    chips.hidden = list;
    this.root.querySelector<HTMLElement>('.sc-volume')!.hidden = list;
    if (chips.dataset.market !== this.prefs.market) {
      chips.dataset.market = this.prefs.market;
      chips.setAttribute('aria-label', us ? 'List' : 'Quote currency');
      const items: [key: 'quote' | 'list', value: string, label: string][] = us
        ? US_LISTS.map(([l, label]) => ['list', l, label])
        : QUOTES.map((q) => ['quote', q, q || 'All']);
      chips.replaceChildren(
        ...items.map(([key, value, label]) => {
          const b = document.createElement('button');
          b.textContent = label;
          b.dataset[key] = value;
          b.setAttribute('role', 'radio');
          return b;
        }),
      );
    }
    for (const b of chips.querySelectorAll<HTMLElement>('[data-quote], [data-list]')) {
      const on = us ? b.dataset.list === this.prefs.list : b.dataset.quote === this.prefs.quote;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    }
    for (const b of this.root.querySelectorAll<HTMLElement>('.sc-cols [data-sort]')) {
      const on = b.dataset.sort === this.prefs.sort;
      b.dataset.dir = on ? (this.prefs.dir === 1 ? 'asc' : 'desc') : '';
      b.setAttribute('aria-sort', on ? (this.prefs.dir === 1 ? 'ascending' : 'descending') : 'none');
    }
  }

  private renderStatus() {
    const { state, info } = this;
    const us = this.prefs.market === 'us';
    const list = this.prefs.market === 'list';
    const noun = list ? 'symbols' : us ? 'stocks' : 'pairs';
    const blank = list && !this.watchlist?.symbols.length;
    const shut = !!info && Date.now() - info.asOf > STALE_AFTER_MS + info.delayedMinutes * 60_000;
    const pending = this.prefs.rules.length ? this.base.filter((r) => !this.checked.has(r.id)).length : 0;
    const count = this.prefs.rules.length
      ? `${numberText(this.view.length, 'en-US')} ${this.view.length === 1 ? 'match' : 'matches'}${pending ? ` · checking ${numberText(this.base.length - pending, 'en-US')} of ${numberText(this.base.length, 'en-US')}` : ` of ${numberText(this.base.length, 'en-US')} ${noun}`}`
      : `${numberText(this.view.length, 'en-US')} of ${numberText(this.rows.length, 'en-US')} ${noun}`;
    const waited = Date.now() - this.startedAt;
    const stalled = !this.rows.length && state !== 'unsupported' && (state === 'closed' || waited >= STALLED_NOTICE_MS);
    const text =
      state === 'unsupported' || blank
        ? ''
        : !this.rows.length
          ? state === 'closed'
            ? 'Can’t reach the market. Retrying…'
            : stalled
              ? 'Slow to respond. Still trying…'
              : `${waited >= SLOW_NOTICE_MS ? 'Still loading' : 'Loading'} ${list ? 'the list' : us ? 'US stocks' : 'every pair'}…`
          : state === 'closed'
            ? 'Reconnecting. Prices may be stale'
            : shut
              ? `${count} · Market closed · data from ${tradingDay(info)}`
              : this.scriptError
                ? `${count} · Script error: ${this.scriptError}`
                : info?.delayedMinutes
                ? `${count} · delayed ${info.delayedMinutes} min`
                : count;
    const live = state === 'open' && this.rows.length > 0 && !shut;
    this.status.className = `sc-status ${live ? 'open' : state === 'closed' ? 'closed' : ''}`;
    this.status.querySelector('span')!.textContent = text;
    this.retry.hidden = !stalled || blank;
    this.list.classList.toggle('stale', state === 'closed' && this.rows.length > 0);
    this.empty.hidden = state !== 'unsupported' && !blank && (this.view.length > 0 || this.rows.length === 0);
    this.empty.textContent = state === 'unsupported' ? 'No screener for this market yet.' : blank ? 'This watchlist is empty.' : `No ${noun} match these filters.`;
  }

  private renderWindow() {
    this.dirty = false;
    const height = this.list.clientHeight;
    if (height === 0) {
      return;
    }
    const first = Math.max(0, Math.floor(this.list.scrollTop / ROW_H) - OVERSCAN);
    const count = Math.ceil(height / ROW_H) + OVERSCAN * 2;
    while (this.slots.length < count) {
      this.slots.push(this.createSlot());
    }
    let activeSlot: Slot | null = null;
    this.slots.forEach((slot, j) => {
      const index = first + j;
      const row = this.view[index];
      slot.el.hidden = !row || j >= count;
      if (slot.el.hidden || !row) {
        return;
      }
      this.paint(slot, row, index);
      const active = row.id === this.activeId;
      slot.el.classList.toggle('active', active);
      slot.el.setAttribute('aria-selected', String(active));
      if (active) {
        activeSlot = slot;
      }
    });
    if (activeSlot) {
      this.list.setAttribute('aria-activedescendant', (activeSlot as Slot).el.id);
    } else {
      this.list.removeAttribute('aria-activedescendant');
    }
  }

  private createSlot(): Slot {
    const el = document.createElement('div');
    el.className = 'sc-row';
    el.id = `sc-row-${this.slots.length}`;
    el.setAttribute('role', 'row');
    el.draggable = true;
    el.innerHTML =
      '<span class="sc-sym" role="gridcell"><span class="ticker"></span><span class="quote"></span></span>' +
      '<span class="sc-price" role="gridcell"></span><span class="sc-pct" role="gridcell"></span>' +
      '<span class="sc-vol" role="gridcell"></span><span class="sc-range" role="gridcell"></span><span class="sc-val" role="gridcell"></span>';
    this.spacer.appendChild(el);
    const q = <T extends HTMLElement>(s: string) => el.querySelector<T>(s)!;
    return {
      el,
      ticker: q('.ticker'),
      quote: q('.quote'),
      price: q('.sc-price'),
      pct: q('.sc-pct'),
      volume: q('.sc-vol'),
      range: q('.sc-range'),
      value: q('.sc-val'),
      shown: { id: '', price: '', pct: '', volume: '', range: NaN, value: '', index: -1 },
    };
  }

  private paint(slot: Slot, row: ScreenerRow, index: number) {
    const { shown } = slot;
    if (shown.index !== index) {
      slot.el.style.transform = `translateY(${index * ROW_H}px)`;
      slot.el.setAttribute('aria-rowindex', String(index + 1));
      shown.index = index;
    }
    if (shown.id !== row.id) {
      slot.el.dataset.symbol = row.id;
      slot.el.title = row.name ? `${row.name} · ${row.quote}` : '';
      slot.ticker.textContent = row.base;
      slot.quote.textContent = !row.quote ? '' : this.prefs.market === 'us' || this.prefs.market === 'list' ? row.quote : `/${row.quote}`;
      shown.id = row.id;
    }
    const price = formatPrice(row.price, pricePrecision(row.price));
    if (shown.price !== price) {
      slot.price.textContent = shown.price = price;
    }
    const pct = `${row.changePct >= 0 ? '+' : ''}${row.changePct.toFixed(2)}%`;
    if (shown.pct !== pct) {
      slot.pct.textContent = shown.pct = pct;
      slot.pct.className = `sc-pct ${row.changePct > 0 ? 'up' : row.changePct < 0 ? 'down' : ''}`;
    }
    const volume = formatUsd(row.volumeUsd);
    if (shown.volume !== volume) {
      slot.volume.textContent = shown.volume = volume;
    }
    const value = this.valueText(row);
    if (shown.value !== value) {
      slot.value.textContent = shown.value = value;
    }
    if (!Object.is(shown.range, row.range)) {
      shown.range = row.range;
      slot.range.style.setProperty('--pos', Number.isNaN(row.range) ? '0.5' : String(row.range));
      slot.range.classList.toggle('flat', Number.isNaN(row.range));
      slot.range.title = Number.isNaN(row.range) ? 'No range today' : `${Math.round(row.range * 100)}% of today’s range`;
    }
  }

  private setActive(id: string) {
    this.activeId = id;
    this.schedule();
  }

  private onKey(e: KeyboardEvent) {
    if (!this.view.length) {
      return;
    }
    const page = Math.max(1, Math.floor(this.list.clientHeight / ROW_H) - 1);
    const at = this.view.findIndex((r) => r.id === this.activeId);
    const moves: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: page, PageUp: -page };
    let next: number;
    if (e.key in moves) {
      next = at < 0 ? 0 : at + moves[e.key];
    } else if (e.key === 'Home') {
      next = 0;
    } else if (e.key === 'End') {
      next = this.view.length - 1;
    } else if (e.key === 'Enter' && at >= 0) {
      e.preventDefault();
      this.opts.onSelect(this.view[at].id);
      return;
    } else {
      return;
    }
    e.preventDefault();
    next = Math.max(0, Math.min(this.view.length - 1, next));
    this.setActive(this.view[next].id);
    const top = next * ROW_H;
    if (top < this.list.scrollTop) {
      this.list.scrollTop = top;
    } else if (top + ROW_H > this.list.scrollTop + this.list.clientHeight) {
      this.list.scrollTop = top + ROW_H - this.list.clientHeight;
    }
  }

  private onContextMenu(e: MouseEvent) {
    const id = (e.target as HTMLElement).closest<HTMLElement>('[data-symbol]')?.dataset.symbol;
    if (!id) {
      return;
    }
    e.preventDefault();
    this.setActive(id);
    showContextMenu(e.clientX, e.clientY, [
      { label: 'Open chart', action: () => this.opts.onSelect(id) },
      ...this.opts.watchlistMenu(id),
    ]);
  }
}
