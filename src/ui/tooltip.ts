const SHOW_DELAY = 450;
const WARM_FOR = 500;
const KEYCAP_DELAY = 350;
const GAP = 8;
const EDGE = 6;

export interface Tip {
  label: string;
  keys: string[];
}

export function parseTip(text: string): Tip {
  const bracket = text.match(/^(.*?)\s*\(([^)]*)\)\s*$/);
  const combo = bracket?.[2].match(/^((?:Ctrl|Alt|Shift)(?:\+[A-Za-z0-9]+)+|\/)(.*)$/);
  if (!bracket || !combo) {
    return { label: text, keys: [] };
  }
  const rest = combo[2].trim();
  return { label: rest ? `${bracket[1]}: ${rest}` : bracket[1], keys: combo[1].split('+') };
}

function adopt(el: HTMLElement) {
  if (!el.title) {
    return;
  }
  el.dataset.tip = el.title;
  if (!el.getAttribute('aria-label') && !el.textContent?.trim()) {
    el.setAttribute('aria-label', el.title);
  }
  el.removeAttribute('title');
}

export function installTooltips() {
  const tip = document.createElement('div');
  tip.className = 'tooltip';
  tip.setAttribute('role', 'tooltip');
  document.body.append(tip);
  let timer = 0;
  let hiddenAt = -Infinity;
  let owner: HTMLElement | null = null;

  const hide = () => {
    clearTimeout(timer);
    if (tip.classList.contains('on')) {
      hiddenAt = performance.now();
    }
    tip.classList.remove('on');
    owner = null;
  };

  const show = (el: HTMLElement, instant: boolean) => {
    if (!el.isConnected) {
      return;
    }
    const { label, keys } = parseTip(el.dataset.tip ?? '');
    const text = document.createElement('span');
    text.textContent = label;
    tip.replaceChildren(text);
    if (keys.length) {
      const caps = document.createElement('span');
      caps.className = 'keys';
      caps.append(...keys.map((key) => Object.assign(document.createElement('kbd'), { textContent: key })));
      tip.append(caps);
    }
    tip.classList.toggle('instant', instant);
    const at = el.getBoundingClientRect();
    const size = tip.getBoundingClientRect();
    const beside = at.left < 60 && at.width < 60 && at.top > 60;
    const x = beside ? at.right + GAP : at.left + at.width / 2 - size.width / 2;
    const below = beside ? at.top + at.height / 2 - size.height / 2 : at.bottom + GAP;
    const y = below + size.height > innerHeight - EDGE ? at.top - size.height - GAP : below;
    tip.style.left = `${Math.round(Math.max(EDGE, Math.min(x, innerWidth - size.width - EDGE)))}px`;
    tip.style.top = `${Math.round(Math.max(EDGE, y))}px`;
    tip.classList.add('on');
  };

  document.addEventListener('pointerover', (e) => {
    const el = e.pointerType === 'mouse' && e.target instanceof Element ? e.target.closest<HTMLElement>('[title], [data-tip]') : null;
    if (!el) {
      hide();
      return;
    }
    adopt(el);
    if (el === owner) {
      return;
    }
    hide();
    owner = el;
    const warm = performance.now() - hiddenAt < WARM_FOR;
    timer = window.setTimeout(() => show(el, warm), warm ? 0 : SHOW_DELAY);
  });
  for (const type of ['pointerdown', 'keydown', 'wheel', 'blur'] as const) {
    window.addEventListener(type, hide, { capture: true, passive: true });
  }

  const caps: HTMLElement[] = [];
  let capTimer = 0;
  const clearCaps = () => {
    clearTimeout(capTimer);
    for (const cap of caps.splice(0)) {
      cap.remove();
    }
  };
  const showCaps = () => {
    for (const el of document.querySelectorAll<HTMLElement>('[title], [data-tip]')) {
      const { keys } = parseTip(el.dataset.tip ?? el.title);
      const at = el.getBoundingClientRect();
      if (keys.length !== 2 || keys[0] !== 'Alt' || !at.width || el.closest('[hidden], dialog:not([open])')) {
        continue;
      }
      const cap = document.createElement('span');
      cap.className = 'keycap';
      cap.textContent = keys[1];
      cap.style.left = `${Math.round(at.right - 12)}px`;
      cap.style.top = `${Math.round(at.bottom - 12)}px`;
      document.body.append(cap);
      caps.push(cap);
    }
  };
  window.addEventListener('keydown', (e) => {
    clearCaps();
    if (e.key === 'Alt' && !e.repeat) {
      capTimer = window.setTimeout(showCaps, KEYCAP_DELAY);
    }
  }, true);
  window.addEventListener('keyup', (e) => {
    // Windows and Linux browsers focus their menu bar when Alt is released on its own.
    if (e.key === 'Alt' && caps.length) {
      e.preventDefault();
    }
    clearCaps();
  }, true);
  window.addEventListener('blur', clearCaps);
}
