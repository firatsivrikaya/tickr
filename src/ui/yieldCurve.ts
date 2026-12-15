import { TENORS, type YieldCurve } from '../../shared/yields';
import { escapeHtml } from './html';
import './yieldCurve.css';

const DAY = 86_400_000;
const FIRST_DAY = '1990-01-02';
const MAX_CURVES = 12;
const W = 900;
const H = 340;
const PAD = { left: 48, right: 20, top: 16, bottom: 28 };
const COLORS = ['#2962ff', '#ff9800', '#089981', '#f23645', '#9c6ade', '#00bcd4', '#e91e63', '#8bc34a', '#795548', '#607d8b', '#ffc107', '#3f51b5'];
const YEARS = TENORS.map((t) => (t.endsWith('M') ? parseFloat(t) / 12 : parseFloat(t)));

const AGO: [label: string, months: number][] = [
  ['1 month ago', 1],
  ['3 months ago', 3],
  ['6 months ago', 6],
  ['1 year ago', 12],
  ['2 years ago', 24],
  ['5 years ago', 60],
  ['10 years ago', 120],
  ['20 years ago', 240],
];

interface Shown {
  on: string;
  label: string;
  color: string;
}

const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);
const longDay = (day: string) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });

// The same day of the month, or the month's last when it is shorter.
export function monthsBefore(day: string, months: number) {
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - months, 0)).getUTCDate();
  return isoDay(Date.UTC(y, m - 1 - months, Math.min(d, last)));
}

// Across the width from 0 to 1: every maturity a step apart, or by its length, where the square root keeps the short
// ones from piling up at the left.
export const tenorAt = (i: number, even: boolean) => (even ? i / (TENORS.length - 1) : (Math.sqrt(YEARS[i]) - Math.sqrt(YEARS[0])) / (Math.sqrt(30) - Math.sqrt(YEARS[0])));

export function yieldTicks(low: number, high: number) {
  const step = [0.05, 0.1, 0.25, 0.5, 1, 2].find((s) => (high - low) / s <= 7) ?? 5;
  const first = Math.floor(low / step);
  const last = Math.max(first + 1, Math.ceil(high / step));
  return Array.from({ length: last - first + 1 }, (_, k) => (first + k) * step);
}

export class YieldCurveDialog {
  private readonly dialog = document.createElement('dialog');
  private readonly curves = new Map<string, YieldCurve | null>();
  private shown: Shown[] = [];
  private today = '';
  private read = 0;
  private even = true;
  private hover: number | null = null;
  private width = W;

  constructor() {
    const { dialog } = this;
    dialog.className = 'search is-dialog yields-dialog';
    dialog.setAttribute('aria-labelledby', 'yields-title');
    dialog.innerHTML =
      '<h3 class="is-title" id="yields-title">US Treasury yield curve</h3>' +
      '<div class="yc-controls">' +
      `<select name="ago" aria-label="Add an earlier curve"><option value="">Compare with…</option>${AGO.map(([label, months]) => `<option value="${months}">${label}</option>`).join('')}</select>` +
      `<label>or the day <input type="date" name="day" min="${FIRST_DAY}" /></label><button class="btn" data-act="add">Add</button>` +
      '<span class="spacer"></span><label><input type="checkbox" name="scaled" />Space by maturity</label></div>' +
      '<ul class="yc-legend"></ul><svg class="yc-chart" role="img" aria-label="Yield by maturity"></svg><div class="yc-table"></div>' +
      '<footer class="is-footer"><span class="yc-note"></span><button class="btn" data-act="close">Close</button></footer>';
    document.body.append(dialog);
    dialog.addEventListener('click', (e) => this.onClick(e));
    dialog.addEventListener('change', (e) => this.onChange(e.target as HTMLInputElement | HTMLSelectElement));
    this.day.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        this.addDay();
      }
    });
    const svg = this.chart;
    svg.addEventListener('pointermove', (e) => {
      const box = svg.getBoundingClientRect();
      const at = (((e.clientX - box.left) / box.width) * this.width - PAD.left) / (this.width - PAD.left - PAD.right);
      const far = (i: number) => Math.abs(tenorAt(i, this.even) - at);
      this.point(TENORS.reduce((best, _, i) => (far(i) < far(best) ? i : best), 0));
    });
    svg.addEventListener('pointerleave', () => this.point(null));
    new ResizeObserver(() => dialog.open && this.render()).observe(svg);
  }

  open() {
    const today = isoDay(Date.now());
    if (today !== this.today || Date.now() - this.read > DAY / 24) {
      this.curves.delete(this.today);
      const others = this.shown.filter((s) => s.on !== this.today);
      this.today = today;
      this.shown = [
        { on: today, label: 'Latest', color: COLORS[0] },
        ...(others.length
          ? others
          : [
              { on: monthsBefore(today, 1), label: '1 month ago', color: COLORS[1] },
              { on: monthsBefore(today, 12), label: '1 year ago', color: COLORS[2] },
            ]),
      ];
    }
    this.day.max = today;
    this.dialog.showModal();
    this.render();
    void this.load();
  }

  private get chart() {
    return this.dialog.querySelector<SVGSVGElement>('.yc-chart')!;
  }

  private get day() {
    return this.dialog.querySelector<HTMLInputElement>('[name=day]')!;
  }

  private note(text: string) {
    this.dialog.querySelector('.yc-note')!.textContent = text;
  }

  private onClick(e: MouseEvent) {
    const target = e.target as HTMLElement;
    if (target === this.dialog || target.closest('[data-act=close]')) {
      this.dialog.close();
    } else if (target.closest('[data-act=add]')) {
      this.addDay();
    } else {
      const on = target.closest<HTMLElement>('[data-remove]')?.dataset.remove;
      if (on) {
        this.shown = this.shown.filter((s) => s.on !== on);
        this.render();
      }
    }
  }

  private onChange(input: HTMLInputElement | HTMLSelectElement) {
    if (input.name === 'scaled') {
      this.even = !(input as HTMLInputElement).checked;
      this.render();
    } else if (input.name === 'ago' && input.value) {
      const months = Number(input.value);
      this.add(monthsBefore(this.today, months), AGO.find((a) => a[1] === months)![0]);
      input.value = '';
    }
  }

  private addDay() {
    const { value } = this.day;
    if (!value) {
      this.note('Pick a day first.');
    } else if (!this.day.checkValidity()) {
      this.note(`Curves go from ${longDay(FIRST_DAY)} to today.`);
    } else {
      this.add(value, '');
    }
  }

  private add(on: string, label: string) {
    if (this.shown.some((s) => s.on === on)) {
      return;
    }
    if (this.shown.length === MAX_CURVES) {
      this.note('Remove a curve to add another.');
      return;
    }
    const color = COLORS.find((c) => this.shown.every((s) => s.color !== c))!;
    this.shown.push({ on, label, color });
    void this.load();
  }

  private async load() {
    const missing = this.shown.map((s) => s.on).filter((on) => !this.curves.has(on));
    if (missing.length) {
      this.note('Loading…');
      try {
        const res = await fetch(`/api/yields?on=${missing.join(',')}`);
        const body = (await res.json().catch(() => null)) as YieldCurve[] | { error?: string } | null;
        if (!res.ok || !Array.isArray(body)) {
          throw new Error((body as { error?: string } | null)?.error ?? `Yields request failed (${res.status})`);
        }
        missing.forEach((on) => this.curves.set(on, body.find((c) => c.on === on) ?? null));
        this.read = Date.now();
      } catch (e) {
        this.shown = this.shown.filter((s) => s.on === this.today || this.curves.has(s.on));
        this.render();
        this.note(e instanceof TypeError ? 'tickr’s server can’t be reached.' : e instanceof Error ? e.message : 'Yields couldn’t be loaded.');
        return;
      }
    }
    this.render();
  }

  private point(tenor: number | null) {
    if (tenor !== this.hover) {
      this.hover = tenor;
      this.render();
    }
  }

  private render() {
    const drawn = this.shown.flatMap((s) => {
      const curve = this.curves.get(s.on);
      return curve ? [{ ...s, curve }] : [];
    });
    this.note('Par yields from the US Treasury’s daily file, published each evening. A day without one shows the last before it.');
    this.dialog.querySelector('.yc-legend')!.innerHTML = drawn
      .map(
        ({ on, label, color, curve }) =>
          `<li><span class="yc-swatch" style="background:${color}"></span>${label ? `${escapeHtml(label)} <small>${longDay(curve.day)}</small>` : longDay(curve.day)}` +
          (on === this.today ? '' : `<button class="icon-btn" data-remove="${on}" aria-label="Remove ${longDay(curve.day)}">×</button>`) +
          '</li>',
      )
      .join('');
    this.dialog.querySelector('.yc-table')!.innerHTML = drawn.length
      ? `<table><thead><tr><th>Day</th>${TENORS.map((t, i) => `<th class="${i === this.hover ? 'on' : ''}">${t}</th>`).join('')}</tr></thead><tbody>${drawn
          .map(
            ({ color, curve }) =>
              `<tr><th scope="row"><span class="yc-swatch" style="background:${color}"></span>${longDay(curve.day)}</th>${curve.yields
                .map((y, i) => `<td class="${i === this.hover ? 'on' : ''}">${y === null ? '—' : y.toFixed(2)}</td>`)
                .join('')}</tr>`,
          )
          .join('')}</tbody></table>`
      : '';
    this.draw(drawn);
  }

  private draw(drawn: { color: string; on: string; curve: YieldCurve }[]) {
    const svg = this.chart;
    const width = Math.round(svg.getBoundingClientRect().width) || W;
    this.width = width;
    const height = width < 600 ? 240 : H;
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.style.height = `${height}px`;
    const values = drawn.flatMap((d) => d.curve.yields.filter((y) => y !== null));
    if (!values.length) {
      svg.innerHTML = '';
      return;
    }
    const ticks = yieldTicks(Math.min(...values), Math.max(...values));
    const [low, high] = [ticks[0], ticks.at(-1)!];
    const x = (i: number) => PAD.left + tenorAt(i, this.even) * (width - PAD.left - PAD.right);
    const y = (v: number) => PAD.top + ((high - v) / (high - low)) * (height - PAD.top - PAD.bottom);
    const grid = ticks
      .map(
        (v) =>
          `<line class="yc-grid" x1="${PAD.left}" x2="${width - PAD.right}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" />` +
          `<text x="${PAD.left - 6}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${v.toFixed(2)}%</text>`,
      )
      .join('');
    let edge = Infinity;
    let names = '';
    // From the long end, so a crowded axis loses its shortest bills' names first.
    for (let i = TENORS.length - 1; i >= 0; i--) {
      if (edge - x(i) >= 30) {
        names += `<text x="${x(i).toFixed(1)}" y="${height - 8}" text-anchor="middle">${TENORS[i]}</text>`;
        edge = x(i);
      }
    }
    const lines = drawn
      .map(({ color, on, curve }) => {
        const points = curve.yields.flatMap((v, i) => (v === null ? [] : [[x(i).toFixed(1), y(v).toFixed(1)]]));
        return (
          `<polyline points="${points.map((p) => p.join(',')).join(' ')}" fill="none" stroke="${color}" stroke-width="${on === this.today ? 2.5 : 1.5}" />` +
          points.map(([px, py]) => `<circle cx="${px}" cy="${py}" r="3" fill="${color}" />`).join('')
        );
      })
      .reverse()
      .join('');
    const cursor = this.hover === null ? '' : `<line class="yc-cursor" x1="${x(this.hover).toFixed(1)}" x2="${x(this.hover).toFixed(1)}" y1="${PAD.top}" y2="${height - PAD.bottom}" />`;
    svg.innerHTML = grid + names + cursor + lines;
  }
}
