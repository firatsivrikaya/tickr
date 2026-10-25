import { shiftHue } from '../indicators/hue';
import {
  defaultParams,
  paramsOf,
  guidesOf,
  indicatorById,
  seriesOf,
  type IndicatorDef,
  type IndicatorInstance,
  type Input,
  type LevelOverride,
  type SeriesOverride,
} from '../indicators/registry';
import { supportsTimeframe } from '../indicators/timeframe';
import { intervalLabel, intervalName, type Interval } from '../data/intervals';
import { escapeHtml } from './html';

type Tab = 'inputs' | 'style';

// TradingView's colour for level lines, which the chart's theme shows them in until one is picked.
const LEVEL_COLOR = '#787b86';

const check = (attrs: string, on: boolean, label: string) =>
  `<label class="is-check"><input type="checkbox" ${attrs} ${on ? 'checked' : ''} /><span>${escapeHtml(label)}</span></label>`;

export function toHex(color: string) {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color);
  if (short) {
    return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase();
  }
  if (/^#[0-9a-f]{6}$/i.test(color)) {
    return color.toLowerCase();
  }
  const rgb = /rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(color);
  if (!rgb) {
    return '#888888';
  }
  return `#${rgb.slice(1, 4).map((v) => Number(v).toString(16).padStart(2, '0')).join('')}`;
}

export function inputField(i: Input, value: number, text?: string) {
  const label = `<span>${escapeHtml(i.label)}</span>`;
  const key = escapeHtml(i.key);
  if (i.text !== undefined) {
    const shown = escapeHtml(text ?? i.text);
    return `<label class="is-field">${label}<input type="text" data-text="${key}" value="${shown}" spellcheck="false" autocomplete="off" /></label>`;
  }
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
    // The longer timeframes an indicator on the chart could be computed on.
    private readonly timeframes: () => Interval[] = () => [],
  ) {
    this.title = dialog.querySelector('.is-title')!;
    this.body = dialog.querySelector('.is-body')!;
    this.tabs = dialog.querySelector('.is-tabs')!;

    this.tabs.addEventListener('click', (e) => {
      const tab = (e.target as HTMLElement).closest<HTMLElement>('[data-tab]')?.dataset.tab as Tab | undefined;
      if (!tab) {
        return;
      }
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
      if (e.target === dialog) {
        this.cancel();
      }
    });
  }

  get isOpen() {
    return this.dialog.open;
  }

  open(inst: IndicatorInstance, tab: Tab = 'inputs') {
    const def = indicatorById(inst.id);
    if (!def) {
      return;
    }
    this.original = structuredClone(inst);
    this.draft = structuredClone(inst);
    this.tab = this.hasInputs(def) ? tab : 'style';
    this.render();
    this.dialog.showModal();
  }

  private timeframeChoices(def: NonNullable<ReturnType<typeof indicatorById>>) {
    return supportsTimeframe(def) ? this.timeframes() : [];
  }

  private hasInputs(def: NonNullable<ReturnType<typeof indicatorById>>) {
    return def.inputs.length > 0 || this.timeframeChoices(def).length > 0;
  }

  private get def() {
    return this.draft ? indicatorById(this.draft.id) : undefined;
  }

  private onEdit(el: HTMLInputElement, committed: boolean) {
    const draft = this.draft;
    const def = this.def;
    if (!draft || !def) {
      return;
    }
    const { param, series, field } = el.dataset;
    if (el.dataset.timeframe !== undefined) {
      if (!committed) {
        return;
      }
      draft.timeframe = el.value || undefined;
    } else if (el.dataset.text !== undefined) {
      if (!committed) {
        return;
      }
      const key = el.dataset.text;
      const texts = { ...draft.texts };
      if (el.value === def.inputs.find((i) => i.key === key)?.text) {
        delete texts[key];
      } else {
        texts[key] = el.value;
      }
      draft.texts = Object.keys(texts).length ? texts : undefined;
    } else if (param !== undefined) {
      if (!committed) {
        return;
      }
      const value = el.type === 'checkbox' ? Number(el.checked) : el instanceof HTMLSelectElement ? Number(el.value) : el.valueAsNumber;
      if (!Number.isFinite(value)) {
        return;
      }
      const min = el.min === '' || el.min === undefined ? -Infinity : Number(el.min);
      draft.params = { ...draft.params, [param]: Math.max(min, value) };
    } else if (el.dataset.level !== undefined && field) {
      if (field !== 'color' && !committed) {
        return;
      }
      const k = Number(el.dataset.level);
      const value = field === 'hidden' ? !el.checked : field === 'value' ? el.valueAsNumber : el.value;
      if (field === 'value' && !Number.isFinite(value)) {
        return;
      }
      const levels: LevelOverride[] = [...(draft.levels ?? [])];
      levels[k] = { ...levels[k], [field]: value };
      draft.levels = levels;
    } else if (el.dataset.fill !== undefined) {
      if (el.type === 'checkbox' && !committed) {
        return;
      }
      const fills = { ...draft.fills };
      if (el.dataset.fill === 'gradient') {
        fills.gradientHidden = !el.checked;
      } else {
        fills.band = { ...fills.band, ...(el.type === 'checkbox' ? { hidden: !el.checked } : { color: el.value }) };
      }
      draft.fills = fills;
    } else if (series !== undefined && field) {
      if (field !== 'color' && !committed) {
        return;
      }
      const k = Number(series);
      const styles: SeriesOverride[] = [...(draft.styles ?? [])];
      const value = field === 'hidden' ? !el.checked : field === 'width' ? Number(el.value) : el.value;
      styles[k] = { ...styles[k], [field]: value };
      draft.styles = styles;
    } else {
      return;
    }
    this.apply(structuredClone(draft));
    this.title.textContent = this.titleOf(def, draft);
  }

  private titleOf(def: NonNullable<ReturnType<typeof indicatorById>>, draft: IndicatorInstance) {
    const label = def.label(paramsOf(def, draft.params));
    return draft.timeframe ? `${label} · ${intervalLabel(draft.timeframe)}` : label;
  }

  private timeframeField(def: NonNullable<ReturnType<typeof indicatorById>>, current: Interval | undefined) {
    const choices = this.timeframeChoices(def);
    if (choices.length === 0) {
      return '';
    }
    const option = (value: string, text: string) =>
      `<option value="${escapeHtml(value)}"${value === (current ?? '') ? ' selected' : ''}>${escapeHtml(text)}</option>`;
    const kept = current && !choices.includes(current) ? [current] : [];
    return (
      '<label class="is-field"><span>Timeframe</span><select data-timeframe>' +
      option('', 'Chart') +
      [...kept, ...choices].map((tf) => option(tf, intervalName(tf))).join('') +
      '</select></label>'
    );
  }

  private reset() {
    const def = this.def;
    if (!this.draft || !def) {
      return;
    }
    this.draft = {
      ...this.draft,
      params: defaultParams(def),
      styles: undefined,
      levels: undefined,
      fills: undefined,
      timeframe: undefined,
      texts: undefined,
    };
    this.apply(structuredClone(this.draft));
    this.render();
  }

  private cancel() {
    if (this.original) {
      this.apply(this.original);
    }
    this.dialog.close();
  }

  private finish() {
    this.dialog.close();
  }

  private render() {
    const draft = this.draft;
    const def = this.def;
    if (!draft || !def) {
      return;
    }
    const params = paramsOf(def, draft.params);
    this.title.textContent = this.titleOf(def, draft);
    for (const t of this.tabs.querySelectorAll<HTMLElement>('[data-tab]')) {
      t.classList.toggle('active', t.dataset.tab === this.tab);
      t.setAttribute('aria-selected', String(t.dataset.tab === this.tab));
      t.hidden = t.dataset.tab === 'inputs' && !this.hasInputs(def);
    }

    if (this.tab === 'inputs') {
      this.body.innerHTML = this.timeframeField(def, draft.timeframe) + def.inputs.map((i) => inputField(i, params[i.key], draft.texts?.[i.key])).join('');
      return;
    }

    const series = seriesOf(def, params);
    const lines = series

          .map((s, k) => {
            if (s.hidden) {
              return '';
            }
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
          .join('');
    const extras = this.levelFields(def, draft);
    this.body.innerHTML = lines || extras ? lines + extras : '<p class="ind-empty">This indicator has no adjustable lines.</p>';
  }

  // Level lines and the shading between them, as TradingView's style settings list them.
  private levelFields(def: IndicatorDef, draft: IndicatorInstance) {
    const guides = guidesOf(def, draft);
    const outer = guides.filter((g) => !g.mid).map((g) => g.value);
    const name = (value: number, mid: boolean) => {
      if (!def.zone) {
        return 'Level';
      }
      return mid ? 'Middle band' : value === Math.max(...outer) ? 'Upper band' : value === Math.min(...outer) ? 'Lower band' : 'Level';
    };
    const levels = guides
      .map((g, k) => ({ g, k }))
      .sort((a, b) => b.g.value - a.g.value)
      .map(
        ({ g, k }) =>
          '<div class="is-field is-style">' +
          check(`data-level="${k}" data-field="hidden"`, !g.hidden, name(g.value, g.mid)) +
          `<input type="color" data-level="${k}" data-field="color" value="${toHex(g.color ?? LEVEL_COLOR)}" />` +
          `<input type="number" data-level="${k}" data-field="value" value="${g.value}" step="any" />` +
          '</div>',
      )
      .join('');
    if (!def.zone) {
      return levels;
    }
    const band = draft.fills?.band;
    return (
      levels +
      '<div class="is-field is-style">' +
      check('data-fill="band"', !band?.hidden, 'Background') +
      `<input type="color" data-fill="band" value="${toHex(band?.color ?? def.zone.band)}" /><span></span></div>` +
      (def.zone.gradient
        ? `<div class="is-field is-style">${check('data-fill="gradient"', !draft.fills?.gradientHidden, 'Overbought and oversold fills')}<span></span><span></span></div>`
        : '')
    );
  }
}
