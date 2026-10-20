import type { DataRow, DataWindow } from '../chart/Chart';

export class DataWindowPanel {
  private readonly body: HTMLElement;
  private key = '';

  constructor(root: HTMLElement) {
    root.innerHTML = '<div class="dw-body"></div>';
    this.body = root.querySelector('.dw-body')!;
  }

  render(title: string, data: DataWindow | null) {
    const key = data ? `${title}|${data.time}|${JSON.stringify(data.bar)}|${JSON.stringify(data.sections)}` : title;
    if (key === this.key) {
      return;
    }
    this.key = key;
    if (!data) {
      this.body.innerHTML = '<p class="dw-empty">No data yet.</p>';
      return;
    }
    const section = (label: string, rows: DataRow[], hidden = false) => {
      const el = document.createElement('section');
      el.className = hidden ? 'dw-section dim' : 'dw-section';
      const head = el.appendChild(document.createElement('h3'));
      head.textContent = label;
      const list = el.appendChild(document.createElement('dl'));
      for (const r of rows) {
        const dt = list.appendChild(document.createElement('dt'));
        dt.textContent = r.label;
        const dd = list.appendChild(document.createElement('dd'));
        dd.textContent = r.text;
        dd.style.color = r.color;
      }
      return el;
    };
    const time = document.createElement('p');
    time.className = 'dw-time';
    time.textContent = data.time;
    this.body.replaceChildren(
      time,
      section(title, data.bar),
      ...data.sections.filter((s) => s.rows.length > 0).map((s) => section(s.label, s.rows, s.hidden)),
    );
  }
}
