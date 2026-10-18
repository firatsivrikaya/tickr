import { newId } from '../chart/drawings';
import { INDICATORS, defaultParams, indicatorById, type IndicatorInstance } from '../indicators/registry';

export interface IndicatorDialogOptions {
  get(): IndicatorInstance[];
  set(list: IndicatorInstance[]): void;
  volume: { get(): boolean; set(on: boolean): void };
}

export class IndicatorDialog {
  private readonly input: HTMLInputElement;
  private readonly activeEl: HTMLElement;
  private readonly catalogEl: HTMLElement;

  constructor(
    private readonly dialog: HTMLDialogElement,
    private readonly opts: IndicatorDialogOptions,
  ) {
    this.input = dialog.querySelector('input[type=search]')!;
    this.activeEl = dialog.querySelector('.ind-active')!;
    this.catalogEl = dialog.querySelector('.ind-catalog')!;

    this.input.addEventListener('input', () => this.renderCatalog());
    this.input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const first = this.catalogEl.querySelector<HTMLElement>('[data-add]');
      if (first) this.add(first.dataset.add!);
    });
    this.catalogEl.addEventListener('click', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('[data-add]');
      if (row) this.add(row.dataset.add!);
    });
    this.activeEl.addEventListener('click', (e) => {
      const remove = (e.target as HTMLElement).closest<HTMLElement>('[data-remove]');
      if (!remove) return;
      this.opts.set(this.opts.get().filter((i) => i.uid !== remove.dataset.remove));
      this.renderActive();
    });
    this.activeEl.addEventListener('change', (e) => this.onParamChange(e.target as HTMLInputElement));
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) dialog.close();
    });
  }

  open() {
    this.input.value = '';
    this.renderActive();
    this.renderCatalog();
    this.dialog.showModal();
    this.input.focus();
  }

  get isOpen() {
    return this.dialog.open;
  }

  private add(id: string) {
    const def = indicatorById(id);
    if (!def) return;
    this.opts.set([...this.opts.get(), { uid: newId(), id, params: defaultParams(def) }]);
    this.renderActive();
  }

  private onParamChange(el: HTMLInputElement) {
    if (el.dataset.volume !== undefined) {
      this.opts.volume.set(el.checked);
      return;
    }
    const { uid, key } = el.dataset;
    const value = el.valueAsNumber;
    if (!uid || !key || !Number.isFinite(value)) return;
    const min = Number(el.min);
    const clamped = el.min !== '' && value < min ? min : value;
    el.value = String(clamped);
    this.opts.set(this.opts.get().map((i) => (i.uid === uid ? { ...i, params: { ...i.params, [key]: clamped } } : i)));
    this.renderActiveLabels();
  }

  private renderActive() {
    const rows = this.opts.get().flatMap((inst) => {
      const def = indicatorById(inst.id);
      if (!def) return [];
      const params = { ...defaultParams(def), ...inst.params };
      const inputs = def.inputs
        .map(
          (input) =>
            `<label>${input.label}<input type="number" data-uid="${inst.uid}" data-key="${input.key}" ` +
            `value="${params[input.key]}" step="${input.step ?? 1}" min="${input.min ?? ''}" max="${input.max ?? ''}" /></label>`,
        )
        .join('');
      return [
        `<div class="ind-row" data-uid="${inst.uid}">` +
          `<span class="ind-name" data-label="${inst.uid}"></span>` +
          `<span class="ind-inputs">${inputs}</span>` +
          `<button class="icon-btn" data-remove="${inst.uid}" title="Remove" aria-label="Remove">×</button>` +
          '</div>',
      ];
    });
    this.activeEl.innerHTML =
      `<label class="ind-row ind-volume"><input type="checkbox" data-volume ${this.opts.volume.get() ? 'checked' : ''} /> Volume bars</label>` +
      (rows.length ? rows.join('') : '<p class="ind-empty">No indicators yet. Pick one below.</p>');
    this.renderActiveLabels();
  }

  private renderActiveLabels() {
    for (const inst of this.opts.get()) {
      const def = indicatorById(inst.id);
      const el = this.activeEl.querySelector(`[data-label="${inst.uid}"]`);
      if (def && el) el.textContent = def.label({ ...defaultParams(def), ...inst.params });
    }
  }

  private renderCatalog() {
    const q = this.input.value.trim().toLowerCase();
    const matches = INDICATORS.filter(
      (d) => !q || d.name.toLowerCase().includes(q) || d.id.includes(q) || d.label(defaultParams(d)).toLowerCase().includes(q),
    );
    const groups = [...new Set(matches.map((d) => d.group))];
    this.catalogEl.innerHTML = matches.length
      ? groups
          .map(
            (g) =>
              `<h4>${g}</h4>` +
              matches
                .filter((d) => d.group === g)
                .map(
                  (d) =>
                    `<button class="ind-item" data-add="${d.id}"><span>${d.name}</span>` +
                    (d.usage
                      ? `<small title="Public TradingView scripts using this concept, out of 977 (TA 101)">${d.usage}</small>`
                      : '') +
                    '</button>',
                )
                .join(''),
          )
          .join('')
      : '<p class="ind-empty">No matches</p>';
  }
}
