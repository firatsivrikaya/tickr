export type MenuItem =
  | { label: string; hint?: string; action: () => void; disabled?: boolean; danger?: boolean }
  | 'separator';

let menu: HTMLDivElement | null = null;
let restoreFocus: HTMLElement | null = null;

function close() {
  if (!menu) return;
  menu.remove();
  menu = null;
  window.removeEventListener('pointerdown', onOutside, true);
  window.removeEventListener('keydown', onKey, true);
  window.removeEventListener('resize', close);
  window.removeEventListener('blur', close);
  document.removeEventListener('scroll', close, true);
  restoreFocus?.focus({ preventScroll: true });
}

function onOutside(e: PointerEvent) {
  if (menu && !menu.contains(e.target as Node)) close();
}

function onKey(e: KeyboardEvent) {
  if (!menu) return;
  const items = [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  const i = items.indexOf(document.activeElement as HTMLButtonElement);
  if (e.key === 'Escape') close();
  else if (e.key === 'ArrowDown') items[(i + 1) % items.length]?.focus();
  else if (e.key === 'ArrowUp') items[(i - 1 + items.length) % items.length]?.focus();
  else return;
  e.preventDefault();
  e.stopPropagation();
}

export function showContextMenu(x: number, y: number, items: MenuItem[]) {
  close();
  restoreFocus = document.activeElement as HTMLElement | null;
  menu = document.createElement('div');
  menu.className = 'menu ctx-menu';
  menu.setAttribute('role', 'menu');
  for (const item of items) {
    if (item === 'separator') {
      menu.appendChild(document.createElement('hr'));
      continue;
    }
    const button = document.createElement('button');
    button.setAttribute('role', 'menuitem');
    button.disabled = !!item.disabled;
    button.classList.toggle('danger', !!item.danger);
    button.innerHTML = '<span></span><kbd></kbd>';
    button.querySelector('span')!.textContent = item.label;
    button.querySelector('kbd')!.textContent = item.hint ?? '';
    button.addEventListener('click', () => {
      close();
      item.action();
    });
    menu.appendChild(button);
  }
  document.body.appendChild(menu);
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - width - 4))}px`;
  menu.style.top = `${Math.max(4, y + height > window.innerHeight - 4 ? y - height : y)}px`;
  menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });

  window.addEventListener('pointerdown', onOutside, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', close);
  window.addEventListener('blur', close);
  document.addEventListener('scroll', close, true);
}

export function copyText(text: string) {
  void navigator.clipboard?.writeText(text).catch(() => {});
}
