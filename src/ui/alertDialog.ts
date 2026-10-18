import { CHANNEL_CONDITIONS, CONDITIONS, LINE_CONDITIONS, type Alert, type AlertCondition, type AlertLine } from '../alerts';
import { newId } from '../chart/drawings';
import { formatPrice, pricePrecision } from '../chart/format';
import { tickerOf } from '../data/symbols';

export class AlertDialog {
  private readonly form: HTMLFormElement;
  private resolve: ((alert: Alert | null) => void) | null = null;
  private editing: Alert | null = null;
  private symbol = '';
  private line: AlertLine | null = null;
  private level = NaN;

  constructor(private readonly dialog: HTMLDialogElement) {
    this.form = dialog.querySelector('form')!;
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      const line = this.line;
      const price = line ? (this.level > 0 ? this.level : Math.max(line.p1, line.p2)) : this.field<HTMLInputElement>('price').valueAsNumber;
      if (!Number.isFinite(price) || price <= 0) {
        this.field<HTMLInputElement>('price').focus();
        return;
      }
      const base = this.editing ?? { id: newId(), symbol: this.symbol, created: Date.now(), active: true };
      this.finish({
        ...base,
        condition: this.field<HTMLSelectElement>('condition').value as AlertCondition,
        price,
        repeat: this.field<HTMLSelectElement>('repeat').value === 'every',
        message: this.field<HTMLInputElement>('message').value.trim() || undefined,
        active: true,
        fired: undefined,
        line: line ?? undefined,
      });
    });
    dialog.querySelector('[data-cancel]')!.addEventListener('click', () => this.finish(null));
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.finish(null);
    });
  }

  get isOpen() {
    return this.dialog.open;
  }

  // For a line alert `price` is the line's level now (NaN when the drawn line doesn't reach the present).
  open(symbol: string, price: number, existing?: Alert, line?: AlertLine): Promise<Alert | null> {
    this.finish(null);
    this.symbol = symbol;
    this.editing = existing ?? null;
    this.line = line ?? existing?.line ?? null;
    this.level = price;
    const channel = this.line?.offset !== undefined;
    const conditions = this.line ? (channel ? CHANNEL_CONDITIONS : LINE_CONDITIONS) : LINE_CONDITIONS;
    const condition = this.field<HTMLSelectElement>('condition');
    condition.innerHTML = conditions.map((c) => `<option value="${c}">${CONDITIONS[c]}${channel ? ' channel' : ''}</option>`).join('');
    const subject = this.line ? `${tickerOf(symbol)} ${this.line.label}` : tickerOf(symbol);
    this.dialog.querySelector('h3')!.textContent = `${existing ? 'Edit' : 'Create'} alert on ${subject}`;
    this.dialog.querySelector<HTMLButtonElement>('button[type=submit]')!.textContent = existing ? 'Save' : 'Create';
    condition.value = existing?.condition ?? conditions[0];
    const priceInput = this.field<HTMLInputElement>('price');
    priceInput.required = !this.line;
    this.dialog.querySelector<HTMLElement>('.al-price')!.hidden = !!this.line;
    const note = this.dialog.querySelector<HTMLElement>('.al-line-note')!;
    note.hidden = !this.line;
    if (this.line) {
      note.textContent = Number.isFinite(price)
        ? `Follows the ${this.line.label} as it moves. It is at ${formatPrice(price, pricePrecision(price))} now.`
        : `The ${this.line.label} ends before now, so this alert can't fire unless you extend it into a ray or an extended line.`;
    }
    if (!this.line) priceInput.value = String(existing?.price ?? Number(price.toFixed(pricePrecision(price))));
    this.field<HTMLSelectElement>('repeat').value = existing?.repeat ? 'every' : 'once';
    this.field<HTMLInputElement>('message').value = existing?.message ?? '';
    this.dialog.showModal();
    if (this.line) condition.focus();
    else priceInput.select();
    return new Promise((resolve) => (this.resolve = resolve));
  }

  private field<T extends HTMLElement>(name: string) {
    return this.form.querySelector<T>(`[name=${name}]`)!;
  }

  private finish(alert: Alert | null) {
    const resolve = this.resolve;
    this.resolve = null;
    if (this.dialog.open) this.dialog.close();
    resolve?.(alert);
  }
}
