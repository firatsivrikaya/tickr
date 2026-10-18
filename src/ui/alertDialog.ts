import { CONDITIONS, type Alert, type AlertCondition } from '../alerts';
import { newId } from '../chart/drawings';
import { pricePrecision } from '../chart/format';
import { tickerOf } from '../data/symbols';

export class AlertDialog {
  private readonly form: HTMLFormElement;
  private resolve: ((alert: Alert | null) => void) | null = null;
  private editing: Alert | null = null;
  private symbol = '';

  constructor(private readonly dialog: HTMLDialogElement) {
    this.form = dialog.querySelector('form')!;
    const condition = this.field<HTMLSelectElement>('condition');
    condition.innerHTML = Object.entries(CONDITIONS)
      .map(([value, label]) => `<option value="${value}">${label}</option>`)
      .join('');
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      const price = this.field<HTMLInputElement>('price').valueAsNumber;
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

  open(symbol: string, price: number, existing?: Alert): Promise<Alert | null> {
    this.finish(null);
    this.symbol = symbol;
    this.editing = existing ?? null;
    this.dialog.querySelector('h3')!.textContent = `${existing ? 'Edit' : 'Create'} alert on ${tickerOf(symbol)}`;
    this.dialog.querySelector<HTMLButtonElement>('button[type=submit]')!.textContent = existing ? 'Save' : 'Create';
    this.field<HTMLSelectElement>('condition').value = existing?.condition ?? 'cross';
    this.field<HTMLInputElement>('price').value = String(existing?.price ?? Number(price.toFixed(pricePrecision(price))));
    this.field<HTMLSelectElement>('repeat').value = existing?.repeat ? 'every' : 'once';
    this.field<HTMLInputElement>('message').value = existing?.message ?? '';
    this.dialog.showModal();
    this.field<HTMLInputElement>('price').select();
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
