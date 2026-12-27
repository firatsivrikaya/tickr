import { HORIZONS, type OptionChain, type OptionOutlook } from '../../shared/options';
import { daysTo, overlayOf } from '../chart/optionsLayer';
import { OPTIONS_NOTE, OptionsData } from '../data/options';
import { parseSymbol } from '../data/symbols';
import type { Pane } from '../pane';
import { escapeHtml } from './html';
import './options.css';
import { toast } from './notify';
import { OverlaySync } from './optionsOverlay';
import { StrategyBuilder } from './strategyBuilder';
import { chainTable, interestSummary, maxPain, moveTable, rowsNear, shortDay, strikesTable } from './optionsTables';

const REFRESH_MS = 60_000;

const TABS = [
  ['chain', 'Chain'],
  ['move', 'Expected move'],
  ['strikes', 'By strike'],
  ['strategy', 'Strategy'],
] as const;
type Tab = (typeof TABS)[number][0];

const HORIZON_NAMES = ['Nearest', '1 week', '2 weeks', '1 month', '2 months', '3 months', '6 months', '9 months', '1 year', 'All'];
const ODDS: Record<number, string> = { 1: '68%', 2: '95%', 3: '99.7%' };

export class Options {
  private readonly data = new OptionsData();
  private readonly overlays: OverlaySync;
  private readonly dialog = document.createElement('dialog');
  private readonly narrow = matchMedia('(max-width: 820px)');
  private pane: Pane | null = null;
  private tab: Tab = 'chain';
  private expiry: string | null = null;
  private side: 'call' | 'put' = 'call';
  private each = 20;
  private request = 0;
  private timer: ReturnType<typeof setInterval> | undefined;
  private centred = '';
  private readonly strategy: StrategyBuilder;

  constructor(
    grid: { readonly panes: readonly Pane[] },
    private readonly persist: () => void,
  ) {
    this.overlays = new OverlaySync(this.data, grid);
    const { dialog } = this;
    dialog.className = 'search is-dialog options-dialog';
    dialog.setAttribute('aria-labelledby', 'options-title');
    dialog.innerHTML =
      '<h3 class="is-title" id="options-title"></h3>' +
      `<div class="search-tabs" role="tablist">${TABS.map(([id, label]) => `<button role="tab" data-tab="${id}">${label}</button>`).join('')}</div>` +
      '<div class="op-controls"></div><div class="op-body" tabindex="0"></div>' +
      '<footer class="is-footer"><span class="op-note"></span><button class="btn" data-act="close">Close</button></footer>';
    this.strategy = new StrategyBuilder(this.data, {
      price: () => this.price,
      changed: () => this.countLegs(),
      failed: (message) => this.dialog.open && this.fail(message),
    });
    document.body.append(dialog);
    dialog.addEventListener('click', (e) => this.onClick(e));
    dialog.addEventListener('change', (e) => this.onChange(e.target as HTMLInputElement | HTMLSelectElement));
    dialog.addEventListener('close', () => clearInterval(this.timer));
    this.narrow.addEventListener('change', () => this.dialog.open && this.render());
  }

  sync(pane: Pane) {
    return this.overlays.sync(pane);
  }

  open(pane: Pane) {
    if (pane.symbol !== this.pane?.symbol) {
      this.expiry = null;
      this.centred = '';
    }
    this.pane = pane;
    this.el('h3').textContent = `${parseSymbol(pane.symbol).ticker} options`;
    this.strategy.open(pane.symbol);
    this.countLegs();
    this.dialog.showModal();
    this.show();
    this.timer = setInterval(() => !document.hidden && void this.load(true), REFRESH_MS);
  }

  private el<T extends HTMLElement = HTMLElement>(selector: string) {
    return this.dialog.querySelector<T>(selector)!;
  }

  private get overlay() {
    return overlayOf(this.pane?.settings.options);
  }

  private get price() {
    return this.pane?.chart.lastCandle()?.close;
  }

  private onClick(e: MouseEvent) {
    const target = e.target as HTMLElement;
    if (target === this.dialog || target.closest('[data-act=close]')) {
      this.dialog.close();
      return;
    }
    if (target.closest('.st-builder')) {
      return;
    }
    const { tab, expiry, side, pick } = target.closest<HTMLElement>('[data-tab], [data-expiry], [data-side], [data-pick]')?.dataset ?? {};
    if (pick) {
      this.pick(pick);
      return;
    }
    if (tab) {
      this.tab = tab as Tab;
    } else if (expiry) {
      this.expiry = expiry;
    } else if (side) {
      this.side = side as 'call' | 'put';
      this.render();
      return;
    } else {
      return;
    }
    this.show();
  }

  private countLegs() {
    const { length } = this.strategy.legs;
    this.el('[data-tab=strategy]').textContent = length ? `Strategy (${length})` : 'Strategy';
  }

  private pick(what: string) {
    const [kind, strike, way] = what.split('|') as ['call' | 'put', string, 'buy' | 'sell'];
    const expiry = this.heldChain?.expiry;
    if (!expiry) {
      return;
    }
    const added = this.strategy.add({ kind, qty: way === 'buy' ? 1 : -1, expiry, strike: Number(strike), price: null });
    toast(added ? `${way === 'buy' ? 'Buying' : 'Selling'} the ${strike} ${kind}` : 'The strategy is full', added ? 'It’s in the Strategy tab.' : 'Remove a leg first.');
  }

  private onChange(input: HTMLInputElement | HTMLSelectElement) {
    if (input.closest('.st-builder')) {
      return;
    }
    if (input.name === 'each') {
      this.each = Number(input.value);
      this.centred = '';
      this.render();
      return;
    }
    const value = input instanceof HTMLInputElement ? input.checked : input.name === 'metric' ? input.value : Number(input.value);
    const { pane } = this;
    if (!pane) {
      return;
    }
    pane.settings.options = { ...this.overlay, [input.name]: value };
    this.persist();
    void this.overlays.sync(pane);
    this.show();
  }

  private show() {
    for (const b of this.dialog.querySelectorAll<HTMLElement>('[data-tab]')) {
      const on = b.dataset.tab === this.tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    }
    this.render();
    void this.load();
  }

  private get heldChain() {
    return this.pane ? this.data.heldChain(this.pane.symbol, this.expiry) : undefined;
  }

  private get heldOutlook() {
    return this.pane ? this.data.heldOutlook(this.pane.symbol, this.overlay.horizon) : undefined;
  }

  private async load(background = false) {
    const id = ++this.request;
    const { symbol } = this.pane!;
    const { price } = this;
    try {
      if (this.tab === 'strategy') {
        await this.strategy.load(background);
      } else if (this.tab === 'chain') {
        const chain = await this.data.chain(symbol, this.expiry, background);
        if (id === this.request) {
          this.expiry = chain?.expiry ?? this.expiry;
        }
      } else if (price !== undefined) {
        await this.data.outlook(symbol, this.overlay.horizon, price, background);
      }
      if (id === this.request && this.dialog.open) {
        this.render();
      }
    } catch (e) {
      if (id === this.request && this.dialog.open) {
        this.fail(e instanceof Error ? e.message : 'Options couldn’t be loaded.');
      }
    }
  }

  private fail(message: string) {
    if (this.tab === 'strategy' || (this.tab === 'chain' ? this.heldChain : this.heldOutlook)) {
      this.el('.op-note').textContent = `Couldn’t refresh: ${message}`;
    } else {
      this.el('.op-body').innerHTML = `<p class="op-empty">${escapeHtml(message)}</p>`;
    }
  }

  private render() {
    if (this.tab === 'strategy') {
      this.renderStrategy();
    } else if (this.tab === 'chain') {
      this.renderChain(this.heldChain);
    } else {
      this.renderOutlook(this.heldOutlook);
    }
  }

  private note(session: string | null | undefined, interest: string | null | undefined, computed = false) {
    const dates = [session && `volume from ${shortDay(session)}`, interest && `open interest counted ${shortDay(interest)}`].filter(Boolean).join(', ');
    this.el('.op-note').textContent = `${OPTIONS_NOTE}${dates ? ` ${dates[0].toUpperCase()}${dates.slice(1)}.` : ''}${computed ? ' Volatility and greeks in italics are worked out by tickr (Black-Scholes, from the middle of the quote): Alpaca has none on the day options expire.' : ''}`;
  }

  private select(name: string, label: string, options: [value: string | number, text: string][], value: string | number) {
    const list = options.map(([v, text]) => `<option value="${v}"${v === value ? ' selected' : ''}>${text}</option>`).join('');
    return `<label>${label}<select name="${name}">${list}</select></label>`;
  }

  private setControls(html: string) {
    const controls = this.el('.op-controls');
    if (controls.dataset.html !== html) {
      controls.dataset.html = html;
      controls.innerHTML = html;
    }
  }

  private renderChain(chain: OptionChain | undefined) {
    const { price } = this;
    const body = this.el('.op-body');
    this.note(chain?.session, chain?.openInterestDay, chain?.rows.some((r) => r.call?.computed || r.put?.computed));
    if (!chain) {
      body.innerHTML = '<p class="op-empty">Loading the chain…</p>';
      return;
    }
    if (!chain.expiry) {
      this.setControls('');
      body.innerHTML = '<p class="op-empty">No options are listed on this stock.</p>';
      return;
    }
    const year = new Date().getUTCFullYear();
    const days = chain.expiries
      .map((d) => `<button data-expiry="${d}" class="${d === chain.expiry ? 'active' : ''}">${shortDay(d, !d.startsWith(String(year)))} <small>${daysTo(d, Date.now())}d</small></button>`)
      .join('');
    const sides = (['call', 'put'] as const)
      .map((s) => `<button data-side="${s}" class="${s === this.side ? 'active' : ''}">${s === 'call' ? 'Calls' : 'Puts'}</button>`)
      .join('');
    this.setControls(
      `<div class="search-tabs op-expiries">${days}</div>` +
        `<div class="op-row">${this.narrow.matches ? `<div class="search-tabs">${sides}</div>` : ''}${this.select('each', 'Strikes', [[10, '±10'], [20, '±20'], [0, 'All']], this.each)}</div>${interestSummary(chain.rows, price)}`,
    );
    body.innerHTML = chainTable(rowsNear(chain.rows, price, this.each), price, this.narrow.matches ? this.side : null, maxPain(chain.rows));
    if (this.centre(chain.expiry)) {
      this.dialog.querySelector('.op-expiries .active')?.scrollIntoView({ block: 'nearest', inline: 'center' });
    }
  }

  private renderStrategy() {
    const chain = this.data.heldChain(this.pane!.symbol, null);
    this.note(chain?.session, chain?.openInterestDay);
    this.setControls('');
    if (chain && !chain.expiry) {
      this.el('.op-body').innerHTML = '<p class="op-empty">No options are listed on this stock.</p>';
      return;
    }
    if (!this.strategy.el.isConnected) {
      this.el('.op-body').replaceChildren(this.strategy.el);
    }
    this.strategy.render();
  }

  private centre(what: string) {
    if (this.centred === what) {
      return false;
    }
    this.centred = what;
    const body = this.el('.op-body');
    const line = this.dialog.querySelector<HTMLElement>('.op-price');
    body.scrollTop = line ? line.offsetTop - body.clientHeight / 2 : 0;
    return true;
  }

  private renderOutlook(outlook: OptionOutlook | undefined) {
    const { overlay, price, tab } = this;
    const body = this.el('.op-body');
    this.note(outlook?.session, outlook?.openInterestDay, this.tab === 'move' && outlook?.points.some((p) => p.computed));
    const horizon = this.select('horizon', 'Expiring within', HORIZONS.map((h, i) => [h, HORIZON_NAMES[i]]), overlay.horizon);
    const check = (name: 'move' | 'profile') =>
      `<label class="op-check"><input type="checkbox" name="${name}"${overlay[name] ? ' checked' : ''} />Draw on the chart</label>`;
    this.setControls(
      tab === 'move'
        ? `<div class="op-row">${horizon}${this.select('deviations', 'Standard deviations', [[1, '1'], [2, '2'], [3, '3']], overlay.deviations)}${check('move')}</div>` +
            `<p class="op-about">Where options price ${escapeHtml(parseSymbol(this.pane!.symbol).ticker)} to be by each expiration, about ${ODDS[overlay.deviations]} of the time: price × implied volatility × √(days ÷ 365)${overlay.deviations > 1 ? ` × ${overlay.deviations}` : ''}.</p>`
        : `<div class="op-row">${horizon}${this.select('metric', 'Show', [['volume', 'Volume'], ['interest', 'Open interest']], overlay.metric)}${check('profile')}</div>`,
    );
    if (!outlook || price === undefined) {
      body.innerHTML = '<p class="op-empty">Loading…</p>';
    } else if (!outlook.points.length && !outlook.strikes.length) {
      body.innerHTML = '<p class="op-empty">No options expire in that time.</p>';
    } else {
      body.innerHTML = tab === 'move' ? moveTable(outlook, price, overlay.deviations) : strikesTable(outlook, price, overlay.metric);
      this.centre(`${tab}|${overlay.horizon}`);
    }
  }
}
