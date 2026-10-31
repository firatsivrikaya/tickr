import { monthIndex, type TimeZone } from './timeZone.ts';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_MS = 86_400_000;

export function pricePrecision(price: number) {
  const p = Math.abs(price);
  if (p === 0 || !Number.isFinite(p)) {
    return 2;
  }
  if (p >= 10) {
    return 2;
  }
  if (p >= 1) {
    return 4;
  }
  return Math.min(10, Math.ceil(-Math.log10(p)) + 3);
}

// toLocaleString builds a new Intl.NumberFormat on every call, which dominated crosshair frames; reuse one per precision.
const priceFormats = new Map<number, Intl.NumberFormat>();

export function formatPrice(price: number, precision: number) {
  if (!Number.isFinite(price)) {
    return '—';
  }
  if (Math.abs(price) < 0.5 * 10 ** -precision) {
    price = 0;
  }
  let format = priceFormats.get(precision);
  if (!format) {
    format = new Intl.NumberFormat('en-US', { minimumFractionDigits: precision, maximumFractionDigits: precision });
    priceFormats.set(precision, format);
  }
  return format.format(price);
}

// The digits a price step needs, which for 2.5 or 0.25 is one more than its size suggests.
export function stepPrecision(step: number) {
  for (let digits = 0; digits < 10; digits++) {
    const scaled = step * 10 ** digits;
    if (Math.abs(scaled - Math.round(scaled)) < 1e-9 * Math.max(1, scaled)) {
      return digits;
    }
  }
  return 10;
}

export function formatVolume(v: number) {
  const abs = Math.abs(v);
  if (abs >= 1e9) {
    return (v / 1e9).toFixed(2) + 'B';
  }
  if (abs >= 1e6) {
    return (v / 1e6).toFixed(2) + 'M';
  }
  if (abs >= 1e3) {
    return (v / 1e3).toFixed(2) + 'K';
  }
  return v.toFixed(abs < 10 ? 4 : 2);
}

const pad = (n: number) => String(n).padStart(2, '0');

const wall = (t: number, zone: TimeZone) => new Date(t + zone.offset(t));

export function formatCrosshairTime(t: number, intervalMs: number, zone: TimeZone) {
  const d = wall(t, zone);
  const date = `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} '${String(d.getUTCFullYear()).slice(2)}`;
  if (intervalMs >= DAY_MS) {
    return date;
  }
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  return intervalMs < 60_000 ? `${date}  ${time}:${pad(d.getUTCSeconds())}` : `${date}  ${time}`;
}

type Step = { ms: number } | { months: number };

const H = 3_600_000;
const STEPS: Step[] = [
  { ms: 1000 },
  { ms: 5000 },
  { ms: 10_000 },
  { ms: 15_000 },
  { ms: 30_000 },
  { ms: 60_000 },
  { ms: 2 * 60_000 },
  { ms: 5 * 60_000 },
  { ms: 10 * 60_000 },
  { ms: 15 * 60_000 },
  { ms: 30 * 60_000 },
  { ms: H },
  { ms: 2 * H },
  { ms: 3 * H },
  { ms: 4 * H },
  { ms: 6 * H },
  { ms: 12 * H },
  { ms: DAY_MS },
  { ms: 2 * DAY_MS },
  { ms: 7 * DAY_MS },
  { ms: 14 * DAY_MS },
  { months: 1 },
  { months: 3 },
  { months: 6 },
  { months: 12 },
  { months: 24 },
  { months: 60 },
];

const stepMs = (s: Step) => ('ms' in s ? s.ms : s.months * 30 * DAY_MS);

export function chooseTimeStep(barSpacing: number, intervalMs: number, minPx = 90): Step {
  const minDuration = (minPx / barSpacing) * intervalMs;
  return STEPS.find((s) => stepMs(s) >= minDuration && stepMs(s) >= intervalMs) ?? STEPS[STEPS.length - 1];
}

// Runs once per visible bar, so it reads the zone's cached offset and never allocates.
export function timeBucket(t: number, step: Step, zone: TimeZone) {
  const local = t + zone.offset(t);
  if ('months' in step) {
    return Math.floor(monthIndex(Math.floor(local / DAY_MS)) / step.months);
  }
  // Weekly buckets: shift so they start on Monday (epoch was a Thursday).
  const shift = step.ms >= 7 * DAY_MS ? 3 * DAY_MS : 0;
  return Math.floor((local + shift) / step.ms);
}

export function formatTimeTick(t: number, step: Step, zone: TimeZone, newDay = false) {
  const d = wall(t, zone);
  const isYear = d.getUTCMonth() === 0 && d.getUTCDate() === 1;
  if ('months' in step) {
    return d.getUTCMonth() === 0 ? String(d.getUTCFullYear()) : MONTHS[d.getUTCMonth()];
  }
  if (step.ms >= DAY_MS) {
    if (isYear) {
      return String(d.getUTCFullYear());
    }
    if (d.getUTCDate() === 1) {
      return MONTHS[d.getUTCMonth()];
    }
    return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  }
  if (newDay || (d.getUTCHours() === 0 && d.getUTCMinutes() === 0)) {
    return isYear ? String(d.getUTCFullYear()) : `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  }
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  return step.ms < 60_000 ? `${time}:${pad(d.getUTCSeconds())}` : time;
}

export function formatDuration(ms: number) {
  if (ms < 60_000) {
    return `${Math.round(ms / 1000)}s`;
  }
  const minutes = Math.round(ms / 60_000);
  const units: [string, number][] = [
    ['d', 1440],
    ['h', 60],
    ['m', 1],
  ];
  const parts: string[] = [];
  let rest = minutes;
  for (const [name, size] of units) {
    const n = Math.floor(rest / size);
    if (n > 0 && parts.length < 2) {
      parts.push(`${n}${name}`);
    }
    rest -= n * size;
  }
  return parts.join(' ') || '0m';
}
