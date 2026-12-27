import type { AlertCheck, Health } from '../../shared/health';
import { parseSymbol } from '../data/symbols';
import { dateText } from '../../shared/localeText';

export interface HealthSection {
  title: string;
  rows: { label: string; value: string; bad?: boolean }[];
}

const REFRESH_MS = 5000;
const KINDS: Record<AlertCheck['kind'], string> = { price: 'price', indicator: 'indicator', watchlist: 'watchlist', portfolio: 'value', news: 'earnings and news' };

export function since(t: number, now: number) {
  const s = Math.max(0, Math.round((now - t) / 1000));
  if (s < 60) {
    return `${s}s ago`;
  }
  if (s < 3600) {
    return `${Math.round(s / 60)}m ago`;
  }
  if (s < 48 * 3600) {
    return `${Math.round(s / 3600)}h ago`;
  }
  return dateText(t, 'en-US', { month: 'short', day: 'numeric' });
}

const subjectOf = (a: AlertCheck) => (a.kind === 'price' || a.kind === 'indicator' ? parseSymbol(a.subject).ticker : a.subject);

export function healthSections(h: Health): HealthSection[] {
  const { writes, alpaca } = h;
  return [
    { title: 'Server', rows: [{ label: 'Running', value: `started ${since(h.started, h.now)}` }] },
    {
      title: `Alerts (${h.alerts.length})`,
      rows: h.alerts.length
        ? h.alerts.map((a) => ({
            label: `${subjectOf(a)} · ${KINDS[a.kind]}`,
            value: a.checked === null ? 'not checked yet' : `checked ${since(a.checked, h.now)}`,
          }))
        : [{ label: 'None running', value: '' }],
    },
    {
      title: 'US stocks',
      rows: alpaca
        ? [
            { label: 'Alpaca calls, last minute', value: `${alpaca.lastMinute} of ${alpaca.limit}` },
            { label: 'Refused, last 10 minutes', value: String(alpaca.refused), bad: alpaca.refused > 0 },
          ]
        : [{ label: 'Alpaca', value: 'not connected' }],
    },
    {
      title: 'Economic data',
      rows: h.rates.length
        ? h.rates.map((r) => ({ label: r.series, value: `copied ${since(r.at, h.now)}` }))
        : [{ label: 'No series loaded yet', value: '' }],
    },
    {
      title: 'Disk',
      rows: writes.last
        ? [
            { label: 'Failed writes', value: String(writes.failed), bad: true },
            { label: writes.last.file, value: `${writes.last.error} (${since(writes.last.at, h.now)})`, bad: true },
          ]
        : [{ label: 'Failed writes', value: 'none' }],
    },
  ];
}

export class HealthDialog {
  private readonly body: HTMLElement;
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly dialog: HTMLDialogElement) {
    this.body = dialog.querySelector('.health-body')!;
    dialog.addEventListener('click', (e) => {
      if (e.target === dialog || (e.target as HTMLElement).closest('[data-done]')) {
        dialog.close();
      }
    });
    dialog.addEventListener('close', () => clearInterval(this.timer));
  }

  open() {
    this.body.textContent = 'Loading…';
    this.dialog.showModal();
    void this.load();
    this.timer = setInterval(() => void this.load(), REFRESH_MS);
  }

  private async load() {
    const health = await fetch('/api/health')
      .then((r) => (r.ok ? (r.json() as Promise<Health>) : null))
      .catch(() => null);
    if (!this.dialog.open) {
      return;
    }
    if (!health) {
      this.body.textContent = 'tickr’s server can’t be reached.';
      return;
    }
    this.body.replaceChildren(...healthSections(health).map((s) => this.section(s)));
  }

  private section({ title, rows }: HealthSection) {
    const section = document.createElement('section');
    const heading = document.createElement('h4');
    heading.textContent = title;
    const list = document.createElement('dl');
    for (const row of rows) {
      const label = document.createElement('dt');
      label.textContent = row.label;
      const value = document.createElement('dd');
      value.textContent = row.value;
      value.classList.toggle('bad', row.bad === true);
      list.append(label, value);
    }
    section.append(heading, list);
    return section;
  }
}
