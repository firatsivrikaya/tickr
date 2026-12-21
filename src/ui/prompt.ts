export interface PromptField {
  label?: string;
  value: string;
  inputMode?: 'decimal';
  options?: readonly string[];
  color?: boolean;
}

export function promptFields(dialog: HTMLDialogElement, title: string, fields: readonly PromptField[]): Promise<string[] | null> {
  dialog.querySelector('h3')!.textContent = title;
  const rows = fields.map((f) => {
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
      return { row: input, input };
    }
    const row = document.createElement('label');
    row.className = 'prompt-field';
    row.append(f.label, input);
    return { row, input };
  });
  dialog.querySelector('.prompt-fields')!.replaceChildren(...rows.map((r) => r.row));
  dialog.returnValue = '';
  dialog.showModal();
  const first = rows[0]?.input;
  if (first instanceof HTMLInputElement) {
    first.select();
  }
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok' ? rows.map((r) => r.input.value.trim()) : null), {
      once: true,
    });
  });
}

function choice(options: readonly string[]) {
  const select = document.createElement('select');
  select.append(...options.map((o) => new Option(o[0].toUpperCase() + o.slice(1), o)));
  return select;
}

export const promptDialog = (dialog: HTMLDialogElement, title: string, initial = '') =>
  promptFields(dialog, title, [{ value: initial }]).then((values) => values?.[0] || null);
