export function promptDialog(dialog: HTMLDialogElement, title: string, initial = ''): Promise<string | null> {
  const input = dialog.querySelector('input')!;
  dialog.querySelector('h3')!.textContent = title;
  input.value = initial;
  dialog.returnValue = '';
  dialog.showModal();
  input.select();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok' ? input.value.trim() || null : null), {
      once: true,
    });
  });
}
