// Always starts the week on Monday; the browser's own picker follows its locale (Sunday first in the US), which a
// page can't change.
const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const CHEVRON = (d: string) => `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${d}"/></svg>`;

const pad = (n: number) => String(n).padStart(2, '0');
export const isoDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parse = (s: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
};

export interface DatePickerOptions {
  label: string;
  max?: () => string;
  onChange(value: string): void;
}

export class DatePicker {
  readonly el: HTMLElement;
  private readonly button: HTMLButtonElement;
  private readonly popup: HTMLElement;
  private readonly opts: DatePickerOptions;
  private current = '';
  // Always the 1st of a month: render() lays out the grid from its weekday.
  private month = new Date();

  constructor(opts: DatePickerOptions) {
    this.opts = opts;
    this.el = document.createElement('div');
    this.el.className = 'date-picker';
    this.el.innerHTML =
      `<button type="button" class="date-field" aria-haspopup="dialog" aria-label="${opts.label}"></button>` +
      `<div class="date-popup" role="dialog" aria-label="${opts.label}" hidden></div>`;
    this.button = this.el.querySelector('button')!;
    this.popup = this.el.querySelector('.date-popup')!;
    this.button.addEventListener('click', () => (this.popup.hidden ? this.open() : this.close()));
    this.popup.addEventListener('click', (e) => this.onClick(e));
    this.el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !this.popup.hidden) {
        e.stopPropagation();
        this.close();
        this.button.focus();
      }
    });
    document.addEventListener('pointerdown', (e) => {
      if (!this.popup.hidden && !this.el.contains(e.target as Node)) {
        this.close();
      }
    });
  }

  get value() {
    return this.current;
  }

  set value(v: string) {
    this.current = v;
    const d = parse(v);
    this.button.textContent = d
      ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
      : 'Pick a day';
    if (!this.popup.hidden) {
      this.render();
    }
  }

  private open() {
    const d = parse(this.current) ?? new Date();
    this.month = new Date(d.getFullYear(), d.getMonth(), 1);
    this.popup.hidden = false;
    this.button.setAttribute('aria-expanded', 'true');
    this.render();
    this.popup.querySelector<HTMLElement>('[aria-pressed=true], .today')?.focus();
    this.popup.scrollIntoView({ block: 'nearest' });
  }

  private close() {
    this.popup.hidden = true;
    this.button.setAttribute('aria-expanded', 'false');
  }

  private render() {
    const max = this.opts.max?.() ?? '';
    const today = isoDate(new Date());
    const { month } = this;
    // Monday on or before the 1st: getDay() counts from Sunday, so Monday-first shifts it by six.
    const start = new Date(month.getFullYear(), month.getMonth(), 1 - ((month.getDay() + 6) % 7));
    const cells: string[] = [];
    for (let k = 0; k < 42; k++) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + k);
      const iso = isoDate(d);
      const classes = [d.getMonth() !== month.getMonth() ? 'other' : '', iso === today ? 'today' : ''].filter(Boolean);
      const label = d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
      cells.push(
        `<button type="button" data-day="${iso}" class="${classes.join(' ')}" aria-label="${label}" ` +
          `aria-pressed="${iso === this.current}"${max && iso > max ? ' disabled' : ''}>${d.getDate()}</button>`,
      );
    }
    const title = month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    const next = new Date(month.getFullYear(), month.getMonth() + 1, 1);
    const disabled = (d: Date) => (max && isoDate(d) > max ? ' disabled' : '');
    const nextYear = new Date(month.getFullYear() + 1, month.getMonth(), 1);
    this.popup.innerHTML =
      `<div class="date-head">` +
      `<button type="button" class="icon-btn" data-step="-12" aria-label="Previous year">${CHEVRON('M8 4l-4 4 4 4M12 4l-4 4 4 4')}</button>` +
      `<button type="button" class="icon-btn" data-step="-1" aria-label="Previous month">${CHEVRON('M10 4l-4 4 4 4')}</button>` +
      `<strong>${title}</strong>` +
      `<button type="button" class="icon-btn" data-step="1" aria-label="Next month"${disabled(next)}>${CHEVRON('M6 4l4 4-4 4')}</button>` +
      `<button type="button" class="icon-btn" data-step="12" aria-label="Next year"${disabled(nextYear)}>${CHEVRON('M4 4l4 4-4 4M8 4l4 4-4 4')}</button>` +
      `</div><div class="date-grid">${WEEKDAYS.map((w) => `<span>${w}</span>`).join('')}${cells.join('')}</div>` +
      `<button type="button" class="btn date-today" data-day="${today}"${max && today > max ? ' disabled' : ''}>Today</button>`;
  }

  private onClick(e: Event) {
    const target = e.target as HTMLElement;
    const step = target.closest<HTMLElement>('[data-step]')?.dataset.step;
    if (step) {
      this.month = new Date(this.month.getFullYear(), this.month.getMonth() + Number(step), 1);
      this.render();
      return;
    }
    const day = target.closest<HTMLButtonElement>('[data-day]');
    if (day && !day.disabled) {
      this.value = day.dataset.day!;
      this.close();
      this.button.focus();
      this.opts.onChange(this.current);
    }
  }
}
