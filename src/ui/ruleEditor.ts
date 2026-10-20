import { defaultParams, indicatorById, type IndicatorDef, type Params } from '../indicators/registry';
import { escapeHtml } from './html';
import { inputField } from './indicatorSettings';
import { describeRule, OPS, plotsOf, readRule, ruleIndicators, type Operand, type RuleOp, type ScreenRule } from './screenerRules';

const operandKey = (o: Operand) => (o.kind === 'plot' ? `plot:${o.plot}` : o.kind);

function parseOperand(key: string, value: number): Operand {
  if (key === 'price') return { kind: 'price' };
  if (key === 'value') return { kind: 'value', value };
  return { kind: 'plot', plot: Number(key.slice(5)) };
}

// A sensible first rule for an indicator: price against the line for those drawn on the price, otherwise the first
// line against the middle of its range, or zero.
function starter(def: IndicatorDef): ScreenRule {
  const params = defaultParams(def);
  const first: Operand = { kind: 'plot', plot: plotsOf(def, params)[0].index };
  if (def.overlay) return { id: def.id, params, left: { kind: 'price' }, op: 'above', right: first };
  const mid = def.range ? (def.range[0] + def.range[1]) / 2 : 0;
  return { id: def.id, params, left: first, op: 'above', right: { kind: 'value', value: mid } };
}

// Edits a screener rule in a dialog; resolves to the new rule, or null when cancelled.
export class RuleEditor {
  private readonly dialog: HTMLDialogElement;
  private draft: ScreenRule = starter(ruleIndicators()[0]);
  private resolve: ((rule: ScreenRule | null) => void) | null = null;

  constructor() {
    const groups = new Map<string, IndicatorDef[]>();
    for (const d of ruleIndicators()) groups.set(d.group, [...(groups.get(d.group) ?? []), d]);
    const options = [...groups]
      .map(([g, defs]) => `<optgroup label="${escapeHtml(g)}">${defs.map((d) => `<option value="${d.id}">${escapeHtml(d.name)}</option>`).join('')}</optgroup>`)
      .join('');
    this.dialog = Object.assign(document.createElement('dialog'), { className: 'search is-dialog rule-dialog' });
    this.dialog.setAttribute('aria-labelledby', 'rule-dialog-title');
    this.dialog.innerHTML =
      '<h3 class="is-title" id="rule-dialog-title"></h3>' +
      '<div class="is-body">' +
      `<label class="is-field"><span>Indicator</span><select data-field="id">${options}</select></label>` +
      '<div class="rule-inputs"></div>' +
      '<label class="is-field"><span>Line</span><select data-field="left"></select></label>' +
      `<label class="is-field"><span>Condition</span><select data-field="op">${OPS.map(([op, label]) => `<option value="${op}">${label}</option>`).join('')}</select></label>` +
      '<label class="is-field"><span>Compared with</span><select data-field="right"></select></label>' +
      '<label class="is-field" data-value-row><span>Value</span><input type="number" step="any" data-field="value" /></label>' +
      '<p class="rule-preview" aria-live="polite"></p>' +
      '</div>' +
      '<footer class="is-footer"><span class="spacer"></span><button class="btn" data-act="cancel">Cancel</button>' +
      '<button class="btn primary" data-act="ok"></button></footer>';
    document.body.append(this.dialog);
    this.dialog.addEventListener('change', (e) => this.onChange(e.target as HTMLInputElement | HTMLSelectElement));
    this.dialog.addEventListener('input', (e) => {
      const el = e.target as HTMLInputElement;
      if (el.dataset.field === 'value') this.onChange(el);
    });
    this.dialog.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
      if (act) this.finish(act === 'ok' ? this.draft : null);
    });
    this.dialog.addEventListener('close', () => this.finish(null));
  }

  get isOpen() {
    return this.dialog.open;
  }

  edit(rule: ScreenRule | null): Promise<ScreenRule | null> {
    this.finish(null);
    this.draft = rule ? structuredClone(rule) : starter(indicatorById('rsi') ?? ruleIndicators()[0]);
    this.dialog.querySelector('h3')!.textContent = rule ? 'Edit rule' : 'New rule';
    this.dialog.querySelector('[data-act=ok]')!.textContent = rule ? 'Save' : 'Add rule';
    this.render(true);
    this.dialog.showModal();
    return new Promise((resolve) => (this.resolve = resolve));
  }

  private finish(rule: ScreenRule | null) {
    const resolve = this.resolve;
    this.resolve = null;
    if (this.dialog.open) this.dialog.close();
    resolve?.(rule && readRule(rule));
  }

  private onChange(el: HTMLInputElement | HTMLSelectElement) {
    const d = this.draft;
    const field = el.dataset.field;
    if (field === 'id') {
      this.draft = starter(indicatorById(el.value)!);
      return this.render(true);
    }
    if (el.dataset.param !== undefined) {
      const def = indicatorById(d.id)!;
      const input = def.inputs.find((i) => i.key === el.dataset.param)!;
      const value = el instanceof HTMLInputElement && el.type === 'checkbox' ? Number(el.checked) : Number(el.value);
      if (!Number.isFinite(value)) return;
      d.params = { ...d.params, [input.key]: Math.min(input.max ?? Infinity, Math.max(input.min ?? -Infinity, value)) } as Params;
      // Inputs can change the outputs, as the ribbon's do; a line that's gone falls back to the first.
      const plots = plotsOf(def, d.params).map((p) => p.index);
      for (const side of ['left', 'right'] as const) {
        const o = d[side];
        if (o.kind === 'plot' && !plots.includes(o.plot)) d[side] = { kind: 'plot', plot: plots[0] };
      }
      return this.render(false);
    }
    const value = Number(this.dialog.querySelector<HTMLInputElement>('[data-field=value]')!.value) || 0;
    if (field === 'op') d.op = el.value as RuleOp;
    else if (field === 'left') d.left = parseOperand(el.value, 0);
    else if (field === 'right' || field === 'value') {
      d.right = parseOperand(field === 'value' ? 'value' : el.value, value);
    }
    // A line compared with itself says nothing; the other side moves to something else.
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
      // An offset only moves lines on a chart; a rule reads the latest bar either way.
      q('.rule-inputs').innerHTML = def.inputs.filter((i) => i.key !== 'shift').map((i) => inputField(i, d.params[i.key])).join('');
    }
    const plots = plotsOf(def, d.params);
    const choice = (key: string, label: string, on: string) => `<option value="${key}"${key === on ? ' selected' : ''}>${escapeHtml(label)}</option>`;
    const lines = plots.map((p) => [`plot:${p.index}`, plots.length === 1 ? def.label(d.params) : p.label] as const);
    const left = operandKey(d.left);
    const right = operandKey(d.right);
    q('[data-field=left]').innerHTML = [...lines, ['price', 'Price'] as const].map(([k, l]) => choice(k, l, left)).join('');
    q('[data-field=right]').innerHTML = [['value', 'A value'] as const, ['price', 'Price'] as const, ...lines]
      .filter(([k]) => k !== left)
      .map(([k, l]) => choice(k, l, right))
      .join('');
    q<HTMLSelectElement>('[data-field=op]').value = d.op;
    const valueRow = q('[data-value-row]');
    valueRow.hidden = d.right.kind !== 'value';
    const valueInput = q<HTMLInputElement>('[data-field=value]');
    if (d.right.kind === 'value' && document.activeElement !== valueInput) valueInput.value = String(d.right.value);
    q('.rule-preview').textContent = describeRule(d);
  }
}
