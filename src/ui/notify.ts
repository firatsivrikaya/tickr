let stack: HTMLDivElement | null = null;
let audio: AudioContext | null = null;
let dismissLatest: (() => void) | null = null;

function show(className: string, title: string, body: string, ms: number) {
  stack ??= Object.assign(document.body.appendChild(document.createElement('div')), { className: 'toasts' });
  const el = document.createElement('div');
  el.className = className;
  el.setAttribute('role', 'status');
  el.innerHTML = '<strong></strong><span></span>';
  el.querySelector('strong')!.textContent = title;
  el.querySelector('span')!.textContent = body;
  const dismiss = () => el.remove();
  stack.appendChild(el);
  setTimeout(dismiss, ms);
  return { el, dismiss };
}

export function toast(title: string, body: string, onClick?: () => void) {
  const { el, dismiss } = show('toast', title, body, 10_000);
  el.addEventListener('click', () => {
    onClick?.();
    dismiss();
  });
}

let newest: { el: HTMLElement; undo: () => void } | null = null;

export const forgetUndo = () => {
  newest = null;
};

function undoNewest(e: KeyboardEvent) {
  const typing = (e.target as HTMLElement).closest?.('input, textarea, select, [contenteditable]');
  if (e.key.toLowerCase() !== 'z' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || typing || !newest?.el.isConnected) {
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  newest.undo();
}

export function undoToast(title: string, undo: () => void, latestOnly = false) {
  if (latestOnly) {
    dismissLatest?.();
  }
  const { el, dismiss } = show('toast undo', title, '', 8000);
  if (latestOnly) {
    dismissLatest = dismiss;
  }
  const button = document.createElement('button');
  button.className = 'btn';
  button.textContent = 'Undo';
  const run = () => {
    newest = null;
    undo();
    dismiss();
  };
  button.addEventListener('click', run);
  newest = { el, undo: run };
  document.addEventListener('keydown', undoNewest, true);
  el.append(button);
}

export async function ensureNotificationPermission() {
  if (typeof Notification === 'undefined' || Notification.permission !== 'default') {
    return;
  }
  await Notification.requestPermission().catch(() => {});
}

export function desktopNotify(title: string, body: string, onClick?: () => void) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted' || !document.hidden) {
    return;
  }
  const n = new Notification(title, { body, tag: `${title}|${body}` });
  n.onclick = () => {
    window.focus();
    onClick?.();
    n.close();
  };
}

export function chime() {
  try {
    audio ??= new AudioContext();
    const start = audio.currentTime;
    for (const [i, freq] of [880, 1320].entries()) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, start + i * 0.16);
      gain.gain.exponentialRampToValueAtTime(0.18, start + i * 0.16 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + i * 0.16 + 0.15);
      osc.connect(gain).connect(audio.destination);
      osc.start(start + i * 0.16);
      osc.stop(start + i * 0.16 + 0.16);
    }
  } catch {
    // Audio is optional: browsers may block it until the user interacts with the page.
  }
}
