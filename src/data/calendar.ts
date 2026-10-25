import type { EconomicEvent } from '../../shared/calendar';

export interface Calendar {
  events: EconomicEvent[];
  // Whether the server can get BLS's releases (CPI, jobs), which need a contact address configured.
  labour: boolean;
}

// Schedules change a few times a year, so one copy an hour is plenty; null without tickr's server.
const REFRESH_MS = 60 * 60_000;
let cached: { at: number; calendar: Promise<Calendar | null> } | null = null;

export function fetchCalendar(): Promise<Calendar | null> {
  if (!cached || Date.now() - cached.at > REFRESH_MS) {
    const calendar = fetch('/api/calendar')
      .then((r) => (r.ok ? (r.json() as Promise<Calendar>) : null))
      .catch(() => null)
      .then((c) => {
        // Asked again next time rather than an hour later.
        if (!c) {
          cached = null;
        }
        return c;
      });
    cached = { at: Date.now(), calendar };
  }
  return cached.calendar;
}
