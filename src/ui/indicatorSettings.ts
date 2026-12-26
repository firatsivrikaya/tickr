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
  TICKR,
} from '../indicators/registry';
import { supportsTimeframe } from '../indicators/timeframe';
import { intervalName, type Interval } from '../data/intervals';
import { instanceLabel } from '../indicators/sources';
import { escapeHtml } from './html';
import { sourceOptions, withSource } from './sourceInput';

type Tab = 'inputs' | 'style';

const LEVEL_COLOR = '#787b86';

const check = (attrs: string, on: boolean, label: string) =>
  `<label class="is-check"><input type="checkbox" ${attrs} ${on ? 'checked' : ''} /><span>${escapeHtml(label)}</span></label>`;

export function toHex(color: string) {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color);
  if (short) {
    return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase();
  }
  if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color)) {
    return color.slice(0, 7).toLowerCase();
  }
  const rgb = /rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(color);
  if (!rgb) {
    return '#888888';
  }
  return `#${rgb.slice(1, 4).map((v) => Number(v).toString(16).padStart(2, '0')).join('')}`;
}

const WIDTHS = [1, 1.5, 2, 3, 4];

const colorHex = (n: number) => `#${(n < 0 ? 0 : Math.floor(n / 256)).toString(16).padStart(6, '0')}`;
const colorOpacity = (n: number) => (n < 0 ? 0 : Math.round(((n % 256) / 255) * 100));
const colorNumber = (hex: string, opacity: number) => parseInt(hex.slice(1), 16) * 256 + Math.round((Math.max(0, Math.min(100, opacity)) / 100) * 255);

function control(i: Input, value: number, text?: string, choices?: Choices) {
  const key = escapeHtml(i.key);
  if (i.source && choices) {
    return `<select data-source="${key}">${choices(i)}</select>`;
  }
  if (i.text !== undefined) {
    return `<input type="text" data-text="${key}" value="${escapeHtml(text ?? i.text)}" spellcheck="false" autocomplete="off" />`;
  }
  if (i.color) {
    return (
      `<span class="is-color"><input type="color" data-color="${key}" aria-label="${escapeHtml(i.label)} color" value="${colorHex(value)}" />` +
      `<input type="number" data-color="${key}" value="${colorOpacity(value)}" min="0" max="100" step="1" aria-label="Opacity" title="Opacity, %" /></span>`
    );
  }
  if (i.options) {
    const options = i.options.map((o, k) => `<option value="${k}"${k === value ? ' selected' : ''}>${escapeHtml(o)}</option>`);
    return `<select data-param="${key}">${options.join('')}</select>`;
  }
  return `<input type="number" data-param="${key}" value="${value}" step="${i.step ?? 1}" min="${i.min ?? ''}" max="${i.max ?? ''}" />`;
}

function labelled(cls: string, i: Input, value: number, text?: string, choices?: Choices) {
  if (i.toggle) {
    return check(`data-param="${escapeHtml(i.key)}"`, value !== 0, i.label);
  }
  return `<label class="${cls}">${i.label ? `<span>${escapeHtml(i.label)}</span>` : ''}${control(i, value, text, choices)}</label>`;
}

export const inputField = (i: Input, value: number, text?: string) => labelled('is-field', i, value, text);

export interface InputSection {
  group: string;
  rows: Input[][];
}

export function inputSections(inputs: Input[]): InputSection[] {
  const sections: InputSection[] = [];
  const named = new Map<string, InputSection>();
  const inline = new Map<string, Input[]>();
  for (const i of inputs) {
    const group = i.group ?? '';
    let section = group ? named.get(group) : sections[sections.length - 1];
    if (!section || section.group !== group) {
      section = { group, rows: [] };
      sections.push(section);
      if (group) {
        named.set(group, section);
      }
    }
    const id = i.inline === undefined ? undefined : `${sections.indexOf(section)}:${i.inline}`;
    const row = id === undefined ? undefined : inline.get(id);
    if (row) {
      row.push(i);
      continue;
    }
    const fresh = [i];
    section.rows.push(fresh);
    if (id !== undefined) {
      inline.set(id, fresh);
    }
  }
  return sections;
}

const tipOf = (row: Input[]) => row.reduce<string | undefined>((tip, i) => i.tooltip ?? tip, undefined);

type Choices = (i: Input) => string;

export function inputsHtml(inputs: Input[], params: Record<string, number>, texts?: Record<string, string>, choices?: Choices) {
  const tips = inputs.some((i) => i.tooltip);
  const field = (cls: string, i: Input) => labelled(cls, i, params[i.key], texts?.[i.key], choices);
  return inputSections(inputs)
    .map((section) => {
      const rows = section.rows.map((row) => {
        const body = row.length === 1 && row[0].inline === undefined ? field('is-field', row[0]) : `<div class="is-inline">${row.map((i) => field('is-cell', i)).join('')}</div>`;
        if (!tips) {
          return body;
        }
        const tip = tipOf(row);
        const mark = tip ? `<button type="button" class="is-tip" aria-label="Help" data-tip="${escapeHtml(tip)}">?</button>` : '';
        return `<div class="is-row">${body}${mark}</div>`;
      });
      return (section.group ? `<h4 class="is-group">${escapeHtml(section.group)}</h4>` : '') + rows.join('');
    })
    .join('');
}

export function originOf(def: IndicatorDef) {
  if (def.author === TICKR) {
    return def.about ?? '';
  }
  if (def.author) {
    return `By ${def.author}`;
  }
  return def.id.startsWith('script:') ? 'Your script' : 'Built into tickr';
}

export class IndicatorSettings {
  private readonly title: HTMLElement;
  private readonly origin: HTMLElement;
  private readonly body: HTMLElement;
  private readonly tabs: HTMLElement;
  private readonly tip: HTMLElement;
  private tipMark: HTMLElement | null = null;
  private original: IndicatorInstance | null = null;
  private draft: IndicatorInstance | null = null;
  private tab: Tab = 'inputs';

  constructor(
    private readonly dialog: HTMLDialogElement,
    private readonly apply: (inst: IndicatorInstance) => void,
    private readonly timeframes: () => Interval[] = () => [],
    private readonly onChart: () => IndicatorInstance[] = () => [],
  ) {
    this.title = dialog.querySelector('.is-title')!;
    this.origin = dialog.querySelector('.is-origin')!;
    this.body = dialog.querySelector('.is-body')!;
    this.tabs = dialog.querySelector('.is-tabs')!;
    this.tip = dialog.querySelector('.is-tipbox')!;

    this.tabs.addEventListener('click', (e) => {
      const tab = (e.target as HTMLElement).closest<HTMLElement>('[data-tab]')?.dataset.tab as Tab | undefined;
      if (!tab) {
        return;
      }
      this.tab = tab;
      this.render();
    });
    this.body.addEventListener('pointerover', (e) => this.showTip(e.target));
    this.body.addEventListener('pointerout', () => this.showTip(null));
    this.body.addEventListener('focusin', (e) => this.showTip(e.target));
    this.body.addEventListener('focusout', () => this.showTip(null));
    this.body.addEventListener('scroll', () => this.placeTip());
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
      this.showTip(e.target);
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
    this.origin.textContent = originOf(def);
    this.render();
    this.dialog.showModal();
  }

  private showTip(target: EventTarget | null) {
    this.tipMark = target instanceof Element ? target.closest<HTMLElement>('.is-tip') : null;
    this.placeTip();
  }

  private placeTip() {
    const mark = this.tipMark;
    const view = this.body.getBoundingClientRect();
    const at = mark?.getBoundingClientRect();
    this.tip.hidden = !mark || !at || at.bottom < view.top || at.top > view.bottom;
    if (!mark || !at || this.tip.hidden) {
      return;
    }
    this.tip.textContent = mark.dataset.tip ?? '';
    const box = this.dialog.getBoundingClientRect();
    const below = at.bottom + 6 - box.top;
    const fits = below + this.tip.offsetHeight <= box.height;
    this.tip.style.top = `${fits ? below : Math.max(0, at.top - 6 - box.top - this.tip.offsetHeight)}px`;
  }

  private timeframeChoices(def: NonNullable<ReturnType<typeof indicatorById>>) {
    return supportsTimeframe(def) ? this.timeframes() : [];
  }

  private hasInputs(def: NonNullable<ReturnType<typeof indicatorById>>) {
    return def.inputs.some((i) => !i.style) || this.timeframeChoices(def).length > 0;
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
    } else if (el.dataset.color !== undefined) {
      if (!committed) {
        return;
      }
      const [hex, opacity] = el.parentElement!.querySelectorAll('input');
      if (!Number.isFinite(opacity.valueAsNumber)) {
        return;
      }
      if (el === hex && (paramsOf(def, draft.params)[el.dataset.color] ?? -1) < 0) {
        opacity.value = '100';
      }
      draft.params = { ...draft.params, [el.dataset.color]: colorNumber(hex.value, opacity.valueAsNumber) };
    } else if (el.dataset.source !== undefined) {
      if (!committed) {
        return;
      }
      this.draft = withSource(draft, el.dataset.source, el.value);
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
    this.apply(structuredClone(this.draft!));
    this.title.textContent = instanceLabel(this.onChart(), this.draft!);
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
      sources: undefined,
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
    this.title.textContent = instanceLabel(this.onChart(), draft);
    this.showTip(null);
    for (const t of this.tabs.querySelectorAll<HTMLElement>('[data-tab]')) {
      t.classList.toggle('active', t.dataset.tab === this.tab);
      t.setAttribute('aria-selected', String(t.dataset.tab === this.tab));
      t.hidden = t.dataset.tab === 'inputs' && !this.hasInputs(def);
    }

    if (this.tab === 'inputs') {
      const inputs = def.inputs.filter((i) => !i.style);
      this.body.innerHTML = this.timeframeField(def, draft.timeframe) + inputsHtml(inputs, params, draft.texts, (i) => sourceOptions(i, params[i.key], draft, this.onChart()));
      this.body.classList.toggle('has-tips', inputs.some((i) => i.tooltip));
      return;
    }
    this.body.classList.remove('has-tips');

    const series = seriesOf(def, params);
    const lines = series

          .map((s, k) => {
            if (s.hidden) {
              return '';
            }
            const o = draft.styles?.[k];
            const width = o?.width ?? s.width ?? 1.5;
            const widths = (WIDTHS.includes(width) ? WIDTHS : [...WIDTHS, width].sort((a, b) => a - b))
              .map((w) => `<option value="${w}" ${w === width ? 'selected' : ''}>${w}px</option>`)
              .join('');
            return (
              `<div class="is-field is-style"><label class="is-check"><input type="checkbox" data-series="${k}" data-field="hidden" ` +
              `${o?.hidden ? '' : 'checked'} /><span>${escapeHtml(s.label)}</span></label>` +
              `<input type="color" data-series="${k}" data-field="color" aria-label="${escapeHtml(s.label)} color" value="${toHex(o?.color ?? (draft.hue ? shiftHue(s.color, draft.hue) : s.color))}" />` +
              (s.style && s.style !== 'line' ? '<span></span>' : `<select data-series="${k}" data-field="width" aria-label="${escapeHtml(s.label)} width">${widths}</select>`) +
              '</div>'
            );
          })
          .join('');
    const toggles = def.inputs
      .filter((i) => i.style)
      .map((i) => `<div class="is-field is-style">${check(`data-param="${escapeHtml(i.key)}"`, params[i.key] !== 0, i.label)}<span></span><span></span></div>`)
      .join('');
    const extras = toggles + this.levelFields(def, draft);
    this.body.innerHTML = lines || extras ? lines + extras : '<p class="ind-empty">This indicator has no adjustable lines.</p>';
  }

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
          `<input type="color" data-level="${k}" data-field="color" aria-label="${escapeHtml(name(g.value, g.mid))} color" value="${toHex(g.color ?? LEVEL_COLOR)}" />` +
          `<input type="number" data-level="${k}" data-field="value" aria-label="${escapeHtml(name(g.value, g.mid))} level" value="${g.value}" step="any" />` +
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
      `<input type="color" data-fill="band" aria-label="Background color" value="${toHex(band?.color ?? def.zone.band)}" /><span></span></div>` +
      (def.zone.gradient
        ? `<div class="is-field is-style">${check('data-fill="gradient"', !draft.fills?.gradientHidden, 'Overbought and oversold fills')}<span></span><span></span></div>`
        : '')
    );
  }
}
