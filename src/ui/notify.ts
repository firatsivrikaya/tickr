let stack: HTMLDivElement | null = null;
let audio: AudioContext | null = null;

export function toast(title: string, body: string, onClick?: () => void) {
  stack ??= Object.assign(document.body.appendChild(document.createElement('div')), { className: 'toasts' });
  const el = document.createElement('div');
  el.className = 'toast';
  el.setAttribute('role', 'status');
  el.innerHTML = '<strong></strong><span></span>';
  el.querySelector('strong')!.textContent = title;
  el.querySelector('span')!.textContent = body;
  const dismiss = () => el.remove();
  el.addEventListener('click', () => {
    onClick?.();
    dismiss();
  });
  stack.appendChild(el);
  setTimeout(dismiss, 10_000);
}

export async function ensureNotificationPermission() {
  if (typeof Notification === 'undefined' || Notification.permission !== 'default') return;
  await Notification.requestPermission().catch(() => {});
}

export function desktopNotify(title: string, body: string, onClick?: () => void) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted' || !document.hidden) return;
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
