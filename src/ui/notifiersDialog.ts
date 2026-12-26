import type { QuietHours } from '../../shared/quiet';

interface ChannelInfo {
  id: string;
  kind: string;
  enabled: boolean;
  label: string;
}

const API = '/api/notifiers';

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { 'Content-Type': 'application/json' } });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(body.error ?? `The server answered ${res.status}.`);
  }
  return body;
}

export class NotifiersDialog {
  private readonly form: HTMLFormElement;
  private readonly list: HTMLUListElement;
  private readonly error: HTMLElement;
  private readonly add: HTMLElement;
  private readonly submit: HTMLButtonElement;
  private readonly kind: HTMLSelectElement;
  private readonly quiet: HTMLFieldSetElement;

  constructor(private readonly dialog: HTMLDialogElement) {
    this.form = dialog.querySelector('form')!;
    this.list = dialog.querySelector('.nf-list')!;
    this.error = dialog.querySelector('.connect-error')!;
    this.add = dialog.querySelector('.nf-add')!;
    this.submit = dialog.querySelector('button[type=submit]')!;
    this.kind = this.form.querySelector('[name=kind]')!;
    this.kind.addEventListener('change', () => this.showKind());
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.create();
    });
    this.quiet = dialog.querySelector('.nf-quiet')!;
    this.quiet.addEventListener('change', () => void this.saveQuiet());
    dialog.querySelector('[data-cancel]')!.addEventListener('click', () => dialog.close());
    this.list.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const id = target.closest<HTMLElement>('li[data-id]')?.dataset.id;
      const act = target.closest<HTMLElement>('[data-act]')?.dataset.act;
      if (id && act === 'test') {
        void this.test(id, target.closest('li')!);
      } else if (id && act === 'remove') {
        void this.run(() => call(`${API}/${id}`, { method: 'DELETE' }));
      }
    });
    this.list.addEventListener('change', (e) => {
      const box = e.target as HTMLInputElement;
      const id = box.closest<HTMLElement>('li[data-id]')?.dataset.id;
      if (id) {
        void this.run(() => call(`${API}/${id}`, { method: 'PATCH', body: JSON.stringify({ enabled: box.checked }) }));
      }
    });
  }

  open() {
    this.form.reset();
    this.showKind();
    this.error.hidden = true;
    this.dialog.showModal();
    void this.refresh();
  }

  private quietField(name: string) {
    return this.quiet.querySelector<HTMLInputElement>(`[name=${name}]`)!;
  }

  private saveQuiet() {
    const hours: QuietHours = {
      from: this.quietField('quietFrom').value,
      to: this.quietField('quietTo').value,
      zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
    const body = JSON.stringify(this.quietField('quiet').checked ? hours : null);
    return this.run(() => call(`${API}/quiet`, { method: 'PUT', body }));
  }

  private showKind() {
    for (const el of this.add.querySelectorAll<HTMLElement>('[data-kind]')) {
      el.hidden = el.dataset.kind !== this.kind.value;
    }
  }

  private fail(e: unknown) {
    this.error.textContent = e instanceof Error ? e.message : String(e);
    this.error.hidden = false;
  }

  private async run(action: () => Promise<unknown>) {
    this.error.hidden = true;
    try {
      await action();
    } catch (e) {
      this.fail(e);
    }
    await this.refresh();
  }

  private async refresh() {
    let data: { channels: ChannelInfo[]; canEdit: boolean; quiet: QuietHours | null };
    try {
      data = await call(API);
    } catch {
      this.list.replaceChildren();
      this.add.hidden = true;
      this.quiet.hidden = true;
      this.submit.hidden = true;
      return this.fail(new Error('Sending alerts elsewhere needs the tickr server, which isn’t reachable.'));
    }
    this.add.hidden = !data.canEdit;
    this.quiet.hidden = false;
    this.quietField('quiet').checked = data.quiet !== null;
    if (data.quiet) {
      this.quietField('quietFrom').value = data.quiet.from;
      this.quietField('quietTo').value = data.quiet.to;
    }
    this.submit.hidden = !data.canEdit;
    this.dialog.querySelector<HTMLElement>('.nf-remote')!.hidden = data.canEdit;
    this.list.replaceChildren(
      ...data.channels.map((c) => {
        const li = document.createElement('li');
        li.dataset.id = c.id;
        li.innerHTML =
          '<label class="nf-name"><input type="checkbox" /> <span></span></label><small class="nf-status"></small>' +
          '<button class="btn" type="button" data-act="test">Test</button>' +
          (data.canEdit ? '<button class="btn" type="button" data-act="remove">Remove</button>' : '');
        li.querySelector('input')!.checked = c.enabled;
        li.querySelector('span')!.textContent = c.label;
        return li;
      }),
    );
    this.list.classList.toggle('empty', data.channels.length === 0);
  }

  private async test(id: string, row: HTMLElement) {
    const status = row.querySelector<HTMLElement>('.nf-status')!;
    status.textContent = 'Sending…';
    status.className = 'nf-status';
    try {
      await call(`${API}/${id}/test`, { method: 'POST' });
      status.textContent = 'Sent';
      status.classList.add('up');
    } catch (e) {
      status.textContent = 'Failed';
      status.classList.add('down');
      this.fail(e);
    }
  }

  private body() {
    const f = new FormData(this.form);
    const v = (name: string) => String(f.get(name) ?? '').trim();
    const kind = this.kind.value;
    if (kind === 'telegram') {
      return { kind, token: v('tgToken'), chatId: v('tgChat') };
    }
    if (kind === 'discord') {
      return { kind, url: v('dcUrl') };
    }
    if (kind === 'ntfy') {
      return { kind, topic: v('ntfyTopic'), url: v('ntfyUrl'), token: v('ntfyToken') };
    }
    return { kind, url: v('hookUrl') };
  }

  private async create() {
    this.submit.disabled = true;
    try {
      await this.run(async () => {
        await call(API, { method: 'POST', body: JSON.stringify(this.body()) });
        const kind = this.kind.value;
        this.form.reset();
        this.kind.value = kind;
        this.showKind();
      });
    } finally {
      this.submit.disabled = false;
    }
  }
}
