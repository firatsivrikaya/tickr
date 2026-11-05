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
import type { IndicatorAlert } from '../indicators/registry';
import { formatPrice, pricePrecision } from '../chart/format';
import { intervalName } from '../data/intervals';
import { tickerOf } from '../data/symbols';

const localInput = (t: number) => {
  const d = new Date(t);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
};

// The alert as saved, 'delete' when an existing one is deleted, or null when the dialog is cancelled.
export type AlertResult = Alert | 'delete' | null;

export class AlertDialog {
  private readonly form: HTMLFormElement;
  private resolve: ((result: AlertResult) => void) | null = null;
  private editing: Alert | null = null;
  private symbol = '';
  private line: AlertLine | null = null;
  private study: AlertStudy | null = null;
  private signals: IndicatorAlert[] = [];
  private suggested = '';
  private level = NaN;

  constructor(private readonly dialog: HTMLDialogElement) {
    this.form = dialog.querySelector('form')!;
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      const line = this.line;
      const study = this.study ? this.studyFromForm(this.study) : undefined;
      if (study === null) {
        return;
      }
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
      const until = this.field<HTMLInputElement>('expires');
      // datetime-local reads as local time; valueAsNumber would read it as UTC.
      const expires = until.value ? new Date(until.value).getTime() : undefined;
      if (expires !== undefined && !(expires > Date.now())) {
        until.setCustomValidity('Pick a time in the future, or leave it empty.');
        until.reportValidity();
        return;
      }
      const base = this.editing ?? { id: newId(), symbol: this.symbol, created: Date.now(), active: true };
      this.finish({
        ...base,
        condition: study?.script ? 'crossUp' : (this.field<HTMLSelectElement>('condition').value as AlertCondition),
        price,
        repeat: this.field<HTMLSelectElement>('repeat').value === 'every',
        message: this.field<HTMLInputElement>('message').value.trim() || undefined,
        active: true,
        fired: undefined,
        expires,
        line: line ?? undefined,
        study,
      });
    });
    this.field<HTMLSelectElement>('subject').addEventListener('change', () => this.fillTargets());
    this.field<HTMLSelectElement>('signal').addEventListener('change', () => this.suggestMessage());
    this.field<HTMLSelectElement>('target').addEventListener('change', () => this.showValue());
    this.field<HTMLInputElement>('expires').addEventListener('input', (e) => (e.target as HTMLInputElement).setCustomValidity(''));
    dialog.querySelector('[data-cancel]')!.addEventListener('click', () => this.finish(null));
    dialog.querySelector('[data-delete]')!.addEventListener('click', () => this.finish('delete'));
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.finish(null);
    });
  }

  get isOpen() {
    return this.dialog.open;
  }

  // `price` is NaN for a line alert whose drawn line doesn't reach the present.
  open(
    symbol: string,
    price: number,
    existing?: Alert,
    line?: AlertLine,
    study?: AlertStudy,
    signals?: IndicatorAlert[],
  ): Promise<AlertResult> {
    this.finish(null);
    this.symbol = symbol;
    this.editing = existing ?? null;
    this.line = line ?? existing?.line ?? null;
    this.study = study ?? existing?.study ?? null;
    const script = !!this.study?.script;
    this.signals = !this.study?.script
      ? []
      : (signals ?? [{ title: this.study.series[this.study.subject], message: '', seriesIndex: this.study.subject }]);
    this.level = price;
    const channel = this.line?.offset !== undefined;
    const conditions = this.line ? (channel ? CHANNEL_CONDITIONS : LINE_CONDITIONS) : LINE_CONDITIONS;
    const condition = this.field<HTMLSelectElement>('condition');
    condition.innerHTML = conditions.map((c) => `<option value="${c}">${CONDITIONS[c]}${channel ? ' channel' : ''}</option>`).join('');
    const subject = this.line ? `${tickerOf(symbol)} ${this.line.label}` : this.study ? `${tickerOf(symbol)} ${this.study.label}` : tickerOf(symbol);
    this.dialog.querySelector('h3')!.textContent = `${existing ? 'Edit' : 'Create'} alert on ${subject}`;
    this.dialog.querySelector<HTMLButtonElement>('button[type=submit]')!.textContent = existing ? 'Save' : 'Create';
    this.dialog.querySelector<HTMLButtonElement>('[data-delete]')!.hidden = !existing;
    condition.value = existing?.condition ?? conditions[0];
    const priceInput = this.field<HTMLInputElement>('price');
    priceInput.required = !this.line && !this.study;
    this.dialog.querySelector<HTMLElement>('.al-price')!.hidden = !!(this.line || this.study);
    for (const el of this.dialog.querySelectorAll<HTMLElement>('.al-study')) {
      el.hidden = !this.study || (script && !el.classList.contains('al-when'));
    }
    this.dialog.querySelector<HTMLElement>('.al-script')!.hidden = !script;
    this.dialog.querySelector<HTMLElement>('.al-condition')!.hidden = script;
    const note = this.dialog.querySelector<HTMLElement>('.al-line-note')!;
    note.hidden = !this.line && !this.study;
    if (this.study) {
      this.fillStudy(this.study);
    } else if (this.line) {
      note.textContent = Number.isFinite(price)
        ? `Follows the ${this.line.label} as it moves. It is at ${formatPrice(price, pricePrecision(price))} now.`
        : `The ${this.line.label} ends before now, so this alert can't fire unless you extend it into a ray or an extended line.`;
    }
    if (!this.line && !this.study) {
      priceInput.value = String(existing?.price ?? Number(price.toFixed(pricePrecision(price))));
    }
    this.field<HTMLSelectElement>('repeat').value = existing?.repeat ? 'every' : 'once';
    const until = this.field<HTMLInputElement>('expires');
    until.setCustomValidity('');
    until.value = existing?.expires && existing.expires > Date.now() ? localInput(existing.expires) : '';
    this.field<HTMLInputElement>('message').value = existing?.message ?? '';
    this.suggested = '';
    if (script && !existing) {
      this.suggestMessage();
    }
    this.dialog.showModal();
    if (script) {
      this.field<HTMLSelectElement>('signal').focus();
    } else if (this.study) {
      this.field<HTMLSelectElement>('subject').focus();
    } else if (this.line) {
      condition.focus();
    } else {
      priceInput.select();
    }
    return new Promise((resolve) => (this.resolve = resolve));
  }

  private fillStudy(study: AlertStudy) {
    if (study.script) {
      return this.fillSignals(study);
    }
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

  private fillSignals(study: AlertStudy) {
    const signal = this.field<HTMLSelectElement>('signal');
    signal.replaceChildren(...this.signals.map((s) => new Option(s.title, String(s.seriesIndex))));
    signal.value = String(study.subject);
    if (signal.selectedIndex < 0) {
      signal.selectedIndex = 0;
    }
    this.field<HTMLSelectElement>('when').value = study.onClose ? 'close' : 'tick';
    const hours = study.hours === 'regular' ? ', regular hours' : study.hours === 'extended' ? ', extended hours' : '';
    this.dialog.querySelector<HTMLElement>('.al-line-note')!.textContent =
      `Fires when the script's signal turns on. Checked on ${intervalName(study.interval)} bars${hours}, on the server, so it fires with the browser closed.`;
  }

  private suggestMessage() {
    const message = this.field<HTMLInputElement>('message');
    const next = this.signals.find((s) => String(s.seriesIndex) === this.field<HTMLSelectElement>('signal').value)?.message ?? '';
    if (message.value.trim() === '' || message.value === this.suggested) {
      message.value = next;
    }
    this.suggested = next;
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
    const onClose = this.field<HTMLSelectElement>('when').value === 'close';
    if (draft.script) {
      return { ...draft, subject: Number(this.field<HTMLSelectElement>('signal').value), target: -1, value: 0.5, onClose };
    }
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

  private finish(result: AlertResult) {
    const resolve = this.resolve;
    this.resolve = null;
    if (this.dialog.open) {
      this.dialog.close();
    }
    resolve?.(result);
  }
}
