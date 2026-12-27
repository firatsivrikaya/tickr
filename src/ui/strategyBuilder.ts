import type { OptionChain, OptionRow } from '../../shared/options';
import {
  curve,
  firstEnd,
  legVolatility,
  MAX_LEGS,
  MAX_QTY,
  middle,
  parseLegs,
  presetLegs,
  PRESETS,
  profitAt,
  summarize,
  type Leg,
  type LegKind,
  type PricedLeg,
} from '../../shared/strategy';
import { daysTo, expiryTime, moveShare, timeLeft } from '../chart/optionsLayer';
import type { OptionsData } from '../data/options';
import { KEYS } from '../keys';
import { read, write } from '../storage';
import { setHtml, setText } from './dom';
import { money, parseDecimal, signedMoney, tone } from './money';
import { shortDay } from './optionsTables';
import { StrategyChart } from './strategyChart';
import { dateText } from '../../shared/localeText';

export interface StrategyHost {
  price(): number | undefined;
  changed(): void;
  failed(message: string): void;
}

const DAY = 86_400_000;
const USUAL_DAYS = 30;
const USUAL_VOLATILITY = 0.3;
const KINDS: [LegKind, string][] = [
  ['call', 'Call'],
  ['put', 'Put'],
  ['stock', 'Shares'],
];

const option = (value: string | number, text: string, on: boolean) => `<option value="${value}"${on ? ' selected' : ''}>${text}</option>`;
const left = (leg: PricedLeg, at: number) => (leg.kind === 'stock' ? 0 : timeLeft(leg.expiry, at));
const dayText = (t: number) => dateText(t, 'en-US', { month: 'short', day: 'numeric' });

export class StrategyBuilder {
  readonly el = document.createElement('div');
  legs: Leg[] = [];
  private symbol = '';
  private expiry: string | null = null;
  // How many days from today the second line shows.
  private ahead = 0;
  private readonly chart: StrategyChart;

  constructor(
    private readonly data: OptionsData,
    private readonly host: StrategyHost,
  ) {
    this.el.className = 'st-builder';
    this.el.innerHTML =
      '<div class="op-row st-start"><label>Start from<select name="preset"></select></label><label>Expiring<select name="expiry"></select></label>' +
      '<button class="btn" type="button" data-st="add">Add a leg</button><button class="btn" type="button" data-st="clear">Clear</button></div>' +
      '<div class="st-legs"></div><p class="op-about st-hint"></p>' +
      '<div class="st-result"><div class="st-figures"></div>' +
      '<p class="st-readout"></p><canvas class="st-canvas" role="img" aria-label="Profit and loss by the stock’s price"></canvas>' +
      '<label class="st-day"><span></span><input type="range" name="ahead" min="0" step="1" /></label></div>';
    this.chart = new StrategyChart(this.query('.st-canvas') as HTMLCanvasElement, (price) => this.renderReadout(price));
    setHtml(
      this.query('[name=preset]'),
      option('', 'Pick a strategy', true) + PRESETS.map((p) => option(p.id, `${p.name} (${p.view.toLowerCase()})`, false)).join(''),
    );
    this.el.addEventListener('change', (e) => this.onChange(e.target as HTMLInputElement));
    this.el.addEventListener('input', (e) => this.onInput(e.target as HTMLInputElement));
    this.el.addEventListener('click', (e) => this.onClick(e.target as HTMLElement));
  }

  open(symbol: string) {
    if (symbol === this.symbol) {
      return;
    }
    this.symbol = symbol;
    this.expiry = null;
    this.ahead = 0;
    const today = Date.now();
    const saved = read<Record<string, unknown>>(KEYS.strategies);
    this.legs = parseLegs(saved?.[symbol]).filter((l) => l.kind === 'stock' || expiryTime(l.expiry) > today);
  }

  add(leg: Leg) {
    const same = this.legs.findIndex((l) => l.kind === leg.kind && l.strike === leg.strike && l.expiry === leg.expiry);
    if (same >= 0) {
      const qty = this.legs[same].qty + leg.qty;
      this.legs = qty ? this.legs.map((l, i) => (i === same ? { ...l, qty } : l)) : this.legs.filter((_, i) => i !== same);
    } else if (this.legs.length < MAX_LEGS) {
      this.legs = [...this.legs, leg];
    } else {
      return false;
    }
    this.save();
    return true;
  }

  async load(background = false) {
    const nearest = await this.data.chain(this.symbol, this.expiry, background);
    if (!this.expiry && nearest) {
      this.expiry = nearest.expiries.reduce((best, d) => {
        const off = (day: string) => Math.abs(daysTo(day, Date.now()) - USUAL_DAYS);
        return off(d) < off(best) ? d : best;
      }, nearest.expiry!);
    }
    const wanted = new Set([this.expiry, ...this.legs.map((l) => l.expiry)].filter((d): d is string => !!d));
    await Promise.all([...wanted].map((d) => this.data.chain(this.symbol, d, background)));
  }

  render() {
    const chain = this.chain(this.expiry);
    const expiries = this.data.heldChain(this.symbol, null)?.expiries ?? chain?.expiries ?? [];
    const days = (chosen: string | null) => expiries.map((d) => option(d, `${shortDay(d, true)} (${daysTo(d, Date.now())}d)`, d === chosen)).join('');
    setHtml(this.query('[name=expiry]'), days(this.expiry));
    (this.query('[data-st=clear]') as HTMLButtonElement).hidden = this.legs.length === 0;
    (this.query('[data-st=add]') as HTMLButtonElement).disabled = !chain || this.legs.length >= MAX_LEGS;
    (this.query('[name=preset]') as HTMLSelectElement).disabled = !chain;
    const typing = this.query('.st-legs').contains(document.activeElement) && document.activeElement instanceof HTMLInputElement;
    if (!typing) {
      setHtml(this.query('.st-legs'), this.legs.map((l, i) => this.legRow(l, i, days(l.expiry))).join(''));
    }
    this.renderResult();
  }

  private query(selector: string) {
    return this.el.querySelector<HTMLElement>(selector)!;
  }

  private chain(expiry: string | null): OptionChain | undefined {
    return expiry ? this.data.heldChain(this.symbol, expiry) : undefined;
  }

  private rowOf(leg: Leg): OptionRow | undefined {
    return this.chain(leg.expiry)?.rows.find((r) => r.strike === leg.strike);
  }

  private quote(leg: Leg): number | null {
    return leg.kind === 'stock' ? (this.host.price() ?? null) : middle(this.rowOf(leg)?.[leg.kind]);
  }

  private save() {
    const all = { ...read<Record<string, Leg[]>>(KEYS.strategies) };
    if (this.legs.length) {
      all[this.symbol] = this.legs;
    } else {
      delete all[this.symbol];
    }
    write(KEYS.strategies, all);
    this.host.changed();
  }

  private legRow(leg: Leg, i: number, days: string) {
    const stock = leg.kind === 'stock';
    const strikes = this.chain(leg.expiry)?.rows.map((r) => r.strike) ?? [leg.strike];
    const quote = this.quote(leg);
    const sold = leg.qty < 0;
    return (
      `<div class="st-leg" data-leg="${i}">` +
      `<button class="btn st-side ${sold ? 'sell' : 'buy'}" type="button" data-st="side" title="Switch between buying and selling">${sold ? 'Sell' : 'Buy'}</button>` +
      `<input name="qty" type="number" min="1" max="${MAX_QTY}" step="1" value="${Math.abs(leg.qty)}" aria-label="${stock ? 'Shares' : 'Contracts'}" />` +
      `<select name="kind" aria-label="Kind">${KINDS.map(([k, name]) => option(k, name, k === leg.kind)).join('')}</select>` +
      (stock
        ? ''
        : `<select name="strike" aria-label="Strike">${strikes.map((k) => option(k, String(k), k === leg.strike)).join('')}</select>` +
          `<select name="end" aria-label="Expiration">${days}</select>`) +
      `<label class="st-price">at<input name="price" type="text" inputmode="decimal" autocomplete="off" value="${leg.price ?? ''}" placeholder="${quote === null ? 'Price' : quote.toFixed(2)}" title="What you paid. Empty follows the middle of the quote." /></label>` +
      '<button class="btn st-remove" type="button" data-st="remove" aria-label="Remove this leg" title="Remove">✕</button></div>'
    );
  }

  // Every leg with what values it, or what is missing to do so.
  private priced(): PricedLeg[] | string {
    const spot = this.host.price();
    if (spot === undefined) {
      return 'Waiting for the stock’s price.';
    }
    const out: PricedLeg[] = [];
    for (const leg of this.legs) {
      const price = leg.price ?? this.quote(leg);
      if (leg.kind === 'stock') {
        out.push({ ...leg, price: price!, iv: 0, ends: Infinity });
        continue;
      }
      const chain = this.chain(leg.expiry);
      if (!chain) {
        return 'Loading quotes…';
      }
      if (price === null) {
        return `The ${leg.strike} ${leg.kind} has no quote. Type what you paid for it.`;
      }
      const ms = timeLeft(leg.expiry, Date.now());
      const kind = leg.kind;
      const near = [...chain.rows].sort((a, b) => Math.abs(a.strike - leg.strike) - Math.abs(b.strike - leg.strike)).find((r) => r[kind]?.iv);
      const iv = legVolatility(kind, this.rowOf(leg)?.[kind], spot, leg.strike, ms) ?? near?.[kind]?.iv ?? USUAL_VOLATILITY;
      out.push({ ...leg, price, iv, ends: expiryTime(leg.expiry) });
    }
    return out;
  }

  private renderResult() {
    const spot = this.host.price();
    const legs = this.priced();
    const hint = this.query('.st-hint');
    const result = this.query('.st-result');
    const problem = !this.legs.length
      ? 'Pick a strategy above, or click a price in the Chain tab: the ask buys, the bid sells.'
      : typeof legs === 'string'
        ? legs
        : legs.every((l) => l.kind === 'stock')
          ? 'Add a call or a put.'
          : '';
    setText(hint, problem);
    hint.hidden = !problem;
    result.hidden = !!problem;
    if (problem || typeof legs === 'string' || spot === undefined) {
      return;
    }
    const now = Date.now();
    const s = summarize(legs, spot, now, left);
    const figure = (label: string, value: string, title: string, cls = '') => `<div title="${title}"><small>${label}</small><strong class="${cls}">${value}</strong></div>`;
    const many = (v: number, digits: number) => (Math.abs(v) < 10 ** -digits / 2 ? '0' : v.toFixed(digits)).replace('-', '−');
    setHtml(
      this.query('.st-figures'),
      figure(s.cost >= 0 ? 'You pay' : 'You get', money(Math.abs(s.cost)), 'What opening it costs or pays, before fees') +
        figure('Most you can win', s.most === null ? 'No limit' : money(Math.max(0, s.most)), 'When its first option expires', 'up') +
        figure('Most you can lose', s.least === null ? 'No limit' : money(Math.max(0, -s.least)), 'When its first option expires', 'down') +
        figure(s.breakevens.length > 1 ? 'Breakevens' : 'Breakeven', s.breakevens.map((b) => b.toFixed(2)).join(' and ') || 'None', 'Where you neither win nor lose at expiration') +
        figure('Chance of profit', `${Math.round(s.chance * 100)}%`, 'How often it ends in profit if the stock moves as much as its options expect, and drifts nowhere. A guess, not a promise.') +
        figure('Delta', many(s.delta, 1), 'What you gain when the stock rises by $1') +
        figure('Gamma', many(s.gamma, 2), 'How much delta changes when the stock rises by $1') +
        figure('Theta', signedMoney(s.theta), 'What a day passing does', tone(s.theta)) +
        figure('Vega', signedMoney(s.vega), 'What one more point of volatility does', tone(s.vega)),
    );
    const end = firstEnd(legs);
    const lasts = Math.max(0, Math.round(timeLeft(legs.find((l) => l.ends === end)!.expiry, now) / DAY));
    this.ahead = Math.min(this.ahead, lasts);
    const slider = this.query('[name=ahead]') as HTMLInputElement;
    slider.max = String(lasts);
    slider.value = String(this.ahead);
    slider.disabled = lasts === 0;
    const at = this.ahead === lasts ? end : now + this.ahead * DAY;
    setText(this.query('.st-day span'), this.ahead === 0 ? 'Today' : this.ahead === lasts ? 'At expiration' : dayText(at));
    const move = spot * moveShare(Math.max(...legs.map((l) => l.iv)), timeLeft(legs.find((l) => l.ends === end)!.expiry, now), 1);
    const reach = Math.max(move * 2.2, spot * 0.04, ...legs.filter((l) => l.kind !== 'stock').map((l) => Math.abs(l.strike - spot) * 1.3));
    const [low, high] = [Math.max(0, spot - reach), spot + reach];
    this.chart.set({ ends: curve(legs, low, high, end, left), then: curve(legs, low, high, at, left), spot, breakevens: s.breakevens, profit: (p) => [profitAt(legs, p, end, left), profitAt(legs, p, at, left)] });
    this.renderReadout(null);
  }

  private renderReadout(price: number | null) {
    const shown = this.chart.shown;
    if (!shown) {
      return;
    }
    const p = price ?? shown.spot;
    const [end, then] = shown.profit(p);
    const day = this.query('.st-day span').textContent!;
    const part = (label: string, v: number) => `${label} <b class="${tone(v)}">${signedMoney(v)}</b>`;
    const away = (p / shown.spot - 1) * 100;
    setHtml(
      this.query('.st-readout'),
      `Stock at <b>${p.toFixed(2)}</b> (${away < 0 ? '−' : '+'}${Math.abs(away).toFixed(1)}%) · ${part('At expiration', end)}` + (day === 'At expiration' ? '' : ` · ${part(day, then)}`),
    );
  }

  private change(i: number, change: Partial<Leg>) {
    this.legs = this.legs.map((l, k) => (k === i ? { ...l, ...change } : l));
    this.save();
  }

  private refresh() {
    this.render();
    void this.load().then(
      () => this.render(),
      (e: unknown) => this.host.failed(e instanceof Error ? e.message : 'Options couldn’t be loaded.'),
    );
  }

  private onInput(field: HTMLInputElement) {
    if (field.name === 'ahead') {
      this.ahead = Number(field.value);
      this.renderResult();
      return;
    }
    const i = Number(field.closest<HTMLElement>('[data-leg]')?.dataset.leg);
    if (field.name === 'qty') {
      const qty = Number(field.value);
      if (Number.isInteger(qty) && qty > 0 && qty <= MAX_QTY) {
        this.change(i, { qty: this.legs[i].qty < 0 ? -qty : qty });
        this.renderResult();
      }
    } else if (field.name === 'price') {
      const price = field.value.trim() === '' ? null : parseDecimal(field.value);
      if (price === null || price >= 0) {
        this.change(i, { price });
        this.renderResult();
      }
    }
  }

  private onChange(field: HTMLInputElement | HTMLSelectElement) {
    const row = field.closest<HTMLElement>('[data-leg]');
    if (field.name === 'preset') {
      const [rows, spot] = [this.chain(this.expiry)?.rows ?? [], this.host.price()];
      const at = rows.length && spot !== undefined ? rows.reduce((a, b) => (Math.abs(b.strike - spot) < Math.abs(a.strike - spot) ? b : a)) : null;
      if (at && spot !== undefined && field.value) {
        const iv = at.call?.iv ?? at.put?.iv ?? USUAL_VOLATILITY;
        this.legs = presetLegs(field.value, rows, this.expiry!, spot, spot * moveShare(iv, timeLeft(this.expiry!, Date.now()), 1));
        this.save();
      }
      field.value = '';
      this.render();
    } else if (field.name === 'expiry') {
      this.expiry = field.value;
      this.refresh();
    } else if (row) {
      const i = Number(row.dataset.leg);
      const leg = this.legs[i];
      if (field.name === 'kind') {
        const kind = field.value as LegKind;
        const way = Math.sign(leg.qty);
        const spot = this.host.price() ?? 0;
        const rows = this.chain(this.expiry)?.rows ?? [];
        const near = rows.reduce((best, r) => (Math.abs(r.strike - spot) < Math.abs(best - spot) ? r.strike : best), rows[0]?.strike ?? 0);
        const from = leg.kind === 'stock' ? { qty: way, expiry: this.expiry!, strike: near } : {};
        this.change(i, kind === 'stock' ? { kind, qty: way * 100, expiry: '', strike: 0, price: null } : { kind, ...from, price: null });
      } else if (field.name === 'strike') {
        this.change(i, { strike: Number(field.value), price: null });
      } else if (field.name === 'end') {
        this.change(i, { expiry: field.value, price: null });
      }
      this.refresh();
    }
  }

  private onClick(target: HTMLElement) {
    const act = target.closest<HTMLElement>('[data-st]')?.dataset.st;
    const i = Number(target.closest<HTMLElement>('[data-leg]')?.dataset.leg);
    if (act === 'side') {
      this.change(i, { qty: -this.legs[i].qty });
    } else if (act === 'remove') {
      this.legs = this.legs.filter((_, k) => k !== i);
      this.save();
    } else if (act === 'clear') {
      this.legs = [];
      this.save();
    } else if (act === 'add') {
      const spot = this.host.price() ?? 0;
      const [leg] = presetLegs('long-call', this.chain(this.expiry)?.rows ?? [], this.expiry!, spot, 0);
      if (leg) {
        this.legs = [...this.legs, leg];
        this.save();
      }
    } else {
      return;
    }
    this.render();
  }
}
