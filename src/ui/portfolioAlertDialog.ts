import type { PortfolioAlert } from '../../shared/portfolioAlert';

// The rule as saved, 'delete' when the existing one is deleted, or null when the dialog is cancelled.
export type PortfolioAlertResult = PortfolioAlert | 'delete' | null;

export class PortfolioAlertDialog {
  private readonly form: HTMLFormElement;
  private resolve: ((result: PortfolioAlertResult) => void) | null = null;
  private editing: PortfolioAlert | null = null;

  constructor(private readonly dialog: HTMLDialogElement) {
    this.form = dialog.querySelector('form')!;
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      const loss = this.field('loss');
      const move = this.field('move');
      const lossOver = this.threshold(loss);
      const moveOver = this.threshold(move);
      if (lossOver === undefined || moveOver === undefined) {
        return;
      }
      if (lossOver === null && moveOver === null) {
        loss.setCustomValidity('Set an amount, a percentage, or both.');
        loss.reportValidity();
        return;
      }
      this.finish({
        lossOver,
        moveOver,
        active: true,
        created: this.editing?.created ?? Date.now(),
        message: this.field('message').value.trim() || undefined,
      });
    });
    // Either field answers "set an amount, a percentage, or both", so typing in one clears the other's complaint too.
    for (const name of ['loss', 'move']) {
      this.field(name).addEventListener('input', () => {
        this.field('loss').setCustomValidity('');
        this.field('move').setCustomValidity('');
      });
    }
    dialog.querySelector('[data-cancel]')!.addEventListener('click', () => this.finish(null));
    dialog.querySelector('[data-delete]')!.addEventListener('click', () => this.finish('delete'));
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.finish(null);
    });
  }

  get isOpen() {
    return this.dialog.open;
  }

  open(existing: PortfolioAlert | null): Promise<PortfolioAlertResult> {
    this.finish(null);
    this.editing = existing;
    this.dialog.querySelector('h3')!.textContent = existing ? 'Edit the portfolio alert' : 'Alert on the portfolio';
    this.dialog.querySelector<HTMLButtonElement>('button[type=submit]')!.textContent = existing ? 'Save' : 'Create';
    this.dialog.querySelector<HTMLButtonElement>('[data-delete]')!.hidden = !existing;
    const loss = this.field('loss');
    const move = this.field('move');
    loss.setCustomValidity('');
    move.setCustomValidity('');
    loss.value = existing?.lossOver === null || existing === null ? '' : String(existing.lossOver);
    move.value = existing?.moveOver === null || existing === null ? '' : String(existing.moveOver);
    this.field('message').value = existing?.message ?? '';
    this.dialog.showModal();
    loss.select();
    return new Promise((resolve) => (this.resolve = resolve));
  }

  // Empty means the check is off. Anything else must be a number above zero, or the field says so and nothing is
  // saved (undefined).
  private threshold(input: HTMLInputElement): number | null | undefined {
    if (input.value.trim() === '') {
      return null;
    }
    const value = input.valueAsNumber;
    if (Number.isFinite(value) && value > 0) {
      return value;
    }
    input.setCustomValidity('Enter a number above 0, or leave it empty.');
    input.reportValidity();
    return undefined;
  }

  private field(name: string) {
    return this.form.querySelector<HTMLInputElement>(`[name=${name}]`)!;
  }

  private finish(result: PortfolioAlertResult) {
    const resolve = this.resolve;
    this.resolve = null;
    if (this.dialog.open) {
      this.dialog.close();
    }
    resolve?.(result);
  }
}
