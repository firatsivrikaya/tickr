export interface PromptField {
  label?: string;
  value: string;
  inputMode?: 'decimal';
  options?: readonly string[];
  color?: boolean;
  checks?: readonly string[];
}

export function promptFields(dialog: HTMLDialogElement, title: string, fields: readonly PromptField[], action = 'Save'): Promise<string[] | null> {
  dialog.querySelector('h3')!.textContent = title;
  const submit = dialog.querySelector('[value=ok]');
  if (submit) {
    submit.textContent = action;
  }
  const rows = fields.map((f) => {
    if (f.checks) {
      return checkRow(f.label ?? '', f.checks, f.value.split(','));
    }
    const input = f.options ? choice(f.options) : document.createElement('input');
    if (input instanceof HTMLInputElement && f.color) {
      input.type = 'color';
    } else if (input instanceof HTMLInputElement) {
      Object.assign(input, { type: 'text', autocomplete: 'off', spellcheck: false });
      if (f.inputMode) {
        input.inputMode = f.inputMode;
      }
    }
    input.value = f.value;
    if (!f.label) {
      input.setAttribute('aria-label', title);
      return { row: input, input, read: () => input.value.trim() };
    }
    const row = document.createElement('label');
    row.className = 'prompt-field';
    row.append(f.label, input);
    return { row, input, read: () => input.value.trim() };
  });
  dialog.querySelector('.prompt-fields')!.replaceChildren(...rows.map((r) => r.row));
  dialog.returnValue = '';
  dialog.showModal();
  const first = rows[0]?.input;
  if (first instanceof HTMLInputElement) {
    first.select();
  }
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok' ? rows.map((r) => r.read()) : null), {
      once: true,
    });
  });
}

function checkRow(label: string, names: readonly string[], on: readonly string[]) {
  const row = document.createElement('div');
  row.className = 'prompt-field';
  const boxes = names.map((name) => {
    const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: on.includes(name) });
    const text = document.createElement('label');
    text.className = 'fib-check';
    text.append(box, titled(name));
    return { box, text };
  });
  const controls = document.createElement('span');
  controls.className = 'prompt-checks';
  controls.append(...boxes.map((b) => b.text));
  row.append(label, controls);
  return { row, input: boxes[0].box, read: () => names.filter((_, i) => boxes[i].box.checked).join(',') };
}

const titled = (name: string) => name[0].toUpperCase() + name.slice(1);

function choice(options: readonly string[]) {
  const select = document.createElement('select');
  select.append(...options.map((o) => new Option(titled(o), o)));
  return select;
}

export const promptDialog = (dialog: HTMLDialogElement, title: string, initial = '', action?: string) =>
  promptFields(dialog, title, [{ value: initial }], action).then((values) => values?.[0] || null);
