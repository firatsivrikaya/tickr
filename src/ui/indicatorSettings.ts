import { shiftHue } from '../indicators/hue';
import { defaultParams, indicatorById, seriesOf, type IndicatorInstance, type Input, type SeriesOverride } from '../indicators/registry';
import { escapeHtml } from './html';

type Tab = 'inputs' | 'style';

export function toHex(color: string) {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase();
  if (/^#[0-9a-f]{6}$/i.test(color)) return color.toLowerCase();
  const rgb = /rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(color);
  if (!rgb) return '#888888';
  return `#${rgb.slice(1, 4).map((v) => Number(v).toString(16).padStart(2, '0')).join('')}`;
}

function inputField(i: Input, value: number) {
  const label = `<span>${escapeHtml(i.label)}</span>`;
  const key = escapeHtml(i.key);
  if (i.toggle) {
    return `<label class="is-field is-toggle">${label}<input type="checkbox" data-param="${key}"${value ? ' checked' : ''} /></label>`;
  }
  if (i.options) {
    const options = i.options.map((o, k) => `<option value="${k}"${k === value ? ' selected' : ''}>${escapeHtml(o)}</option>`);
    return `<label class="is-field">${label}<select data-param="${key}">${options.join('')}</select></label>`;
  }
  return (
    `<label class="is-field">${label}<input type="number" data-param="${key}" value="${value}" ` +
    `step="${i.step ?? 1}" min="${i.min ?? ''}" max="${i.max ?? ''}" /></label>`
  );
}

export class IndicatorSettings {
  private readonly title: HTMLElement;
  private readonly body: HTMLElement;
  private readonly tabs: HTMLElement;
  private original: IndicatorInstance | null = null;
  private draft: IndicatorInstance | null = null;
  private tab: Tab = 'inputs';

  constructor(
    private readonly dialog: HTMLDialogElement,
    private readonly apply: (inst: IndicatorInstance) => void,
  ) {
    this.title = dialog.querySelector('.is-title')!;
    this.body = dialog.querySelector('.is-body')!;
    this.tabs = dialog.querySelector('.is-tabs')!;

    this.tabs.addEventListener('click', (e) => {
      const tab = (e.target as HTMLElement).closest<HTMLElement>('[data-tab]')?.dataset.tab as Tab | undefined;
      if (!tab) return;
      this.tab = tab;
      this.render();
    });
    this.body.addEventListener('input', (e) => this.onEdit(e.target as HTMLInputElement, false));
    this.body.addEventListener('change', (e) => this.onEdit(e.target as HTMLInputElement, true));
    dialog.querySelector('[data-act=defaults]')!.addEventListener('click', () => this.reset());
    dialog.querySelector('[data-act=cancel]')!.addEventListener('click', () => this.cancel());
    dialog.querySelector('[data-act=ok]')!.addEventListener('click', () => this.finish());
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.cancel();
    });
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog) this.cancel();
    });
  }

  get isOpen() {
    return this.dialog.open;
  }

  open(inst: IndicatorInstance, tab: Tab = 'inputs') {
    const def = indicatorById(inst.id);
    if (!def) return;
    this.original = structuredClone(inst);
    this.draft = structuredClone(inst);
    this.tab = def.inputs.length ? tab : 'style';
    this.render();
    this.dialog.showModal();
  }

  private get def() {
    return this.draft ? indicatorById(this.draft.id) : undefined;
  }

  private onEdit(el: HTMLInputElement, committed: boolean) {
    const draft = this.draft;
    const def = this.def;
    if (!draft || !def) return;
    const { param, series, field } = el.dataset;
    if (param !== undefined) {
      if (!committed) return;
      const value = el.type === 'checkbox' ? Number(el.checked) : el instanceof HTMLSelectElement ? Number(el.value) : el.valueAsNumber;
      if (!Number.isFinite(value)) return;
      const min = el.min === '' || el.min === undefined ? -Infinity : Number(el.min);
      draft.params = { ...draft.params, [param]: Math.max(min, value) };
    } else if (series !== undefined && field) {
      if (field !== 'color' && !committed) return;
      const k = Number(series);
      const styles: SeriesOverride[] = [...(draft.styles ?? [])];
      const value = field === 'hidden' ? !el.checked : field === 'width' ? Number(el.value) : el.value;
      styles[k] = { ...styles[k], [field]: value };
      draft.styles = styles;
    } else {
      return;
    }
    this.apply(structuredClone(draft));
    this.title.textContent = def.label({ ...defaultParams(def), ...draft.params });
  }

  private reset() {
    const def = this.def;
    if (!this.draft || !def) return;
    this.draft = { ...this.draft, params: defaultParams(def), styles: undefined };
    this.apply(structuredClone(this.draft));
    this.render();
  }

  private cancel() {
    if (this.original) this.apply(this.original);
    this.dialog.close();
  }

  private finish() {
    this.dialog.close();
  }

  private render() {
    const draft = this.draft;
    const def = this.def;
    if (!draft || !def) return;
    const params = { ...defaultParams(def), ...draft.params };
    this.title.textContent = def.label(params);
    for (const t of this.tabs.querySelectorAll<HTMLElement>('[data-tab]')) {
      t.classList.toggle('active', t.dataset.tab === this.tab);
      t.setAttribute('aria-selected', String(t.dataset.tab === this.tab));
      t.hidden = t.dataset.tab === 'inputs' && def.inputs.length === 0;
    }

    if (this.tab === 'inputs') {
      this.body.innerHTML = def.inputs.map((i) => inputField(i, params[i.key])).join('');
      return;
    }

    const series = seriesOf(def, params);
    const shown = series.some((s) => !s.hidden);
    this.body.innerHTML = shown
      ? series
          .map((s, k) => {
            if (s.hidden) return '';
            const o = draft.styles?.[k];
            const width = o?.width ?? 1.5;
            const widths = [1, 1.5, 2, 3, 4]
              .map((w) => `<option value="${w}" ${w === width ? 'selected' : ''}>${w}px</option>`)
              .join('');
            return (
              `<div class="is-field is-style"><label class="is-check"><input type="checkbox" data-series="${k}" data-field="hidden" ` +
              `${o?.hidden ? '' : 'checked'} /><span>${escapeHtml(s.label)}</span></label>` +
              `<input type="color" data-series="${k}" data-field="color" value="${toHex(o?.color ?? (draft.hue ? shiftHue(s.color, draft.hue) : s.color))}" />` +
              (s.style && s.style !== 'line' ? '<span></span>' : `<select data-series="${k}" data-field="width">${widths}</select>`) +
              '</div>'
            );
          })
          .join('')
      : '<p class="ind-empty">This indicator has no adjustable lines.</p>';
  }
}
