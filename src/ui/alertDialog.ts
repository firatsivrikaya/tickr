import {
  CHANNEL_CONDITIONS,
  CONDITIONS,
  LINE_CONDITIONS,
  type Alert,
  type AlertCondition,
  type AlertLine,
  type AlertStudy,
} from '../alerts';
import { newId } from '../chart/drawings';
import { formatPrice, pricePrecision } from '../chart/format';
import { intervalName } from '../data/intervals';
import { tickerOf } from '../data/symbols';

export class AlertDialog {
  private readonly form: HTMLFormElement;
  private resolve: ((alert: Alert | null) => void) | null = null;
  private editing: Alert | null = null;
  private symbol = '';
  private line: AlertLine | null = null;
  private study: AlertStudy | null = null;
  private level = NaN;

  constructor(private readonly dialog: HTMLDialogElement) {
    this.form = dialog.querySelector('form')!;
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      const line = this.line;
      const study = this.study ? this.studyFromForm(this.study) : undefined;
      if (study === null) return;
      const price = study
        ? (study.value ?? 0)
        : line
          ? this.level > 0
            ? this.level
            : Math.max(line.p1, line.p2)
          : this.field<HTMLInputElement>('price').valueAsNumber;
      if (!study && (!Number.isFinite(price) || price <= 0)) {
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
        study,
      });
    });
    this.field<HTMLSelectElement>('subject').addEventListener('change', () => this.fillTargets());
    this.field<HTMLSelectElement>('target').addEventListener('change', () => this.showValue());
    dialog.querySelector('[data-cancel]')!.addEventListener('click', () => this.finish(null));
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.finish(null);
    });
  }

  get isOpen() {
    return this.dialog.open;
  }

  // For a line alert `price` is the line's level now (NaN when the drawn line doesn't reach the present). For an
  // indicator alert, `study` is a draft whose subject, target and value the dialog lets the user pick.
  open(symbol: string, price: number, existing?: Alert, line?: AlertLine, study?: AlertStudy): Promise<Alert | null> {
    this.finish(null);
    this.symbol = symbol;
    this.editing = existing ?? null;
    this.line = line ?? existing?.line ?? null;
    this.study = study ?? existing?.study ?? null;
    this.level = price;
    const channel = this.line?.offset !== undefined;
    const conditions = this.line ? (channel ? CHANNEL_CONDITIONS : LINE_CONDITIONS) : LINE_CONDITIONS;
    const condition = this.field<HTMLSelectElement>('condition');
    condition.innerHTML = conditions.map((c) => `<option value="${c}">${CONDITIONS[c]}${channel ? ' channel' : ''}</option>`).join('');
    const subject = this.line ? `${tickerOf(symbol)} ${this.line.label}` : this.study ? `${tickerOf(symbol)} ${this.study.label}` : tickerOf(symbol);
    this.dialog.querySelector('h3')!.textContent = `${existing ? 'Edit' : 'Create'} alert on ${subject}`;
    this.dialog.querySelector<HTMLButtonElement>('button[type=submit]')!.textContent = existing ? 'Save' : 'Create';
    condition.value = existing?.condition ?? conditions[0];
    const priceInput = this.field<HTMLInputElement>('price');
    priceInput.required = !this.line && !this.study;
    this.dialog.querySelector<HTMLElement>('.al-price')!.hidden = !!(this.line || this.study);
    for (const el of this.dialog.querySelectorAll<HTMLElement>('.al-study')) el.hidden = !this.study;
    const note = this.dialog.querySelector<HTMLElement>('.al-line-note')!;
    note.hidden = !this.line && !this.study;
    if (this.study) this.fillStudy(this.study);
    else if (this.line) {
      note.textContent = Number.isFinite(price)
        ? `Follows the ${this.line.label} as it moves. It is at ${formatPrice(price, pricePrecision(price))} now.`
        : `The ${this.line.label} ends before now, so this alert can't fire unless you extend it into a ray or an extended line.`;
    }
    if (!this.line && !this.study) priceInput.value = String(existing?.price ?? Number(price.toFixed(pricePrecision(price))));
    this.field<HTMLSelectElement>('repeat').value = existing?.repeat ? 'every' : 'once';
    this.field<HTMLInputElement>('message').value = existing?.message ?? '';
    this.dialog.showModal();
    if (this.study) this.field<HTMLSelectElement>('subject').focus();
    else if (this.line) condition.focus();
    else priceInput.select();
    return new Promise((resolve) => (this.resolve = resolve));
  }

  private fillStudy(study: AlertStudy) {
    const subject = this.field<HTMLSelectElement>('subject');
    subject.replaceChildren(
      ...study.series.map((name, i) => new Option(study.series.length > 1 ? `${study.label} ${name}` : study.label, String(i))),
      new Option('Price (close)', '-1'),
    );
    subject.value = String(study.subject);
    this.fillTargets(study.target);
    this.field<HTMLInputElement>('value').value = study.value === undefined ? '' : String(study.value);
    this.field<HTMLSelectElement>('when').value = study.onClose ? 'close' : 'tick';
    const hours = study.hours === 'regular' ? ', regular hours' : study.hours === 'extended' ? ', extended hours' : '';
    this.dialog.querySelector<HTMLElement>('.al-line-note')!.textContent =
      `Checked on ${intervalName(study.interval)} bars${hours}, on the server, so it fires with the browser closed.`;
  }

  // Something is always compared with something else: price can only be compared with the indicator's series.
  private fillTargets(selected?: number) {
    const study = this.study!;
    const subject = Number(this.field<HTMLSelectElement>('subject').value);
    const target = this.field<HTMLSelectElement>('target');
    const keep = selected ?? Number(target.value);
    const options = [
      ...(subject >= 0 ? [new Option('Value', '-1')] : []),
      ...study.series.flatMap((name, i) => (i === subject ? [] : [new Option(study.series.length > 1 ? `${study.label} ${name}` : study.label, String(i))])),
    ];
    target.replaceChildren(...options);
    target.value = options.some((o) => o.value === String(keep)) ? String(keep) : options[0].value;
    this.showValue();
  }

  private showValue() {
    const value = this.dialog.querySelector<HTMLElement>('.al-value')!;
    value.hidden = this.field<HTMLSelectElement>('target').value !== '-1';
    this.field<HTMLInputElement>('value').required = !value.hidden;
  }

  private studyFromForm(draft: AlertStudy): AlertStudy | null {
    const subject = Number(this.field<HTMLSelectElement>('subject').value);
    const target = Number(this.field<HTMLSelectElement>('target').value);
    const input = this.field<HTMLInputElement>('value');
    const value = target < 0 ? input.valueAsNumber : undefined;
    if (target < 0 && !Number.isFinite(value)) {
      input.focus();
      return null;
    }
    return { ...draft, subject, target, value, onClose: this.field<HTMLSelectElement>('when').value === 'close' };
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
