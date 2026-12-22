import type { StockStatus } from '../../shared/stocks';

export interface KeyActions {
  status(): Promise<StockStatus>;
  connect(keyId: string, secret: string): Promise<void>;
  disconnect(): Promise<void>;
  onChanged(connected: boolean): void;
}

const SAVED = 'tickr is using your saved keys. Paste new ones to replace them.';
const REMOVING =
  'US stock charts, prices and alerts stop until you add keys again. Your watchlists, drawings and alerts are kept.';

export class ConnectStocksDialog {
  private readonly form: HTMLFormElement;
  private readonly title: HTMLElement;
  private readonly state: HTMLElement;
  private readonly error: HTMLElement;
  private readonly submit: HTMLButtonElement;
  private readonly remove: HTMLButtonElement;
  private status: StockStatus = { configured: false };
  private removing = false;

  constructor(
    private readonly dialog: HTMLDialogElement,
    private readonly actions: KeyActions,
  ) {
    this.form = dialog.querySelector('form')!;
    this.title = dialog.querySelector('h3')!;
    this.state = dialog.querySelector('.connect-state')!;
    this.error = dialog.querySelector('.connect-error')!;
    this.submit = dialog.querySelector('button[type=submit]')!;
    this.remove = dialog.querySelector('[data-remove]')!;
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      const data = new FormData(this.form);
      void this.send(true, () => actions.connect(String(data.get('keyId') ?? ''), String(data.get('secret') ?? '')));
    });
    this.remove.addEventListener('click', () => {
      if (this.removing) {
        void this.send(false, () => actions.disconnect());
        return;
      }
      this.removing = true;
      this.error.hidden = true;
      this.render();
    });
    dialog.querySelector('[data-cancel]')!.addEventListener('click', () => {
      if (!this.removing) {
        dialog.close();
        return;
      }
      this.removing = false;
      this.error.hidden = true;
      this.render();
    });
  }

  get isOpen() {
    return this.dialog.open;
  }

  async open() {
    this.form.reset();
    this.error.hidden = true;
    this.removing = false;
    this.status = await this.actions.status();
    this.render();
    if (!this.dialog.open) {
      this.dialog.showModal();
    }
    this.form.querySelector<HTMLInputElement>('[name=keyId]')!.focus();
  }

  private render() {
    const { configured, error } = this.status;
    this.dialog.classList.toggle('removing', this.removing);
    this.title.textContent = this.removing ? 'Remove Alpaca keys?' : configured ? 'Alpaca keys' : 'Connect US stocks';
    this.state.textContent = this.removing ? REMOVING : configured ? (error ?? SAVED) : '';
    this.submit.textContent = configured ? 'Replace' : 'Connect';
    this.remove.hidden = !configured;
    this.remove.textContent = this.removing ? 'Remove keys' : 'Remove…';
  }

  private async send(connected: boolean, change: () => Promise<void>) {
    this.submit.disabled = true;
    this.remove.disabled = true;
    this.error.hidden = true;
    if (connected) {
      this.submit.textContent = 'Checking…';
    }
    try {
      await change();
      this.dialog.close();
      this.actions.onChanged(connected);
    } catch (e) {
      this.error.textContent = e instanceof Error ? e.message : 'Could not reach tickr’s server.';
      this.error.hidden = false;
    } finally {
      this.submit.disabled = false;
      this.remove.disabled = false;
      this.render();
    }
  }
}
