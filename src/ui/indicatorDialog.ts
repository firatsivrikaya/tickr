import { newId } from '../chart/drawings';
import {
  INDICATORS,
  POPULAR,
  defaultParams,
  paramsOf,
  indicatorById,
  registeredIndicators,
  withInstance,
  type IndicatorDef,
  type IndicatorInstance,
} from '../indicators/registry';
import type { IndicatorTemplate } from '../store';
import { read, write } from '../storage';
import { escapeHtml } from './html';

export interface IndicatorDialogOptions {
  get(): IndicatorInstance[];
  set(list: IndicatorInstance[]): void;
  volume: { get(): boolean; set(on: boolean): void };
  templates: {
    list(): IndicatorTemplate[];
    save(): Promise<void>;
    apply(template: IndicatorTemplate): void;
    remove(template: IndicatorTemplate): void;
  };
  scripts: {
    list(): { id: string; indicatorId: string; name: string; broken: boolean; library: boolean }[];
    create(): void;
    edit(id: string): void;
    // Copies a bundled script into My scripts, where its source can be read and edited.
    copy(indicatorId: string): void;
    // True once the community scripts are in; they load the first time the dialog opens.
    loaded(): boolean;
  };
}

const FOLD_KEY = 'tickr:indicators:on-chart-folded';


export class IndicatorDialog {
  private readonly input: HTMLInputElement;
  private readonly activeEl: HTMLElement;
  private readonly catalogEl: HTMLElement;
  // The indicators on the chart, with their inputs, folded down to a heading.
  private folded = !!read(FOLD_KEY);

  constructor(
    private readonly dialog: HTMLDialogElement,
    private readonly opts: IndicatorDialogOptions,
  ) {
    this.input = dialog.querySelector('input[type=search]')!;
    this.activeEl = dialog.querySelector('.ind-active')!;
    this.catalogEl = dialog.querySelector('.ind-catalog')!;

    this.input.addEventListener('input', () => this.renderCatalog());
    this.input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') {
        return;
      }
      const first = this.catalogEl.querySelector<HTMLElement>('[data-add]');
      if (first) {
        this.add(first.dataset.add!);
      }
    });
    this.catalogEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const edit = target.closest<HTMLElement>('[data-edit-script]');
      if (edit) {
        return this.opts.scripts.edit(edit.dataset.editScript!);
      }
      const copy = target.closest<HTMLElement>('[data-copy-script]');
      if (copy) {
        return this.opts.scripts.copy(copy.dataset.copyScript!);
      }
      if (target.closest('[data-new-script]')) {
        return this.opts.scripts.create();
      }
      const row = target.closest<HTMLElement>('[data-add]');
      if (row) {
        this.add(row.dataset.add!);
      }
    });
    this.activeEl.addEventListener('click', (e) => void this.onActiveClick(e.target as HTMLElement));
    this.activeEl.addEventListener('change', (e) => this.onParamChange(e.target as HTMLInputElement | HTMLSelectElement));
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog || (e.target as HTMLElement).closest('[data-done]')) {
        dialog.close();
      }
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

  refresh() {
    if (!this.dialog.open) {
      return;
    }
    this.renderActive();
    this.renderCatalog();
  }

  private add(id: string) {
    const def = indicatorById(id);
    if (!def) {
      return;
    }
    this.opts.set(withInstance(this.opts.get(), { uid: newId(), id, params: defaultParams(def) }));
    this.renderActive();
  }

  private async onActiveClick(target: HTMLElement) {
    if (target.closest('[data-fold]')) {
      this.folded = !this.folded;
      write(FOLD_KEY, this.folded);
      this.renderActive();
      return;
    }
    const { templates } = this.opts;
    const remove = target.closest<HTMLElement>('[data-remove]');
    const apply = target.closest<HTMLElement>('[data-template]');
    const forget = target.closest<HTMLElement>('[data-forget-template]');
    const byId = (id?: string) => templates.list().find((t) => t.id === id);
    if (remove) {
      this.opts.set(this.opts.get().filter((i) => i.uid !== remove.dataset.remove));
    } else if (apply) {
      const template = byId(apply.dataset.template);
      if (template) {
        templates.apply(template);
      }
    } else if (forget) {
      const template = byId(forget.dataset.forgetTemplate);
      if (template) {
        templates.remove(template);
      }
    } else if (target.closest('[data-save-template]')) {
      await templates.save();
    } else {
      return;
    }
    this.renderActive();
  }

  private onParamChange(el: HTMLInputElement | HTMLSelectElement) {
    if (el instanceof HTMLInputElement && el.dataset.volume !== undefined) {
      this.opts.volume.set(el.checked);
      return;
    }
    const { uid, key } = el.dataset;
    // A choice is stored as the index of the option picked, a switch as 1 or 0.
    const value = el instanceof HTMLSelectElement ? Number(el.value) : el.type === 'checkbox' ? Number(el.checked) : el.valueAsNumber;
    if (!uid || !key || !Number.isFinite(value)) {
      return;
    }
    const min = el instanceof HTMLInputElement && el.type === 'number' && el.min !== '' ? Number(el.min) : -Infinity;
    const clamped = Math.max(min, value);
    if (el instanceof HTMLInputElement && el.type === 'number') {
      el.value = String(clamped);
    }
    this.opts.set(this.opts.get().map((i) => (i.uid === uid ? { ...i, params: { ...i.params, [key]: clamped } } : i)));
    this.renderActiveLabels();
  }

  private renderActive() {
    const rows = this.opts.get().flatMap((inst) => {
      const def = indicatorById(inst.id);
      if (!def) {
        return [];
      }
      const params = paramsOf(def, inst.params);
      const inputs = def.inputs
        .map((input) => {
          const value = params[input.key];
          const attrs = `data-uid="${inst.uid}" data-key="${escapeHtml(input.key)}"`;
          const label = escapeHtml(input.label);
          if (input.toggle) {
            return `<label>${label}<input type="checkbox" ${attrs}${value ? ' checked' : ''} /></label>`;
          }
          if (input.options) {
            const options = input.options.map((o, k) => `<option value="${k}"${k === value ? ' selected' : ''}>${escapeHtml(o)}</option>`);
            return `<label>${label}<select ${attrs}>${options.join('')}</select></label>`;
          }
          return (
            `<label>${label}<input type="number" ${attrs} value="${value}" step="${input.step ?? 1}" ` +
            `min="${input.min ?? ''}" max="${input.max ?? ''}" /></label>`
          );
        })
        .join('');
      return [
        `<div class="ind-row" data-uid="${inst.uid}">` +
          `<span class="ind-name" data-label="${inst.uid}"></span>` +
          `<span class="ind-inputs">${inputs}</span>` +
          `<button class="icon-btn" data-remove="${inst.uid}" title="Remove" aria-label="Remove">×</button>` +
          '</div>',
      ];
    });
    const chevron = this.folded ? 'M6 4l4 4-4 4' : 'M4 6l4 4 4-4';
    const heading =
      `<h4><button class="ind-fold" data-fold aria-expanded="${!this.folded}">` +
      `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${chevron}" /></svg>On chart${rows.length ? ` (${rows.length})` : ''}</button></h4>`;
    if (this.folded) {
      this.activeEl.innerHTML = heading;
      return;
    }
    this.activeEl.innerHTML =
      heading +
      `<label class="ind-row ind-volume"><input type="checkbox" data-volume ${this.opts.volume.get() ? 'checked' : ''} /> Volume bars</label>` +
      (rows.length ? rows.join('') : '<p class="ind-empty">No indicators yet. Pick one below.</p>');
    this.activeEl.append(this.templatesRow(rows.length > 0));
    this.renderActiveLabels();
  }

  private templatesRow(canSave: boolean) {
    const row = document.createElement('div');
    row.className = 'ind-templates';
    row.innerHTML = '<span>Templates</span>';
    for (const t of this.opts.templates.list()) {
      const chip = document.createElement('span');
      chip.className = 'tpl';
      const apply = Object.assign(document.createElement('button'), { textContent: t.name, title: `Apply ${t.name}` });
      apply.dataset.template = t.id;
      const forget = Object.assign(document.createElement('button'), { textContent: '×', title: `Delete ${t.name}` });
      forget.dataset.forgetTemplate = t.id;
      forget.setAttribute('aria-label', `Delete template ${t.name}`);
      chip.append(apply, forget);
      row.append(chip);
    }
    const save = Object.assign(document.createElement('button'), { className: 'btn', textContent: 'Save as template…' });
    save.dataset.saveTemplate = '';
    save.disabled = !canSave;
    row.append(save);
    return row;
  }

  private renderActiveLabels() {
    for (const inst of this.opts.get()) {
      const def = indicatorById(inst.id);
      const el = this.activeEl.querySelector(`[data-label="${inst.uid}"]`);
      if (def && el) {
        el.textContent = def.label(paramsOf(def, inst.params));
      }
    }
  }

  private item(d: IndicatorDef) {
    return `<button class="ind-item" data-add="${escapeHtml(d.id)}"><span>${escapeHtml(d.name)}</span></button>`;
  }

  private community(d: IndicatorDef) {
    const name = escapeHtml(d.name);
    return (
      `<div class="ind-script"><button class="ind-item" data-add="${escapeHtml(d.id)}" title="${escapeHtml(d.about ?? '')}">` +
      `<span>${name}</span><span class="ind-author">by ${escapeHtml(d.author ?? '')}</span></button>` +
      `<button class="icon-btn" data-copy-script="${escapeHtml(d.id)}" title="Copy to My scripts to read or edit its source" ` +
      `aria-label="Copy ${name} to My scripts">` +
      '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />' +
      '<path d="M3.5 10.5h-1v-8h8v1" /></svg></button></div>'
    );
  }

  private renderCatalog() {
    const q = this.input.value.trim().toLowerCase();
    // While searching, the indicators already on the chart step aside so the results start at the top.
    this.activeEl.hidden = q !== '';
    // Bundled community scripts sit in their group with the built-ins; the user's own are listed under My scripts.
    const catalog = [...INDICATORS, ...registeredIndicators().filter((d) => d.group !== 'Scripts')];
    const matches = catalog.filter(
      (d) =>
        !q ||
        d.name.toLowerCase().includes(q) ||
        d.id.includes(q) ||
        d.label(defaultParams(d)).toLowerCase().includes(q) ||
        !!d.author?.toLowerCase().includes(q),
    );
    const sections: [string, IndicatorDef[]][] = [...new Set(matches.map((d) => d.group))].map((g) => [
      g,
      matches.filter((d) => d.group === g),
    ]);
    if (!q) {
      sections.unshift(['Popular', POPULAR.map(indicatorById).filter((d) => d !== undefined)]);
      const community = catalog.filter((d) => d.author);
      if (community.length) {
        sections.unshift(['Community scripts', community]);
      }
    }
    const loading = !q && !this.opts.scripts.loaded() ? '<h4>Community scripts</h4><p class="ind-empty">Loading…</p>' : '';
    const scripts = this.opts.scripts.list().filter((s) => !q || s.name.toLowerCase().includes(q));
    const mine =
      !q || scripts.length
        ? '<h4>My scripts</h4>' +
          scripts
            .map(
              (s) =>
                `<div class="ind-script"><button class="ind-item" data-add="${escapeHtml(s.indicatorId)}" ${s.broken || s.library ? 'disabled' : ''}>` +
                `<span>${escapeHtml(s.name)}${s.broken ? ' · needs a fix' : s.library ? ' · library' : ''}</span></button>` +
                `<button class="icon-btn" data-edit-script="${escapeHtml(s.id)}" title="Edit script" aria-label="Edit ${escapeHtml(s.name)}">` +
                '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10.5 2.5l3 3-8 8H2.5v-3z" /></svg></button></div>',
            )
            .join('') +
          (q ? '' : '<button class="ind-item ind-new" data-new-script><span>New script… (paste a Pine Script indicator)</span></button>')
        : '';
    this.catalogEl.innerHTML =
      matches.length || mine
        ? loading +
          mine +
          sections
            .map(
              ([title, defs]) =>
                `<h4>${title}</h4>` +
                defs.map((d) => (d.author ? this.community(d) : this.item(d))).join(''),
            )
            .join('')
        : '<p class="ind-empty">No matches</p>';
  }
}
