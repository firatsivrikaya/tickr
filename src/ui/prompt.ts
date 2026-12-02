export interface PromptField {
  label?: string;
  value: string;
  inputMode?: 'decimal';
}

export function promptFields(dialog: HTMLDialogElement, title: string, fields: readonly PromptField[]): Promise<string[] | null> {
  dialog.querySelector('h3')!.textContent = title;
  const rows = fields.map((f) => {
    const input = document.createElement('input');
    Object.assign(input, { type: 'text', autocomplete: 'off', spellcheck: false, value: f.value });
    if (f.inputMode) {
      input.inputMode = f.inputMode;
    }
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
  rows[0]?.input.select();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok' ? rows.map((r) => r.input.value.trim()) : null), {
      once: true,
    });
  });
}

export const promptDialog = (dialog: HTMLDialogElement, title: string, initial = '') =>
  promptFields(dialog, title, [{ value: initial }]).then((values) => values?.[0] || null);
