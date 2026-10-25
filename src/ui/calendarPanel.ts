import type { EconomicEvent } from '../../shared/calendar';
import { fetchCalendar } from '../data/calendar';
import { read, write } from '../storage';
import { escapeHtml } from './html';

const ALL_KEY = 'tickr:calendar:all';
const DAY = 86_400_000;
// A week back, for what just moved the market, and six weeks ahead.
const PAST_DAYS = 7;
const AHEAD_DAYS = 42;

const dayKey = (t: number) => new Date(t).toDateString();
const time = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

function dayName(t: number, now: number) {
  const key = dayKey(t);
  if (key === dayKey(now)) {
    return 'Today';
  }
  if (key === dayKey(now + DAY)) {
    return 'Tomorrow';
  }
  if (key === dayKey(now - DAY)) {
    return 'Yesterday';
  }
  return new Date(t).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

function until(t: number, now: number) {
  const m = Math.max(1, Math.round((t - now) / 60_000));
  if (m < 60) {
    return `in ${m}m`;
  }
  const h = Math.round(m / 60);
  return h < 48 ? `in ${h}h` : `in ${Math.round(h / 24)}d`;
}

// US releases and Fed decisions in local time, by day: the major ones, or every one tickr tracks.
export class CalendarPanel {
  private readonly root: HTMLElement;
  private all = read<boolean>(ALL_KEY) === true;

  constructor(root: HTMLElement) {
    this.root = root;
    root.addEventListener('click', (e) => {
      const pick = (e.target as HTMLElement).closest<HTMLElement>('[data-all]');
      if (pick) {
        this.all = pick.dataset.all === '1';
        write(ALL_KEY, this.all);
        void this.update();
      }
    });
  }

  async update() {
    if (!this.root.childElementCount) {
      this.root.innerHTML = '<p class="cal-note">Loading…</p>';
    }
    const calendar = await fetchCalendar();
    if (!calendar) {
      this.root.innerHTML = '<p class="cal-note">The economic calendar comes from tickr’s server, which isn’t answering.</p>';
      return;
    }
    const now = Date.now();
    const shown = calendar.events.filter(
      (e) => e.t >= now - PAST_DAYS * DAY && e.t <= now + AHEAD_DAYS * DAY && (this.all || e.importance === 3),
    );
    const next = shown.find((e) => e.t > now);
    const days = new Map<string, EconomicEvent[]>();
    for (const e of shown) {
      const key = dayKey(e.t);
      days.set(key, [...(days.get(key) ?? []), e]);
    }
    const row = (e: EconomicEvent) => {
      const dots = '●'.repeat(e.importance) + '○'.repeat(3 - e.importance);
      const soon = e === next ? `<span class="cal-soon">${until(e.t, now)}</span>` : '';
      return (
        `<li class="cal-row${e.t < now ? ' past' : ''}${e === next ? ' next' : ''}">` +
        `<span class="cal-time">${time(e.t)}</span>` +
        `<span class="cal-dots imp${e.importance}" title="${['Minor', 'Notable', 'Major'][e.importance - 1]}">${dots}</span>` +
        `<span class="cal-title">${escapeHtml(e.title)}${soon}</span>` +
        `<span class="cal-src">${e.source}</span></li>`
      );
    };
    const filter =
      `<div class="search-tabs cal-filter" role="group" aria-label="Which releases">` +
      `<button class="${this.all ? '' : 'active'}" data-all="0" aria-pressed="${!this.all}">Major</button>` +
      `<button class="${this.all ? 'active' : ''}" data-all="1" aria-pressed="${this.all}">All</button></div>`;
    const list = [...days.values()]
      .map((events) => `<h4>${dayName(events[0].t, now)}</h4><ul>${events.map(row).join('')}</ul>`)
      .join('');
    const labour = calendar.labour
      ? ''
      : '<p class="cal-note">CPI, the jobs report and other BLS releases need a contact address on the server: set ' +
        '<code>TICKR_SEC_CONTACT</code> to your email, which BLS asks automated clients to send.</p>';
    this.root.innerHTML =
      filter + labour + (list || '<p class="cal-note">Nothing scheduled in the next six weeks.</p>') +
      '<p class="cal-note">Times are local. Sources: BLS, BEA and the Federal Reserve.</p>';
  }
}
