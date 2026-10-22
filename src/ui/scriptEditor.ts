import type { PineError } from '../pine/index.ts';
import type { ScriptLibrary, UserScript } from '../scripts';

export interface ScriptEditorOptions {
  onSaved(script: UserScript, addToChart: boolean): void;
  onDelete(script: UserScript): void;
}

const LICENCE_NOTES: Record<string, string> = {
  'MPL-2.0': 'Mozilla Public License 2.0. Keep the licence notice and credit in the script.',
  MIT: 'MIT licence. Keep the copyright notice.',
};

export class ScriptEditor {
  private readonly name: HTMLInputElement;
  private readonly code: HTMLTextAreaElement;
  private readonly status: HTMLElement;
  private readonly licence: HTMLElement;
  private editing: UserScript | null = null;
  private title = '';
  private nameTouched = false;
  private valid = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private check = 0;

  constructor(
    private readonly dialog: HTMLDialogElement,
    private readonly library: ScriptLibrary,
    private readonly opts: ScriptEditorOptions,
  ) {
    this.name = dialog.querySelector('.se-name')!;
    this.code = dialog.querySelector('.se-code')!;
    this.status = dialog.querySelector('.se-status')!;
    this.licence = dialog.querySelector('.se-licence')!;

    this.name.addEventListener('input', () => (this.nameTouched = this.name.value.trim() !== ''));
    this.code.addEventListener('input', () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.validate(), 250);
    });
    this.code.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab' || e.shiftKey) {
        return;
      }
      e.preventDefault();
      this.code.setRangeText('    ', this.code.selectionStart, this.code.selectionEnd, 'end');
      this.code.dispatchEvent(new Event('input'));
    });
    this.status.addEventListener('click', (e) => {
      const at = (e.target as HTMLElement).closest<HTMLElement>('[data-line]');
      if (at) {
        this.jumpTo(Number(at.dataset.line), Number(at.dataset.column));
      }
    });
    dialog.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
      if (act === 'cancel') {
        dialog.close();
      } else if (act === 'save' || act === 'add') {
        void this.save(act === 'add');
      } else if (act === 'delete' && this.editing) {
        const script = this.editing;
        dialog.close();
        this.opts.onDelete(script);
      }
    });
  }

  open(script?: UserScript) {
    this.editing = script ?? null;
    this.nameTouched = !!script;
    this.name.value = script?.name ?? '';
    this.code.value = script?.source ?? '';
    this.dialog.querySelector<HTMLElement>('[data-act=delete]')!.hidden = !script;
    this.dialog.querySelector('h3')!.textContent = script ? `Edit ${script.name}` : 'New script';
    this.dialog.showModal();
    this.code.focus();
    void this.validate();
  }

  get isOpen() {
    return this.dialog.open;
  }

  private async validate() {
    const id = ++this.check;
    const source = this.code.value;
    if (!source.trim()) {
      this.valid = false;
      this.render('Paste an open-licensed Pine Script indicator (v4–v6) or write your own.', [], []);
      this.licence.hidden = true;
      return;
    }
    const result = await this.library.compile(source);
    if (id !== this.check) {
      return;
    }
    this.valid = result.ok;
    if (!result.ok) {
      this.licence.hidden = true;
      this.render(`${result.errors.length === 1 ? 'One problem' : `${result.errors.length} problems`} to fix:`, result.errors, []);
      return;
    }
    const s = result.script;
    this.title = s.title;
    if (!this.nameTouched) {
      this.name.value = s.title;
    }
    const inputs = s.inputs.length ? ` · ${s.inputs.length} input${s.inputs.length === 1 ? '' : 's'}` : '';
    const ready = s.library
      ? `Ready: library ${s.title}. Scripts use it with import <author>/${s.title}/<version>`
      : `Ready: ${s.title} · ${s.overlay ? 'on the price chart' : 'in its own pane'}${inputs}`;
    this.render(ready, [], s.warnings);
    this.dialog.querySelector<HTMLButtonElement>('[data-act=add]')!.disabled = s.library;
    this.licence.hidden = false;
    this.licence.className = `se-licence ${s.licence ? 'ok' : 'warn'}`;
    this.licence.textContent = s.licence ?? 'No licence found';
    this.licence.title = s.licence
      ? (LICENCE_NOTES[s.licence] ?? `${s.licence}. Follow its terms when reusing this script.`)
      : 'Only use scripts you have the right to use: look for an open licence such as MPL-2.0 in the header.';
  }

  private render(headline: string, errors: PineError[], warnings: PineError[]) {
    const row = (e: PineError, kind: string) => {
      const li = document.createElement('li');
      li.className = kind;
      li.dataset.line = String(e.line);
      li.dataset.column = String(e.column);
      li.innerHTML = '<span class="se-at"></span> <span></span>';
      li.firstElementChild!.textContent = `Line ${e.line}:${e.column}`;
      li.lastElementChild!.textContent = e.message;
      return li;
    };
    const head = document.createElement('p');
    head.className = errors.length ? 'se-head error' : 'se-head';
    head.textContent = headline;
    const list = document.createElement('ul');
    list.append(...errors.map((e) => row(e, 'error')), ...warnings.map((w) => row(w, 'warning')));
    this.status.replaceChildren(head, ...(list.childElementCount ? [list] : []));
    for (const b of this.dialog.querySelectorAll<HTMLButtonElement>('[data-act=save], [data-act=add]')) {
      b.disabled = !this.valid;
    }
  }

  private jumpTo(line: number, column: number) {
    const lines = this.code.value.split('\n');
    const at = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + Math.max(0, column - 1);
    this.code.focus();
    this.code.setSelectionRange(at, at);
    this.code.blur();
    this.code.focus();
  }

  private async save(addToChart: boolean) {
    if (!this.valid) {
      return;
    }
    const script = await this.library.save({
      id: this.editing?.id,
      name: this.name.value.trim() || this.title || 'Untitled script',
      source: this.code.value,
    });
    this.dialog.close();
    this.opts.onSaved(script, addToChart);
  }
}
