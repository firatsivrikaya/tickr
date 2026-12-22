export interface MenuChoice {
  value: string;
  label?: string;
  color?: string;
  title?: string;
  disabled?: boolean;
  icon?: string;
}

export type MenuItem =
  | { label: string; hint?: string; action: () => void; disabled?: boolean; danger?: boolean; checked?: boolean; icon?: string }
  | { heading: string }
  | { caption: string; choices: MenuChoice[]; selected?: string; pick: (value: string) => void; closes?: boolean; anyColor?: boolean }
  | { label: string; submenu: () => MenuItem[]; disabled?: boolean }
  | 'separator';

let menu: HTMLDivElement | null = null;
let sub: { el: HTMLDivElement; from: HTMLButtonElement } | null = null;
let restoreFocus: HTMLElement | null = null;
let hoverTimer: ReturnType<typeof setTimeout> | undefined;
let colorInput: HTMLInputElement | null = null;

function pickColor(at: DOMRect, from: string, pick: (color: string) => void) {
  if (!colorInput) {
    colorInput = document.createElement('input');
    colorInput.type = 'color';
    colorInput.className = 'color-probe';
    colorInput.tabIndex = -1;
    colorInput.setAttribute('aria-hidden', 'true');
    document.body.appendChild(colorInput);
  }
  const input = colorInput;
  input.style.left = `${at.left}px`;
  input.style.top = `${at.bottom}px`;
  input.value = from;
  input.onchange = () => pick(input.value);
  input.click();
}

function closeSub() {
  clearTimeout(hoverTimer);
  if (!sub) {
    return;
  }
  sub.from.setAttribute('aria-expanded', 'false');
  sub.el.remove();
  sub = null;
}

function close() {
  if (!menu) {
    return;
  }
  closeSub();
  menu.remove();
  menu = null;
  window.removeEventListener('pointerdown', onOutside, true);
  window.removeEventListener('keydown', onKey, true);
  window.removeEventListener('resize', close);
  window.removeEventListener('blur', close);
  document.removeEventListener('scroll', onOutside, true);
  restoreFocus?.focus({ preventScroll: true });
}

const isOutside = (e: Event) => !!menu && !menu.contains(e.target as Node) && !sub?.el.contains(e.target as Node);

function onOutside(e: Event) {
  if (isOutside(e)) {
    close();
  }
}

function onKey(e: KeyboardEvent) {
  if (!menu) {
    return;
  }
  const inSub = !!sub && sub.el.contains(document.activeElement);
  const container = inSub ? sub!.el : menu;
  const items = [...container.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  const active = document.activeElement as HTMLButtonElement;
  const i = items.indexOf(active);
  if (e.key === 'Escape' || (e.key === 'ArrowLeft' && inSub)) {
    if (inSub) {
      const from = sub!.from;
      closeSub();
      from.focus();
    } else {
      close();
    }
  } else if (e.key === 'ArrowDown') {
    items[(i + 1) % items.length]?.focus();
  } else if (e.key === 'ArrowUp') {
    items[(i - 1 + items.length) % items.length]?.focus();
  } else if (e.key === 'ArrowRight' && !inSub && active?.dataset.submenu !== undefined) {
    active.click();
  } else {
    return;
  }
  e.preventDefault();
  e.stopPropagation();
}

function build(items: MenuItem[], onSub: (button: HTMLButtonElement, items: () => MenuItem[]) => void) {
  const el = document.createElement('div');
  el.className = 'menu ctx-menu';
  el.setAttribute('role', 'menu');
  el.classList.toggle('has-checks', items.some((i) => typeof i === 'object' && 'checked' in i));
  for (const item of items) {
    if (item === 'separator') {
      el.appendChild(document.createElement('hr'));
      continue;
    }
    if ('choices' in item) {
      el.appendChild(choiceRow(item));
      continue;
    }
    if ('heading' in item) {
      const heading = document.createElement('div');
      heading.className = 'ctx-heading';
      heading.textContent = item.heading;
      el.appendChild(heading);
      continue;
    }
    const button = document.createElement('button');
    button.disabled = !!item.disabled;
    button.innerHTML = '<span></span><kbd></kbd>';
    button.querySelector('span')!.textContent = item.label;
    if ('submenu' in item) {
      button.setAttribute('role', 'menuitem');
      button.setAttribute('aria-haspopup', 'menu');
      button.setAttribute('aria-expanded', 'false');
      button.dataset.submenu = '';
      button.querySelector('kbd')!.textContent = '›';
      button.addEventListener('click', () => onSub(button, item.submenu));
      button.addEventListener('pointerenter', (e) => {
        if (e.pointerType !== 'mouse') {
          return;
        }
        clearTimeout(hoverTimer);
        hoverTimer = setTimeout(() => sub?.from !== button && onSub(button, item.submenu), 150);
      });
      el.appendChild(button);
      continue;
    }
    button.setAttribute('role', item.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
    if (item.checked !== undefined) {
      button.setAttribute('aria-checked', String(item.checked));
    }
    button.classList.toggle('danger', !!item.danger);
    button.querySelector('kbd')!.textContent = item.hint ?? '';
    if (item.icon) {
      button.querySelector('span')!.insertAdjacentHTML('afterbegin', item.icon);
      button.classList.add('with-icon');
    }
    button.addEventListener('click', () => {
      close();
      item.action();
    });
    button.addEventListener('pointerenter', (e) => {
      if (e.pointerType === 'mouse' && sub && el === menu) {
        clearTimeout(hoverTimer);
        hoverTimer = setTimeout(closeSub, 150);
      }
    });
    el.appendChild(button);
  }
  return el;
}

const handheld = () => matchMedia('(hover: none) and (max-width: 600px), (hover: none) and (max-height: 500px)').matches;

function place(el: HTMLElement, x: number, y: number, flipX?: number) {
  document.body.appendChild(el);
  if (handheld()) {
    el.classList.add('ctx-sheet');
    return;
  }
  const { width, height } = el.getBoundingClientRect();
  const left = x + width > window.innerWidth - 4 && flipX !== undefined ? flipX - width : x;
  const below = y + height <= window.innerHeight - 4;
  const top = below ? y : flipX === undefined ? y - height : window.innerHeight - 4 - height;
  el.style.left = `${Math.max(4, Math.min(left, window.innerWidth - width - 4))}px`;
  el.style.top = `${Math.max(4, top)}px`;
}

function openSub(button: HTMLButtonElement, items: () => MenuItem[]) {
  if (sub?.from === button) {
    sub.el.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
    return;
  }
  closeSub();
  const el = build(items(), () => {});
  el.classList.add('ctx-sub');
  if (handheld() && menu) {
    const back = Object.assign(document.createElement('button'), { className: 'ctx-back', textContent: '‹ Back' });
    back.addEventListener('click', closeSub);
    el.prepend(back);
    el.style.minHeight = `${menu.getBoundingClientRect().height}px`;
  }
  const r = button.getBoundingClientRect();
  place(el, r.right - 2, r.top - 5, r.left + 2);
  button.setAttribute('aria-expanded', 'true');
  sub = { el, from: button };
  if (!handheld()) {
    el.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  }
}

export function showContextMenu(x: number, y: number, items: MenuItem[]) {
  close();
  restoreFocus = document.activeElement as HTMLElement | null;
  menu = build(items, openSub);
  place(menu, x, y);
  if (!handheld()) {
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  }

  window.addEventListener('pointerdown', onOutside, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', close);
  window.addEventListener('blur', close);
  document.addEventListener('scroll', onOutside, true);
}

function choiceRow(item: Extract<MenuItem, { choices: MenuChoice[] }>) {
  const row = document.createElement('div');
  row.className = 'ctx-row';
  row.innerHTML = '<span></span>';
  row.querySelector('span')!.textContent = item.caption;
  for (const choice of item.choices) {
    const button = document.createElement('button');
    button.setAttribute('role', 'menuitemradio');
    button.title = choice.title ?? choice.label ?? choice.value;
    if (choice.icon) {
      button.className = 'icon-choice';
      button.innerHTML = choice.icon;
    } else {
      button.textContent = choice.label ?? '';
    }
    if (choice.color) {
      button.className = 'swatch';
      button.style.background = choice.color;
    }
    button.classList.toggle('active', choice.value === item.selected);
    button.setAttribute('aria-checked', String(choice.value === item.selected));
    button.disabled = !!choice.disabled;
    button.addEventListener('click', () => {
      if (item.closes) {
        close();
      } else {
        for (const b of row.querySelectorAll('button')) {
          b.classList.toggle('active', b === button);
        }
      }
      item.pick(choice.value);
    });
    row.appendChild(button);
  }
  if (item.anyColor) {
    const own = !!item.selected && !item.choices.some((choice) => choice.value === item.selected);
    const button = document.createElement('button');
    button.setAttribute('role', 'menuitemradio');
    button.title = 'Custom color…';
    button.className = 'swatch any';
    if (own) {
      button.style.background = item.selected!;
    }
    button.classList.toggle('active', own);
    button.setAttribute('aria-checked', String(own));
    button.addEventListener('click', () => {
      const at = button.getBoundingClientRect();
      const from = /^#[0-9a-f]{6}$/i.test(item.selected ?? '') ? item.selected! : item.choices[0].value;
      close();
      pickColor(at, from, item.pick);
    });
    row.appendChild(button);
  }
  return row;
}

export function openOnPress(button: HTMLElement, open: (button: HTMLElement) => void) {
  let pressed = false;
  button.addEventListener('mousedown', (e) => {
    pressed = e.button === 0;
    if (pressed) {
      e.preventDefault();
      button.focus({ preventScroll: true });
      open(button);
    }
  });
  button.addEventListener('click', (e) => {
    if (pressed && e.detail !== 0) {
      pressed = false;
      return;
    }
    open(button);
  });
}

export function copyText(text: string) {
  void navigator.clipboard?.writeText(text).catch(() => {});
}
