// `bubble` is a callout's fill, so the text is typed into what it will look like.
export function editText(container: HTMLElement, x: number, y: number, initial: string, font: string, color: string, bubble?: string) {
  const el = document.createElement('textarea');
  el.className = bubble ? 'text-editor bubble' : 'text-editor';
  el.value = initial;
  el.rows = Math.max(1, initial.split('\n').length);
  Object.assign(el.style, { left: `${x}px`, top: `${y}px`, font, color }, bubble ? { background: bubble } : {});
  container.appendChild(el);
  return new Promise<string | null>((resolve) => {
    let done = false;
    const finish = (value: string | null) => {
      if (done) {
        return;
      }
      done = true;
      el.remove();
      resolve(value);
    };
    el.addEventListener('input', () => (el.rows = Math.max(1, el.value.split('\n').length)));
    el.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        finish(el.value);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish(null);
      }
    });
    // Opened from a pointerdown: the browser moves focus on the following mousedown, so focus afterwards.
    setTimeout(() => {
      if (done) {
        return;
      }
      el.focus();
      el.select();
      el.addEventListener('blur', () => finish(el.value));
    });
  });
}
