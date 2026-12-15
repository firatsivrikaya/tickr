import {
  CHANNEL_CONDITIONS,
  CONDITIONS,
  LINE_CONDITIONS,
  describeTerm,
  termsOf,
  type Alert,
  type AlertCondition,
  type AlertLine,
  type AlertStudy,
  type AlertTerm,
} from '../alerts';
import { newId } from '../chart/drawings';
import { INDICATORS, defaultParams, type IndicatorAlert } from '../indicators/registry';
import { formatPrice, pricePrecision } from '../chart/format';
import { intervalLabel, intervalMs, intervalName, type Interval } from '../data/intervals';
import { parseSymbol, tickerOf } from '../data/symbols';

const REMOVE = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>';
const TIMEFRAMES: Interval[] = ['1m', '5m', '15m', '30m', '1h', '4h', '1d', '1w'];

const localInput = (t: number) => {
  const d = new Date(t);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}`;
};

export type AlertResult = Alert | 'delete' | null;

// What a condition can be about: the price when it has neither a line nor a study.
export interface AlertSource {
  line?: AlertLine;
  study?: AlertStudy;
  signals?: IndicatorAlert[];
}

// The chart's last price, its timeframe and hours, and what is drawn on it.
export interface AlertChoices {
  price?: number;
  interval: Interval;
  hours?: 'regular' | 'extended';
  sources: AlertSource[];
}

export interface AlertDialogOptions {
  choices(symbol: string): AlertChoices;
  levelOf(symbol: string, term: AlertTerm): number;
}

type Draft = AlertTerm & AlertSource;

const keyOf = ({ line, study }: AlertSource) =>
  study ? `${study.id}|${study.script ?? ''}|${JSON.stringify(study.params)}` : line ? `line|${line.drawingId}|${line.part ?? ''}` : 'price';

const draftOf = (source: AlertSource, price: number): Draft => ({
  ...source,
  condition: source.line?.offset !== undefined ? CHANNEL_CONDITIONS[0] : LINE_CONDITIONS[0],
  price,
});

function financials({ interval, hours }: AlertChoices): AlertSource[] {
  return INDICATORS.filter((d) => d.fundamental).map((d) => ({
    study: { id: d.id, params: defaultParams(d), label: d.label({}), series: [d.label({})], subject: 0, target: -1, interval, hours, onClose: false },
  }));
}

export class AlertDialog {
  private readonly form: HTMLFormElement;
  private resolve: ((result: AlertResult) => void) | null = null;
  private editing: Alert | null = null;
  private symbol = '';
  private drafts: Draft[] = [];
  private selected = 0;
  private choices: AlertChoices = { interval: '1d', sources: [] };
  private suggested = '';

  constructor(
    private readonly dialog: HTMLDialogElement,
    private readonly opts: AlertDialogOptions,
  ) {
    this.form = dialog.querySelector('form')!;
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.submit();
    });
    for (const edit of ['input', 'change']) {
      this.form.addEventListener(edit, () => {
        this.read();
        this.part('.al-line-note').textContent = this.note();
        this.showTerms();
      });
    }
    this.select('source').addEventListener('change', () => this.changeSource(this.select('source').value));
    this.select('subject').addEventListener('change', () => this.fillTargets());
    this.select('signal').addEventListener('change', () => this.suggestMessage());
    this.select('target').addEventListener('change', () => this.showValue());
    this.input('expires').addEventListener('input', (e) => (e.target as HTMLInputElement).setCustomValidity(''));
    this.part('.al-terms').addEventListener('click', (e) => {
      const button = (e.target as HTMLElement).closest('button');
      const row = button?.closest('li');
      if (!button || !row) {
        return;
      }
      const index = [...row.parentElement!.children].indexOf(row);
      if (button.dataset.remove !== undefined) {
        this.remove(index);
      } else {
        this.choose(index);
      }
    });
    dialog.querySelector('[data-add]')!.addEventListener('click', () => this.add());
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

  open(symbol: string, source: AlertSource & { price?: number }, existing?: Alert): Promise<AlertResult> {
    this.finish(null);
    this.symbol = symbol;
    this.editing = existing ?? null;
    this.choices = this.opts.choices(symbol);
    this.drafts = existing
      ? termsOf(existing).map(({ condition, price, line, study }) => ({ condition, price, line, study }))
      : [draftOf(source, source.price ?? 0)];
    this.suggested = '';
    const studies = this.drafts.flatMap((d) => d.study ?? []);
    this.select('when').value = studies.every((s) => s.onClose) ? 'close' : 'tick';
    this.dialog.querySelector<HTMLButtonElement>('button[type=submit]')!.textContent = existing ? 'Save' : 'Create';
    this.dialog.querySelector<HTMLButtonElement>('[data-delete]')!.hidden = !existing;
    this.select('repeat').value = existing?.repeat ? 'every' : 'once';
    const until = this.input('expires');
    until.setCustomValidity('');
    until.value = existing?.expires && existing.expires > Date.now() ? localInput(existing.expires) : '';
    this.input('message').value = existing?.message ?? '';
    this.show(0);
    if (this.draft.study?.script && !existing) {
      this.suggestMessage();
    }
    this.dialog.showModal();
    this.focus();
    return new Promise((resolve) => (this.resolve = resolve));
  }

  private get draft() {
    return this.drafts[this.selected];
  }

  private focus() {
    const { study, line } = this.draft;
    if (study) {
      this.select(study.script ? 'signal' : 'subject').focus();
    } else if (line) {
      this.select('condition').focus();
    } else {
      this.input('price').select();
    }
  }

  private show(index: number) {
    this.selected = index;
    const { line, study, condition, price } = this.draft;
    const several = this.drafts.length > 1;
    const script = !!study?.script;
    const ticker = tickerOf(this.symbol);
    const subject = several ? ticker : `${ticker} ${line?.label ?? study?.label ?? ''}`.trim();
    this.dialog.querySelector('h3')!.textContent = `${this.editing ? 'Edit' : 'Create'} alert on ${subject}`;
    const channel = line?.offset !== undefined;
    this.select('condition').replaceChildren(
      ...(channel ? CHANNEL_CONDITIONS : LINE_CONDITIONS).map((c) => new Option(`${CONDITIONS[c]}${channel ? ' channel' : ''}`, c)),
    );
    this.select('condition').value = condition;
    this.input('price').required = !line && !study;
    this.input('price').value = Number.isFinite(price) ? String(Number(price.toFixed(pricePrecision(price)))) : '';
    this.part('.al-price').hidden = !!(line || study);
    for (const el of this.dialog.querySelectorAll<HTMLElement>('.al-study')) {
      el.hidden = !study || script;
    }
    this.part('.al-script').hidden = !script;
    this.part('.al-condition').hidden = script;
    this.part('.al-source').hidden = !several;
    this.part('.al-interval').hidden = !several || !study;
    if (several) {
      this.fillSources();
    }
    this.input('value').required = false;
    if (study) {
      this.fillStudy(study);
    }
    this.part('.al-line-note').hidden = !line && !study;
    this.part('.al-line-note').textContent = this.note();
    this.showTerms();
  }

  private note() {
    const { line, study } = this.draft;
    if (line) {
      const level = this.opts.levelOf(this.symbol, this.draft);
      return Number.isFinite(level)
        ? `Follows the ${line.label} as it moves. It is at ${formatPrice(level, pricePrecision(level))} now.`
        : `The ${line.label} ends before now, so this alert can't fire unless you extend it into a ray or an extended line.`;
    }
    if (!study) {
      return '';
    }
    const hours = study.hours === 'regular' ? ', regular hours' : study.hours === 'extended' ? ', extended hours' : '';
    return (
      (study.script ? "Fires when the script's signal turns on. " : '') +
      `Checked on ${intervalName(study.interval)} bars${hours}, on the server, so it fires with the browser closed.`
    );
  }

  private showTerms() {
    const several = this.drafts.length > 1;
    const list = this.part('.al-terms');
    const studies = this.drafts.flatMap((d) => d.study ?? []);
    list.hidden = !several;
    this.part('.al-all-note').hidden = !several;
    this.part('.al-when').hidden = studies.length === 0;
    if (!several) {
      list.replaceChildren();
      return;
    }
    const shortest = studies.map((s) => s.interval).sort((a, b) => intervalMs(a) - intervalMs(b))[0];
    this.part('.al-all-note').textContent = shortest
      ? `Fires when all of these hold together, at most once per ${intervalLabel(shortest)} bar, the shortest timeframe here.`
      : 'Fires when all of these hold at the same price. A crossing holds only at the moment it happens.';
    list.replaceChildren(
      ...this.drafts.map((d, i) => {
        const li = document.createElement('li');
        const open = Object.assign(document.createElement('button'), { type: 'button', className: 'al-term', textContent: this.textOf(d) });
        open.setAttribute('aria-pressed', String(i === this.selected));
        const remove = Object.assign(document.createElement('button'), {
          type: 'button',
          className: 'icon-btn',
          title: 'Remove this condition',
          innerHTML: REMOVE,
        });
        remove.dataset.remove = '';
        li.append(open, remove);
        return li;
      }),
    );
  }

  private textOf(draft: Draft) {
    const text = describeTerm(draft).replace('NaN', '…');
    return text[0].toUpperCase() + text.slice(1);
  }

  private choose(index: number) {
    if (index !== this.selected && this.leave()) {
      this.show(index);
      this.focus();
    }
  }

  private leave() {
    this.read();
    const field = [this.input('price'), this.input('value')].find((f) => !f.closest('label')!.hidden && !f.checkValidity());
    field?.reportValidity();
    return !field;
  }

  private add() {
    if (!this.leave()) {
      return;
    }
    const used = new Set(this.drafts.map(keyOf));
    const source = this.choices.sources.find((s) => s.study && !used.has(keyOf(s))) ?? {};
    if (source.study && !this.drafts.some((d) => d.study)) {
      this.select('when').value = source.study.onClose ? 'close' : 'tick';
    }
    this.drafts.push(draftOf(source, this.lastPrice));
    this.show(this.drafts.length - 1);
    this.select('source').focus();
  }

  private remove(index: number) {
    if (index !== this.selected) {
      this.read();
    }
    this.drafts.splice(index, 1);
    this.show(Math.min(index < this.selected ? this.selected - 1 : this.selected, this.drafts.length - 1));
    this.focus();
  }

  private get lastPrice() {
    return this.choices.price ?? this.drafts.find((d) => !d.line && !d.study)?.price ?? NaN;
  }

  private groups(): [string, AlertSource[]][] {
    const { sources } = this.choices;
    const charted = new Set(sources.map(keyOf));
    const stock = parseSymbol(this.symbol).market === 'us';
    const groups: [string, AlertSource[]][] = [
      ['Indicators on the chart', sources.filter((s) => s.study)],
      ['Drawings', sources.filter((s) => s.line)],
      ['Financials', stock ? financials(this.choices).filter((s) => !charted.has(keyOf(s))) : []],
    ];
    const own = this.draft;
    if (keyOf(own) !== 'price' && !groups.some(([, list]) => list.some((s) => keyOf(s) === keyOf(own)))) {
      groups.unshift(['This condition', [own]]);
    }
    return groups.filter(([, list]) => list.length);
  }

  private fillSources() {
    const name = (s: AlertSource) => {
      if (s.study) {
        return s.study.label;
      }
      const level = this.opts.levelOf(this.symbol, draftOf(s, 0));
      return Number.isFinite(level) ? `${s.line!.label}, now ${formatPrice(level, pricePrecision(level))}` : s.line!.label;
    };
    this.select('source').replaceChildren(
      new Option('Price', 'price'),
      ...this.groups().map(([label, list]) => {
        const group = Object.assign(document.createElement('optgroup'), { label });
        group.append(...list.map((s) => new Option(name(s), keyOf(s))));
        return group;
      }),
    );
    this.select('source').value = keyOf(this.draft);
  }

  private changeSource(key: string) {
    const source = this.groups()
      .flatMap(([, list]) => list)
      .find((s) => keyOf(s) === key);
    this.drafts[this.selected] = draftOf({ line: source?.line, study: source?.study, signals: source?.signals }, this.lastPrice);
    this.show(this.selected);
  }

  private fillStudy(study: AlertStudy) {
    const interval = this.select('interval');
    const timeframes = TIMEFRAMES.includes(study.interval)
      ? TIMEFRAMES
      : [...TIMEFRAMES, study.interval].sort((a, b) => intervalMs(a) - intervalMs(b));
    interval.replaceChildren(...timeframes.map((iv) => new Option(intervalLabel(iv), iv)));
    interval.value = study.interval;
    if (study.script) {
      const signal = this.select('signal');
      signal.replaceChildren(...this.signals.map((s) => new Option(s.title, String(s.seriesIndex))));
      signal.value = String(study.subject);
      if (signal.selectedIndex < 0) {
        signal.selectedIndex = 0;
      }
      return;
    }
    const subject = this.select('subject');
    subject.replaceChildren(
      ...study.series.map((name, i) => new Option(study.series.length > 1 ? `${study.label} ${name}` : study.label, String(i))),
      new Option('Price (close)', '-1'),
    );
    subject.value = String(study.subject);
    this.input('value').value = Number.isFinite(study.value) ? String(study.value) : '';
    this.fillTargets(study.target);
  }

  private get signals(): IndicatorAlert[] {
    const { study, signals } = this.draft;
    const charted = this.choices.sources.find((s) => keyOf(s) === keyOf(this.draft))?.signals;
    return signals ?? charted ?? [{ title: study!.series[study!.subject], message: '', seriesIndex: study!.subject }];
  }

  private suggestMessage() {
    const message = this.input('message');
    const next = this.signals.find((s) => String(s.seriesIndex) === this.select('signal').value)?.message ?? '';
    if (message.value.trim() === '' || message.value === this.suggested) {
      message.value = next;
    }
    this.suggested = next;
  }

  private fillTargets(selected?: number) {
    const study = this.draft.study!;
    const subject = Number(this.select('subject').value);
    const target = this.select('target');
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
    const value = this.part('.al-value');
    value.hidden = this.select('target').value !== '-1';
    this.input('value').required = !value.hidden;
  }

  private read() {
    const draft = this.draft;
    const { study } = draft;
    const condition = this.select('condition').value as AlertCondition;
    if (!study) {
      draft.condition = condition;
      draft.price = draft.line ? draft.price : this.input('price').valueAsNumber;
      return;
    }
    const interval = this.select('interval').value;
    if (study.script) {
      draft.condition = 'crossUp';
      draft.study = { ...study, interval, subject: Number(this.select('signal').value), target: -1, value: 0.5 };
      return;
    }
    const target = Number(this.select('target').value);
    draft.condition = condition;
    draft.study = {
      ...study,
      interval,
      subject: Number(this.select('subject').value),
      target,
      value: target < 0 ? this.input('value').valueAsNumber : undefined,
    };
  }

  private termOf({ condition, price, line, study }: Draft, onClose: boolean): AlertTerm {
    if (study) {
      return { condition, price: study.value ?? 0, line: undefined, study: { ...study, onClose } };
    }
    if (!line) {
      return { condition, price, line: undefined, study: undefined };
    }
    const level = this.opts.levelOf(this.symbol, { condition, price, line });
    return { condition, price: level > 0 ? level : Math.max(line.p1, line.p2), line, study: undefined };
  }

  private submit() {
    this.read();
    const onClose = this.select('when').value === 'close';
    const terms = this.drafts.map((d) => this.termOf(d, onClose));
    const incomplete = terms.findIndex((t) => !Number.isFinite(t.price) || (!t.study && t.price <= 0));
    if (incomplete >= 0) {
      this.show(incomplete);
      this.input(terms[incomplete].study ? 'value' : 'price').focus();
      return;
    }
    const until = this.input('expires');
    // datetime-local reads as local time; valueAsNumber would read it as UTC.
    const expires = until.value ? new Date(until.value).getTime() : undefined;
    if (expires !== undefined && !(expires > Date.now())) {
      until.setCustomValidity('Pick a time in the future, or leave it empty.');
      until.reportValidity();
      return;
    }
    const [own, ...also] = terms;
    this.finish({
      ...(this.editing ?? { id: newId(), symbol: this.symbol, created: Date.now() }),
      ...own,
      repeat: this.select('repeat').value === 'every',
      message: this.input('message').value.trim() || undefined,
      active: true,
      fired: undefined,
      expires,
      also: also.length ? also : undefined,
    });
  }

  private part(selector: string) {
    return this.dialog.querySelector<HTMLElement>(selector)!;
  }

  private input(name: string) {
    return this.form.querySelector<HTMLInputElement>(`input[name=${name}]`)!;
  }

  private select(name: string) {
    return this.form.querySelector<HTMLSelectElement>(`select[name=${name}]`)!;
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
