import { join } from 'node:path';
import type { AlertEvent } from '../shared/alerts.ts';
import { parseQuiet, quietLeft, type QuietHours } from '../shared/quiet.ts';
import { JsonFile } from './jsonFile.ts';

interface Saved {
  hours: QuietHours | null;
  missed: AlertEvent[];
}

const MAX_MISSED = 100;
const LISTED = 15;

export function digest(missed: readonly AlertEvent[]): AlertEvent {
  if (missed.length === 1) {
    return missed[0];
  }
  const lines = missed.slice(-LISTED).map((e) => e.text);
  const more = missed.length - lines.length;
  return {
    alertId: 'quiet',
    symbol: '',
    text: `${missed.length} alerts during quiet hours`,
    price: 0,
    time: missed[missed.length - 1].time,
    message: (more ? [`${more} earlier`, ...lines] : lines).join('\n'),
  };
}

export class QuietGate {
  private readonly file: JsonFile<Saved>;
  private readonly saved: Saved;
  private readonly release: (event: AlertEvent) => unknown;
  private readonly now: () => number;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(dataDir: string, release: (event: AlertEvent) => unknown, now: () => number = Date.now) {
    this.file = new JsonFile(join(dataDir, 'quiet-hours.json'));
    const saved = this.file.read({ hours: null, missed: [] }) as Partial<Saved> | null;
    this.saved = { hours: parseQuiet(saved?.hours), missed: Array.isArray(saved?.missed) ? saved.missed : [] };
    this.release = release;
    this.now = now;
    this.wait();
  }

  get hours() {
    return this.saved.hours;
  }

  get quiet() {
    return quietLeft(this.saved.hours, this.now()) > 0;
  }

  async set(hours: QuietHours | null) {
    this.saved.hours = hours;
    this.wait();
    await this.file.write(this.saved);
  }

  hold(event: AlertEvent) {
    if (!this.quiet) {
      return false;
    }
    this.saved.missed = [...this.saved.missed, event].slice(-MAX_MISSED);
    void this.file.write(this.saved);
    this.wait();
    return true;
  }

  close() {
    clearTimeout(this.timer);
  }

  private wait() {
    clearTimeout(this.timer);
    if (!this.saved.missed.length) {
      return;
    }
    const left = quietLeft(this.saved.hours, this.now());
    if (left > 0) {
      this.timer = setTimeout(() => this.wait(), left * 60_000 - (this.now() % 60_000));
      this.timer.unref();
      return;
    }
    const { missed } = this.saved;
    this.saved.missed = [];
    void this.file.write(this.saved);
    this.release(digest(missed));
  }
}
