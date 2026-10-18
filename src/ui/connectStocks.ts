export class ConnectStocksDialog {
  private readonly form: HTMLFormElement;
  private readonly error: HTMLElement;
  private readonly submit: HTMLButtonElement;

  constructor(
    private readonly dialog: HTMLDialogElement,
    private readonly connect: (keyId: string, secret: string) => Promise<void>,
    private readonly onConnected: () => void,
  ) {
    this.form = dialog.querySelector('form')!;
    this.error = dialog.querySelector('.connect-error')!;
    this.submit = dialog.querySelector('button[type=submit]')!;
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.send();
    });
    dialog.querySelector('[data-cancel]')!.addEventListener('click', () => dialog.close());
  }

  get isOpen() {
    return this.dialog.open;
  }

  open() {
    this.form.reset();
    this.error.hidden = true;
    this.dialog.showModal();
    this.form.querySelector<HTMLInputElement>('[name=keyId]')!.focus();
  }

  private async send() {
    const data = new FormData(this.form);
    this.submit.disabled = true;
    this.submit.textContent = 'Checking…';
    this.error.hidden = true;
    try {
      await this.connect(String(data.get('keyId') ?? ''), String(data.get('secret') ?? ''));
      this.dialog.close();
      this.onConnected();
    } catch (e) {
      this.error.textContent = e instanceof Error ? e.message : 'Could not connect.';
      this.error.hidden = false;
    } finally {
      this.submit.disabled = false;
      this.submit.textContent = 'Connect';
    }
  }
}
