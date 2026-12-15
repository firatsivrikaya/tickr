import { defaultParams, indicatorById, type IndicatorDef, type Params } from '../indicators/registry';
import { intervalLabel, type Interval } from '../data/intervals';
import { escapeHtml } from './html';
import { inputField } from './indicatorSettings';
import { describeRule, isScriptRule, OPS, plotsOf, readRule, ruleIndicators, ruleScripts, signalOf, signalRule, signalsOf, type Operand, type RuleOp, type ScreenRule } from '../indicators/rules';

const ALERT_INTERVALS: Interval[] = ['5m', '15m', '30m', '1h', '4h', '1d', '1w'];

const operandKey = (o: Operand) => (o.kind === 'plot' ? `plot:${o.plot}` : o.kind);

function parseOperand(key: string, value: number): Operand {
  if (key === 'price') {
    return { kind: 'price' };
  }
  if (key === 'value') {
    return { kind: 'value', value };
  }
  return { kind: 'plot', plot: Number(key.slice(5)) };
}

function starter(def: IndicatorDef): ScreenRule {
  const params = defaultParams(def);
  const [signal] = signalsOf(def);
  if (signal) {
    return signalRule(def.id, params, signal.index);
  }
  const first: Operand = { kind: 'plot', plot: plotsOf(def, params)[0].index };
  if (def.overlay) {
    return { id: def.id, params, left: { kind: 'price' }, op: 'above', right: first };
  }
  const mid = def.range ? (def.range[0] + def.range[1]) / 2 : 0;
  return { id: def.id, params, left: first, op: 'above', right: { kind: 'value', value: mid } };
}

export class RuleEditor {
  private readonly dialog: HTMLDialogElement;
  private draft: ScreenRule = starter(ruleIndicators()[0]);
  private resolve: ((rule: ScreenRule | null) => void) | null = null;
  private interval: Interval = '1d';

  constructor() {
    this.dialog = Object.assign(document.createElement('dialog'), { className: 'search is-dialog rule-dialog' });
    this.dialog.setAttribute('aria-labelledby', 'rule-dialog-title');
    this.dialog.innerHTML =
      '<h3 class="is-title" id="rule-dialog-title"></h3>' +
      '<div class="is-body">' +
      `<label class="is-field"><span>Indicator</span><select data-field="id"></select></label>` +
      '<div class="rule-inputs"></div>' +
      '<label class="is-field"><span>Line</span><select data-field="left"></select></label>' +
      `<label class="is-field"><span>Condition</span><select data-field="op">${OPS.map(([op, label]) => `<option value="${op}">${label}</option>`).join('')}</select></label>` +
      '<label class="is-field"><span>Compared with</span><select data-field="right"></select></label>' +
      '<label class="is-field" data-value-row><span>Value</span><input type="number" step="any" data-field="value" /></label>' +
      `<label class="is-field" data-interval-row hidden><span>Timeframe</span><select data-field="interval">${ALERT_INTERVALS.map((iv) => `<option value="${iv}">${intervalLabel(iv)}</option>`).join('')}</select></label>` +
      '<p class="rule-preview" aria-live="polite"></p>' +
      '</div>' +
      '<footer class="is-footer"><span class="spacer"></span><button class="btn" data-act="cancel">Cancel</button>' +
      '<button class="btn primary" data-act="ok"></button></footer>';
    document.body.append(this.dialog);
    this.dialog.addEventListener('change', (e) => this.onChange(e.target as HTMLInputElement | HTMLSelectElement));
    this.dialog.addEventListener('input', (e) => {
      const el = e.target as HTMLInputElement;
      if (el.dataset.field === 'value') {
        this.onChange(el);
      }
    });
    this.dialog.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
      if (act) {
        this.finish(act === 'ok' ? this.draft : null);
      }
    });
    this.dialog.addEventListener('close', () => this.finish(null));
  }

  get isOpen() {
    return this.dialog.open;
  }

  private listIndicators(scripts: IndicatorDef[]) {
    const groups = new Map<string, IndicatorDef[]>();
    const add = (group: string, d: IndicatorDef) => groups.set(group, [...(groups.get(group) ?? []), d]);
    for (const d of scripts) {
      add(d.author ? 'Community scripts' : 'My scripts', d);
    }
    for (const d of ruleIndicators()) {
      add(d.group, d);
    }
    const select = this.dialog.querySelector<HTMLSelectElement>('[data-field=id]')!;
    select.innerHTML = [...groups]
      .sort(([a], [b]) => Number(b === 'My scripts') - Number(a === 'My scripts') || Number(a === 'Community scripts') - Number(b === 'Community scripts'))
      .map(([g, defs]) => `<optgroup label="${escapeHtml(g)}">${defs.map((d) => `<option value="${d.id}">${escapeHtml(d.name)}</option>`).join('')}</optgroup>`)
      .join('');
    select.value = this.draft.id;
  }

  // The scripts join the list as soon as they have compiled; the built-in indicators don't wait for them.
  editWithScripts(rule: ScreenRule | null, loaded: Promise<void>) {
    const editing = this.edit(rule);
    this.listIndicators(ruleScripts());
    void loaded.then(() => {
      if (this.resolve) {
        this.listIndicators(ruleScripts());
      }
    });
    return editing;
  }

  edit(rule: ScreenRule | null, labels = { title: rule ? 'Edit rule' : 'New rule', ok: rule ? 'Save' : 'Add rule' }): Promise<ScreenRule | null> {
    this.finish(null);
    this.draft = rule ? structuredClone(rule) : starter(indicatorById('rsi') ?? ruleIndicators()[0]);
    this.dialog.querySelector('h3')!.textContent = labels.title;
    this.dialog.querySelector('[data-act=ok]')!.textContent = labels.ok;
    this.dialog.querySelector<HTMLElement>('[data-interval-row]')!.hidden = true;
    this.listIndicators([]);
    this.render(true);
    this.dialog.showModal();
    return new Promise((resolve) => (this.resolve = resolve));
  }

  async editAlert(rule: ScreenRule | null, interval: Interval, list: string) {
    const editing = this.edit(rule, { title: `${rule ? 'Edit alert' : 'Alert'} on ${list}`, ok: rule ? 'Save' : 'Create alert' });
    this.interval = interval;
    const row = this.dialog.querySelector<HTMLElement>('[data-interval-row]')!;
    row.hidden = false;
    row.querySelector('select')!.value = interval;
    const result = await editing;
    return result && { rule: result, interval: this.interval };
  }

  private finish(rule: ScreenRule | null) {
    const resolve = this.resolve;
    this.resolve = null;
    if (this.dialog.open) {
      this.dialog.close();
    }
    resolve?.(rule && readRule(rule, isScriptRule(rule) ? ruleScripts() : undefined));
  }

  private onChange(el: HTMLInputElement | HTMLSelectElement) {
    const d = this.draft;
    const field = el.dataset.field;
    if (field === 'interval') {
      this.interval = el.value as Interval;
      return;
    }
    if (field === 'id') {
      this.draft = starter(indicatorById(el.value)!);
      return this.render(true);
    }
    if (el.dataset.param !== undefined) {
      const def = indicatorById(d.id)!;
      const input = def.inputs.find((i) => i.key === el.dataset.param)!;
      const value = el instanceof HTMLInputElement && el.type === 'checkbox' ? Number(el.checked) : Number(el.value);
      if (!Number.isFinite(value)) {
        return;
      }
      d.params = { ...d.params, [input.key]: Math.min(input.max ?? Infinity, Math.max(input.min ?? -Infinity, value)) } as Params;
      const plots = plotsOf(def, d.params).map((p) => p.index);
      for (const side of ['left', 'right'] as const) {
        const o = d[side];
        if (o.kind === 'plot' && !plots.includes(o.plot) && !signalOf(d)) {
          d[side] = { kind: 'plot', plot: plots[0] };
        }
      }
      return this.render(false);
    }
    const value = Number(this.dialog.querySelector<HTMLInputElement>('[data-field=value]')!.value) || 0;
    if (field === 'op') {
      d.op = el.value as RuleOp;
    } else if (field === 'left') {
      const wasSignal = !!signalOf(d);
      d.left = parseOperand(el.value, 0);
      if (signalOf(d)) {
        this.draft = signalRule(d.id, d.params, Number(el.value.slice(5)));
      } else if (wasSignal) {
        d.right = { kind: 'price' };
      }
    } else if (field === 'right' || field === 'value') {
      d.right = parseOperand(field === 'value' ? 'value' : el.value, value);
    }
    if (operandKey(d.left) === operandKey(d.right)) {
      const def = indicatorById(d.id)!;
      const other = plotsOf(def, d.params).find((p) => d.left.kind !== 'plot' || p.index !== d.left.plot);
      d.right = d.left.kind === 'price' && other ? { kind: 'plot', plot: other.index } : { kind: 'price' };
    }
    this.render(false);
  }

  private render(all: boolean) {
    const d = this.draft;
    const def = indicatorById(d.id)!;
    const q = <T extends HTMLElement>(s: string) => this.dialog.querySelector<T>(s)!;
    if (all) {
      q<HTMLSelectElement>('[data-field=id]').value = d.id;
      q('.rule-inputs').innerHTML = def.inputs.filter((i) => i.key !== 'shift' && i.text === undefined && !i.style && !i.color).map((i) => inputField(i, d.params[i.key])).join('');
    }
    const plots = plotsOf(def, d.params);
    const choice = (key: string, label: string, on: string) => `<option value="${key}"${key === on ? ' selected' : ''}>${escapeHtml(label)}</option>`;
    const lines = plots.map((p) => [`plot:${p.index}`, plots.length === 1 ? def.label(d.params) : p.label] as const);
    const left = operandKey(d.left);
    const right = operandKey(d.right);
    const signals = signalsOf(def).map((s) => [`plot:${s.index}`, `Signal: ${s.label}`] as const);
    q('[data-field=left]').innerHTML = [...signals, ...lines, ['price', 'Price'] as const].map(([k, l]) => choice(k, l, left)).join('');
    q('[data-field=right]').innerHTML = [['value', 'A value'] as const, ['price', 'Price'] as const, ...lines]
      .filter(([k]) => k !== left)
      .map(([k, l]) => choice(k, l, right))
      .join('');
    q<HTMLSelectElement>('[data-field=op]').value = d.op;
    const signal = !!signalOf(d);
    for (const field of ['op', 'right']) {
      q(`[data-field=${field}]`).closest<HTMLElement>('label')!.hidden = signal;
    }
    const valueRow = q('[data-value-row]');
    valueRow.hidden = signal || d.right.kind !== 'value';
    const valueInput = q<HTMLInputElement>('[data-field=value]');
    if (d.right.kind === 'value' && document.activeElement !== valueInput) {
      valueInput.value = String(d.right.value);
    }
    q('.rule-preview').textContent = describeRule(d);
  }
}
