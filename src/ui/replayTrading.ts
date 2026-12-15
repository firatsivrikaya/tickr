import {
  PaperError,
  closeOrderFor,
  equity,
  modifyOrder,
  newAccount,
  onPrice,
  openProfit,
  placeOrder,
  positionOf,
  validateOrder,
  type OrderInput,
  type PaperAccount,
  type PaperFill,
  type Side,
} from '../../shared/paper';
import type { Chart, TradeLine } from '../chart/Chart';
import { formatPrice, pricePrecision } from '../chart/format';
import type { Candle } from '../data/types';
import { barPath } from '../indicators/barPath';
import { escapeHtml } from './html';
import { cents, parseDecimal, qtyText, tone } from './money';

const SYMBOL = 'REPLAY:X';
const price = (v: number) => formatPrice(v, pricePrecision(v));
const amount = (v: number) => {
  const c = cents(v);
  const text = Math.abs(c).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${c > 0 ? '+' : c < 0 ? '−' : ''}${text}`;
};

// An order between two points of the bar's path fills at its own price, and one the bar opens past at the open.
export function fillAlong(acct: PaperAccount, bar: Candle, newId: () => string): PaperFill[] {
  const fills: PaperFill[] = [];
  const [open, ...rest] = barPath(bar);
  let at = open;
  const tick = (p: number) => {
    fills.push(...onPrice(acct, SYMBOL, p, bar.time, newId).fills);
    at = p;
  };
  tick(open);
  for (const to of rest) {
    for (;;) {
      const between = acct.orders.flatMap((o) => (o.price !== undefined && (o.price - at) * (to - o.price) > 0 ? [o.price] : []));
      if (!between.length) {
        break;
      }
      tick(to > at ? Math.min(...between) : Math.max(...between));
    }
    tick(to);
  }
  return fills;
}

type View = Pick<Chart, 'setTradeLines' | 'setTradeMarks' | 'lastCandle'>;

// A practice account of the replay's own: it lives as long as the replay and never reaches the server's paper account.
export class ReplayTrading {
  private readonly form: HTMLFormElement;
  private account: PaperAccount | null = null;
  private last: Candle | null = null;
  private fills: PaperFill[] = [];
  private ids = 0;

  constructor(
    bar: HTMLElement,
    private readonly chart: View,
    private readonly toast: (title: string, body: string) => void,
  ) {
    this.form = document.createElement('form');
    this.form.className = 'rp-trade';
    this.form.noValidate = true;
    const field = (name: string, label: string, hint = '') =>
      `<label data-for="${name}">${label}<input name="${name}" inputmode="decimal" autocomplete="off" placeholder="${hint}" /></label>`;
    this.form.innerHTML =
      `${field('qty', 'Qty')}<select name="type" aria-label="Order type"><option value="market">Market</option>` +
      `<option value="limit">Limit</option><option value="stop">Stop</option></select>${field('price', 'Price')}` +
      `${field('takeProfit', 'Take profit', 'None')}${field('stopLoss', 'Stop loss', 'None')}` +
      '<button type="button" class="btn rp-buy" data-side="buy">Buy</button><button type="button" class="btn rp-sell" data-side="sell">Sell</button>' +
      '<span class="rp-position" role="status"></span>' +
      '<button type="button" class="btn" data-act="close" hidden>Close position</button>' +
      '<button type="button" class="btn" data-act="cancel" hidden>Cancel orders</button>' +
      '<p class="rp-error" role="alert"></p>';
    this.form.hidden = true;
    bar.append(this.form);
    this.form.addEventListener('submit', (e) => e.preventDefault());
    this.form.addEventListener('click', (e) => {
      const button = (e.target as HTMLElement).closest<HTMLElement>('button');
      if (button?.dataset.side) {
        this.act(() => this.place(this.ticket(button.dataset.side as Side)));
      } else if (button?.dataset.act === 'close') {
        this.act(() => this.place(closeOrderFor(this.account!, SYMBOL)));
      } else if (button?.dataset.act === 'cancel') {
        this.act(() => (this.account!.orders = []));
      }
    });
    this.field('type').addEventListener('change', () => {
      if (this.field('price').value === '' && this.last) {
        this.field('price').value = String(this.last.close);
      }
      this.render();
    });
  }

  private field(name: string) {
    return this.form.querySelector<HTMLInputElement>(`[name=${name}]`)!;
  }

  start() {
    this.last = this.chart.lastCandle() ?? null;
    if (!this.last) {
      return;
    }
    this.account = newAccount();
    this.fills = [];
    const { close } = this.last;
    this.field('qty').value = String(close <= this.account.cash ? 1 : Number((this.account.cash / 10 / close).toPrecision(1)));
    for (const name of ['price', 'takeProfit', 'stopLoss']) {
      this.field(name).value = '';
    }
    this.form.hidden = false;
    this.error('');
    this.render();
  }

  bar(candle: Candle) {
    if (!this.account) {
      return;
    }
    this.last = candle;
    this.fills.push(...fillAlong(this.account, candle, this.newId));
    this.render();
  }

  move(id: string, to: number) {
    this.act(() => {
      modifyOrder(this.account!, id, Number(to.toFixed(pricePrecision(to))), this.price);
      this.settle();
    });
  }

  stop() {
    const { account } = this;
    if (!account) {
      return;
    }
    if (this.fills.length) {
      const result = this.result(account);
      const pct = (result / account.initialCash) * 100;
      const count = this.fills.length;
      this.toast(`Replay result: ${amount(result)}`, `${amount(pct)}% on ${account.initialCash.toLocaleString('en-US')}, over ${count} fill${count === 1 ? '' : 's'}`);
    }
    this.account = null;
    this.form.hidden = true;
  }

  private readonly newId = () => `replay-${++this.ids}`;
  private readonly price = () => this.last?.close;
  private readonly result = (acct: PaperAccount) => equity(acct, this.price) - acct.initialCash;

  private ticket(side: Side): OrderInput {
    const read = (name: string) => {
      const text = this.field(name).value;
      return text.trim() === '' ? undefined : parseDecimal(text);
    };
    const type = this.field('type').value;
    return validateOrder({
      symbol: SYMBOL,
      side,
      type,
      qty: read('qty'),
      takeProfit: read('takeProfit'),
      stopLoss: read('stopLoss'),
      ...(type !== 'market' && { price: read('price') }),
    });
  }

  private place(input: OrderInput) {
    placeOrder(this.account!, input, this.newId(), this.last!.time, this.price);
    this.settle();
  }

  // A market order fills at the price the replay shows, as does any other that price already satisfies.
  private settle() {
    this.fills.push(...onPrice(this.account!, SYMBOL, this.last!.close, this.last!.time, this.newId).fills);
  }

  private act(run: () => void) {
    if (!this.account || !this.last) {
      return;
    }
    let message = '';
    try {
      run();
    } catch (e) {
      if (!(e instanceof PaperError)) {
        throw e;
      }
      message = e.message;
    }
    this.error(message);
    this.render();
  }

  private error(message: string) {
    this.form.querySelector('.rp-error')!.textContent = message;
  }

  private render() {
    const { account, last } = this;
    if (!account || !last) {
      return;
    }
    const position = positionOf(account, SYMBOL);
    const open = position ? openProfit(position, last.close) : 0;
    const closed = this.result(account) - open;
    const part = (label: string, v: number) => `<span>${label} <b class="${tone(v)}">${amount(v)}</b></span>`;
    this.form.querySelector('.rp-position')!.innerHTML =
      (position
        ? `<span>${position.qty > 0 ? 'Long' : 'Short'} ${qtyText(position.qty)} at ${escapeHtml(price(position.avgPrice))}</span>${part('Open', open)}`
        : '<span>No position</span>') + (this.fills.some((f) => f.realized) ? part('Realized', closed) : '');
    this.form.querySelector<HTMLElement>('[data-for=price]')!.hidden = this.field('type').value === 'market';
    this.form.querySelector<HTMLElement>('[data-act=close]')!.hidden = !position;
    this.form.querySelector<HTMLElement>('[data-act=cancel]')!.hidden = !account.orders.length;
    this.chart.setTradeLines(this.lines(account));
    this.chart.setTradeMarks(
      this.fills.map((f) => ({
        time: f.time,
        side: f.side,
        lines: [`${f.side === 'buy' ? 'Bought' : 'Sold'} ${qtyText(f.qty)} at ${price(f.price)}`, ...(f.realized ? [`Realized ${amount(f.realized)}`] : [])],
      })),
    );
  }

  private lines(account: PaperAccount): TradeLine[] {
    const lines: TradeLine[] = account.positions.map((p) => ({
      price: p.avgPrice,
      label: `${p.qty > 0 ? 'Long' : 'Short'} ${qtyText(p.qty)}`,
      tone: p.qty > 0 ? 'up' : 'down',
    }));
    for (const o of account.orders) {
      const exit = o.type === 'limit' ? 'Take profit' : 'Stop loss';
      const entry = `${o.side === 'buy' ? 'Buy' : 'Sell'} ${o.type}`;
      const exitTone = o.type === 'limit' ? 'up' : 'down';
      lines.push({ id: o.id, price: o.price!, label: `${o.reduceOnly ? exit : entry} ${qtyText(o.qty)}`, tone: o.reduceOnly ? exitTone : 'order' });
    }
    return lines;
  }
}
