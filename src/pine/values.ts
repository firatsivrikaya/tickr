// Pine's `na` is a single value shared by every type; NaN carries it here, so numeric code propagates it for free.
export const NA = NaN;

export const isNa = (v: unknown) => v === undefined || v === null || (typeof v === 'number' && v !== v);

export const truthy = (v: unknown) => v === true || (typeof v === 'number' && v === v && v !== 0);

export const num = (v: unknown): number => (typeof v === 'number' ? v : v === true ? 1 : v === false ? 0 : NaN);

export const PALETTE: Record<string, string> = {
  black: '#000000',
  white: '#ffffff',
  red: '#ef4f5f',
  green: '#26b67f',
  blue: '#5b8def',
  orange: '#f0883e',
  yellow: '#f0b429',
  purple: '#a78bfa',
  fuchsia: '#e05fa0',
  lime: '#7ed957',
  aqua: '#3fb6c6',
  teal: '#2fa4a9',
  navy: '#2b4a8b',
  maroon: '#9b2d3a',
  olive: '#8a8f3a',
  gray: '#8a93a3',
  silver: '#c3c9d4',
};

export function parseColor(c: unknown): [number, number, number, number] | null {
  if (typeof c !== 'string' || c[0] !== '#') {
    return null;
  }
  const n = c.length === 9 ? c : c.length === 7 ? `${c}ff` : null;
  if (!n) {
    return null;
  }
  return [0, 2, 4, 6].map((i) => parseInt(n.slice(1 + i, 3 + i), 16)) as [number, number, number, number];
}

const hex = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');

export const rgba = (r: number, g: number, b: number, a = 255) => `#${hex(r)}${hex(g)}${hex(b)}${hex(a)}`;

// Pine transparency runs 0 (opaque) to 100 (invisible).
export const alphaOf = (transp: number) => (Number.isNaN(transp) ? 255 : ((100 - Math.max(0, Math.min(100, transp))) / 100) * 255);

export function withTransparency(c: unknown, transp: number): unknown {
  const p = parseColor(c);
  if (!p) {
    return c;
  }
  return rgba(p[0], p[1], p[2], alphaOf(transp));
}

export function gradient(value: number, lo: number, hi: number, from: unknown, to: unknown): unknown {
  const a = parseColor(from);
  const b = parseColor(to);
  if (!a || !b || Number.isNaN(value)) {
    return NA;
  }
  const t = hi === lo ? 0 : Math.max(0, Math.min(1, (value - lo) / (hi - lo)));
  return rgba(a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t, a[3] + (b[3] - a[3]) * t);
}

export function formatNumber(v: number, format?: string): string {
  if (Number.isNaN(v)) {
    return 'NaN';
  }
  if (format === 'percent') {
    return `${(Math.round(v * 100) / 100).toString()}%`;
  }
  if (format === 'volume') {
    const abs = Math.abs(v);
    if (abs >= 1e9) {
      return `${(v / 1e9).toFixed(3)}B`;
    }
    if (abs >= 1e6) {
      return `${(v / 1e6).toFixed(3)}M`;
    }
    if (abs >= 1e3) {
      return `${(v / 1e3).toFixed(3)}K`;
    }
    return String(Math.round(v * 1000) / 1000);
  }
  if (format === 'mintick' || format === 'price') {
    return v.toFixed(2);
  }
  if (format && (format.includes('#') || format.includes('0'))) {
    const [, decimals = ''] = format.split('.');
    const fixed = (decimals.match(/0/g) ?? []).length;
    const max = decimals.replace(/[^#0]/g, '').length;
    const rounded = v.toFixed(max);
    if (max === fixed) {
      return rounded;
    }
    const trimmed = rounded.includes('.') ? rounded.replace(/0+$/, '') : rounded;
    const dot = trimmed.indexOf('.');
    const have = dot < 0 ? 0 : trimmed.length - dot - 1;
    if (have < fixed) {
      return v.toFixed(fixed);
    }
    return trimmed.endsWith('.') ? trimmed.slice(0, -1) : trimmed;
  }
  return String(Math.round(v * 1e10) / 1e10);
}

export function toText(v: unknown, format?: string): string {
  if (typeof v === 'number') {
    return formatNumber(v, format);
  }
  if (typeof v === 'boolean') {
    return v ? 'true' : 'false';
  }
  if (typeof v === 'string') {
    return v;
  }
  return 'NaN';
}
