import { buyingPower, equity, exitsOf, openProfit, type Exits, type OrderInput, type OrderType, type PaperAccount, type Side } from '../../shared/paper';
import { formatPrice, pricePrecision } from '../chart/format';
import { tickerOf } from '../data/symbols';
import type { Ticker } from '../data/types';
import type { PaperClient } from '../paperClient';
import { escapeHtml } from './html';
import { money, qtyText, signedMoney, tone } from './money';
import { showContextMenu } from './contextMenu';
import { promptDialog, promptFields } from './prompt';
import { formatUsd } from './screenerQuery';
import { dateText } from '../../shared/localeText';

export interface PaperPanelOptions {
  client: PaperClient;
  symbol(): string;
  chartPrice(): number | undefined;
  watch(symbols: string[], onTick: (t: Ticker) => void): () => void;
  onSelect(symbol: string): void;
  dialog: HTMLDialogElement;
}

const price = (v: number) => formatPrice(v, pricePrecision(v));
const time = (t: number) => dateText(t, undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const SHARES = [0.1, 0.25, 0.5, 1];

export class PaperPanel {
  private readonly root: HTMLElement;
  private readonly opts: PaperPanelOptions;
  private side: Side = 'buy';
  private readonly prices = new Map<string, number>();
  private unwatch = () => {};
  private watchKey = '';
  private frame = 0;
  private busy = false;

  constructor(root: HTMLElement, opts: PaperPanelOptions) {
    this.root = root;
    this.opts = opts;
    root.innerHTML = `
      <div class="pt-account"></div>
      <form class="pt-ticket" novalidate>
        <div class="pt-head"><strong class="pt-symbol"></strong><span class="pt-last"></span></div>
        <div class="pt-sides" role="radiogroup" aria-label="Side">
          <button type="button" data-side="buy" role="radio">Buy</button>
          <button type="button" data-side="sell" role="radio">Sell</button>
        </div>
        <div class="pt-fields">
          <label>Type<select name="type"><option value="market">Market</option><option value="limit">Limit</option><option value="stop">Stop</option><option value="trailing">Trailing stop</option></select></label>
          <label>Quantity<input name="qty" type="number" min="0" step="any" inputmode="decimal" autocomplete="off" /></label>
          <label class="pt-price" hidden>Price<input name="price" type="number" min="0" step="any" inputmode="decimal" autocomplete="off" /></label>
          <label class="pt-trail" hidden>Trail by<input name="trail" type="number" min="0" step="any" inputmode="decimal" autocomplete="off" /></label>
          <label>Take profit<input name="tp" type="number" min="0" step="any" inputmode="decimal" placeholder="Optional" autocomplete="off" /></label>
          <label>Stop loss<input name="sl" type="number" min="0" step="any" inputmode="decimal" placeholder="Optional" autocomplete="off" /></label>
        </div>
        <div class="pt-shares">${SHARES.map((s) => `<button type="button" data-share="${s}">${s * 100}%</button>`).join('')}</div>
        <p class="pt-cost"></p>
        <p class="pt-error" role="alert" hidden></p>
        <button class="btn primary pt-submit" type="submit"></button>
      </form>
      <section><h4>Positions <span class="pt-count" data-count="positions"></span></h4><ul class="pt-list" data-list="positions"></ul></section>
      <section><h4>Orders <span class="pt-count" data-count="orders"></span></h4><ul class="pt-list" data-list="orders"></ul></section>
      <section><h4>History</h4><ul class="pt-list" data-list="fills"></ul></section>
      <p class="pt-offline" hidden>Paper trading needs the tickr server, which isn’t reachable.</p>`;
    const form = this.form;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.submit();
    });
    form.addEventListener('input', () => this.renderTicket());
    this.field('type').addEventListener('change', () => {
      const last = this.priceOf(this.opts.symbol());
      const type = this.field('type').value;
      if ((type === 'limit' || type === 'stop') && this.field('price').value === '' && last !== undefined) {
        this.field('price').value = String(last);
      }
      if (type === 'trailing' && this.field('trail').value === '' && last !== undefined) {
        this.field('trail').value = String(Number((last * 0.01).toFixed(pricePrecision(last))));
      }
      this.renderTicket();
    });
    root.addEventListener('click', (e) => void this.onClick(e));
  }

  private get form() {
    return this.root.querySelector<HTMLFormElement>('.pt-ticket')!;
  }

  private field(name: string) {
    return this.form.querySelector<HTMLInputElement & HTMLSelectElement>(`[name=${name}]`)!;
  }

  private priceOf(symbol: string) {
    return this.prices.get(symbol) ?? (symbol === this.opts.symbol() ? this.opts.chartPrice() : undefined);
  }

  update() {
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  private render() {
    const account = this.opts.client.account;
    this.root.querySelector<HTMLElement>('.pt-offline')!.hidden = !!account;
    for (const el of this.root.querySelectorAll<HTMLElement>('.pt-account, .pt-ticket, section')) {
      el.hidden = !account;
    }
    if (!account) {
      return;
    }
    this.watchPrices(account);
    this.renderAccount(account);
    this.renderTicket();
    this.renderLists(account);
  }

  private watchPrices(account: PaperAccount) {
    const symbols = [...new Set([this.opts.symbol(), ...account.positions.map((p) => p.symbol)])].sort();
    const key = symbols.join(',');
    if (key === this.watchKey) {
      return;
    }
    this.watchKey = key;
    this.unwatch();
    this.unwatch = this.opts.watch(symbols, (t) => {
      this.prices.set(t.symbol, t.price);
      this.update();
    });
  }

  private renderAccount(a: PaperAccount) {
    const prices = (s: string) => this.priceOf(s);
    const total = equity(a, prices);
    const pl = total - a.initialCash;
    this.root.querySelector('.pt-account')!.innerHTML =
      `<div><small>Equity</small><strong>${money(total)}</strong></div>` +
      `<div><small>P/L</small><strong class="${tone(pl)}">${signedMoney(pl)}</strong><small class="${tone(pl)}">${(
        (pl / a.initialCash) *
        100
      ).toFixed(2)}%</small></div>` +
      `<div><small>Cash</small><strong>${money(a.cash)}</strong></div>` +
      '<button type="button" class="btn" data-act="reset" title="Start over with fresh cash">Reset…</button>';
  }

  private ticketOrder(): OrderInput | null {
    const type = this.field('type').value as OrderType;
    const num = (name: string) => (this.field(name).value === '' ? undefined : Number(this.field(name).value));
    const qty = num('qty');
    if (!qty) {
      return null;
    }
    return {
      symbol: this.opts.symbol(),
      side: this.side,
      type,
      qty,
      ...(type === 'limit' || type === 'stop' ? { price: num('price') } : {}),
      ...(type === 'trailing' ? { trail: num('trail') } : {}),
      ...(num('tp') !== undefined ? { takeProfit: num('tp') } : {}),
      ...(num('sl') !== undefined ? { stopLoss: num('sl') } : {}),
    };
  }

  private renderTicket() {
    const account = this.opts.client.account;
    if (!account) {
      return;
    }
    const symbol = this.opts.symbol();
    const last = this.priceOf(symbol);
    const type = this.field('type').value as OrderType;
    this.root.querySelector('.pt-symbol')!.textContent = tickerOf(symbol);
    this.root.querySelector('.pt-last')!.textContent = last === undefined ? '' : price(last);
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-side]')) {
      const on = b.dataset.side === this.side;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    }
    this.root.querySelector<HTMLElement>('.pt-price')!.hidden = type !== 'limit' && type !== 'stop';
    this.root.querySelector<HTMLElement>('.pt-trail')!.hidden = type !== 'trailing';
    const order = this.ticketOrder();
    const at = type === 'market' || type === 'trailing' ? last : order?.price;
    const power = buyingPower(account, (s) => this.priceOf(s));
    const cost = order && at ? order.qty * at : NaN;
    this.root.querySelector('.pt-cost')!.textContent = `${Number.isFinite(cost) ? `≈ ${formatUsd(cost)} · ` : ''}Buying power ${formatUsd(power)}`;
    const submit = this.root.querySelector<HTMLButtonElement>('.pt-submit')!;
    submit.textContent = `${this.side === 'buy' ? 'Buy' : 'Sell'} ${order ? qtyText(order.qty) : ''} ${tickerOf(symbol)}`.replace(/\s+/g, ' ');
    submit.classList.toggle('buy', this.side === 'buy');
    submit.classList.toggle('sell', this.side === 'sell');
    submit.disabled = this.busy || !order;
  }

  private renderLists(a: PaperAccount) {
    const list = (name: string) => this.root.querySelector<HTMLUListElement>(`[data-list=${name}]`)!;
    const count = (name: string, n: number) => (this.root.querySelector(`[data-count=${name}]`)!.textContent = n ? String(n) : '');
    count('positions', a.positions.length);
    count('orders', a.orders.length);
    list('positions').innerHTML = a.positions
      .map((p) => {
        const last = this.priceOf(p.symbol);
        const pl = last === undefined ? NaN : openProfit(p, last);
        return (
          `<li data-symbol="${escapeHtml(p.symbol)}"><span class="pt-main"><strong>${escapeHtml(tickerOf(p.symbol))}</strong>` +
          `<small class="${p.qty > 0 ? 'up' : 'down'}">${p.qty > 0 ? 'Long' : 'Short'} ${qtyText(p.qty)} @ ${price(p.avgPrice)}</small></span>` +
          `<span class="pt-pl ${tone(pl)}">${signedMoney(pl)}</span>` +
          `<button type="button" class="btn" data-close="${escapeHtml(p.symbol)}">Close</button>` +
          `<button type="button" class="btn" data-manage="${escapeHtml(p.symbol)}" aria-haspopup="menu" aria-label="More for ${escapeHtml(tickerOf(p.symbol))}" title="Close part, reverse, take profit and stop loss">⋯</button></li>`
        );
      })
      .join('');
    list('orders').innerHTML = a.orders
      .map((o) => {
        const kind = o.reduceOnly
          ? o.type === 'limit'
            ? 'Take profit'
            : o.type === 'stop'
              ? 'Stop loss'
              : o.type === 'trailing'
                ? 'Trailing stop'
                : 'Close'
          : `${o.side === 'buy' ? 'Buy' : 'Sell'} ${o.type === 'trailing' ? 'trailing stop' : o.type}`;
        const trail = o.trail !== undefined ? ` · trails ${price(o.trail)}` : '';
        return (
          `<li data-symbol="${escapeHtml(o.symbol)}"><span class="pt-main"><strong>${escapeHtml(tickerOf(o.symbol))}</strong>` +
          `<small class="${(o.reduceOnly ? o.type === 'limit' : o.side === 'buy') ? 'up' : 'down'}">${kind} ${qtyText(o.qty)}${o.price !== undefined ? ` @ ${price(o.price)}` : ''}${trail}</small></span>` +
          `<button type="button" class="btn" data-cancel="${escapeHtml(o.id)}">Cancel</button></li>`
        );
      })
      .join('');
    list('fills').innerHTML = a.fills
      .slice(0, 50)
      .map(
        (f) =>
          `<li data-symbol="${escapeHtml(f.symbol)}"><span class="pt-main"><strong>${escapeHtml(tickerOf(f.symbol))}</strong>` +
          `<small>${f.side === 'buy' ? 'Bought' : 'Sold'} ${qtyText(f.qty)} @ ${price(f.price)} · ${time(f.time)}</small></span>` +
          (f.realized ? `<span class="pt-pl ${tone(f.realized)}">${signedMoney(f.realized)}</span>` : '') +
          '</li>',
      )
      .join('');
    for (const name of ['positions', 'orders', 'fills']) {
      list(name).classList.toggle('empty', list(name).childElementCount === 0);
    }
  }

  private error(message: string | null) {
    const el = this.root.querySelector<HTMLElement>('.pt-error')!;
    el.hidden = !message;
    el.textContent = message ?? '';
  }

  private async run(action: () => Promise<unknown>) {
    this.error(null);
    try {
      await action();
      return true;
    } catch (e) {
      this.error(e instanceof Error ? e.message : String(e));
      return false;
    }
  }

  private async submit() {
    const order = this.ticketOrder();
    if (!order || this.busy) {
      return;
    }
    this.busy = true;
    this.renderTicket();
    const ok = await this.run(() => this.opts.client.place(order, this.priceOf(order.symbol)));
    this.busy = false;
    if (ok) {
      for (const name of ['tp', 'sl']) {
        this.field(name).value = '';
      }
    }
    this.renderTicket();
  }

  private async onClick(e: Event) {
    const target = e.target as HTMLElement;
    const side = target.closest<HTMLElement>('[data-side]')?.dataset.side as Side | undefined;
    if (side) {
      this.side = side;
      return this.renderTicket();
    }
    const share = target.closest<HTMLElement>('[data-share]')?.dataset.share;
    const account = this.opts.client.account;
    if (share && account) {
      const type = this.field('type').value;
      const at = type === 'market' || type === 'trailing' ? this.priceOf(this.opts.symbol()) : Number(this.field('price').value);
      if (!at) {
        return;
      }
      const qty = (buyingPower(account, (s) => this.priceOf(s)) * Number(share)) / at;
      this.field('qty').value = String(Number(qty.toPrecision(qty >= 1 ? 6 : 4)));
      return this.renderTicket();
    }
    const close = target.closest<HTMLElement>('[data-close]')?.dataset.close;
    if (close) {
      return this.manage('close', close);
    }
    const more = target.closest<HTMLElement>('[data-manage]');
    if (more) {
      return this.openMenu(more.dataset.manage!, more.getBoundingClientRect());
    }
    const cancel = target.closest<HTMLElement>('[data-cancel]')?.dataset.cancel;
    if (cancel) {
      return void this.run(() => this.opts.client.cancel(cancel));
    }
    if (target.closest('[data-act=reset]')) {
      return void this.reset();
    }
    const row = target.closest<HTMLElement>('li[data-symbol]');
    if (row?.dataset.symbol) {
      this.opts.onSelect(row.dataset.symbol);
    }
  }

  private manage(what: 'close' | 'reverse' | 'exits', symbol: string, more: { part?: number } & Exits = {}) {
    void this.run(() => this.opts.client.manage(what, { symbol, quote: this.priceOf(symbol), ...more }));
  }

  private openMenu(symbol: string, at: DOMRect) {
    showContextMenu(at.left, at.bottom + 4, [
      {
        caption: 'Close',
        choices: [25, 50, 75].map((part) => ({ value: String(part), label: `${part}%` })),
        closes: true,
        pick: (part) => this.manage('close', symbol, { part: Number(part) / 100 }),
      },
      { label: 'Reverse', action: () => this.manage('reverse', symbol) },
      'separator',
      { label: 'Take profit and stop loss…', action: () => void this.askExits(symbol) },
    ]);
  }

  private async askExits(symbol: string) {
    const account = this.opts.client.account;
    if (!account) {
      return;
    }
    const { takeProfit, stopLoss } = exitsOf(account, symbol);
    const field = (label: string, value: number | undefined) => ({ label, value: String(value ?? ''), inputMode: 'decimal' as const });
    const title = `Close all ${tickerOf(symbol)} at`;
    const answer = await promptFields(this.opts.dialog, title, [field('Take profit', takeProfit), field('Stop loss', stopLoss)]);
    if (answer) {
      const [tp, sl] = answer.map((text) => (text ? Number(text.replace(/[$,\s]/g, '')) || 0 : undefined));
      this.manage('exits', symbol, { takeProfit: tp, stopLoss: sl });
    }
  }

  private async reset() {
    const account = this.opts.client.account;
    const answer = await promptDialog(this.opts.dialog, 'Start over with this much cash', String(account?.initialCash ?? 100000), 'Start over');
    if (answer === null) {
      return;
    }
    const cash = Number(answer.replace(/[$,\s]/g, ''));
    await this.run(() => this.opts.client.reset(cash));
  }

  draft(side: Side, type: 'limit' | 'stop', at: number) {
    this.side = side;
    this.field('type').value = type;
    this.field('price').value = String(at);
    this.update();
    this.field('qty').focus();
  }

  symbolChanged() {
    this.field('price').value = '';
    this.field('trail').value = '';
    this.field('qty').value = '';
    this.update();
  }
}
