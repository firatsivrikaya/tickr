export interface Theme {
  background: string;
  grid: string;
  preMarketBg: string;
  postMarketBg: string;
  overnightBg: string;
  border: string;
  text: string;
  textMuted: string;
  up: string;
  down: string;
  upText: string;
  downText: string;
  upVolume: string;
  downVolume: string;
  line: string;
  areaTop: string;
  areaBottom: string;
  crosshair: string;
  labelBg: string;
  labelText: string;
  drawing: string;
  holding: string;
  holdingLine: string;
  levels: string;
  alert: string;
  preMarket: string;
  postMarket: string;
  overnight: string;
}

export const darkTheme: Theme = {
  background: '#0a0a0b',
  grid: 'rgba(255, 255, 255, 0.045)',
  preMarketBg: 'rgba(255, 152, 0, 0.07)',
  postMarketBg: 'rgba(41, 98, 255, 0.09)',
  overnightBg: 'rgba(156, 106, 222, 0.09)',
  border: '#212126',
  text: '#d6d6da',
  textMuted: '#85858e',
  up: '#089981',
  down: '#f23645',
  upText: '#089981',
  downText: '#f23645',
  upVolume: 'rgba(8, 153, 129, 0.3)',
  downVolume: 'rgba(242, 54, 69, 0.3)',
  line: '#4c8dff',
  areaTop: 'rgba(76, 141, 255, 0.32)',
  areaBottom: 'rgba(76, 141, 255, 0.0)',
  crosshair: 'rgba(195, 201, 212, 0.45)',
  labelBg: '#2e2e35',
  labelText: '#f2f4f7',
  drawing: '#4c8dff',
  holding: '#ffeb3b',
  holdingLine: '#ffeb3b',
  levels: 'rgba(160, 174, 192, 0.35)',
  alert: '#f29b2e',
  preMarket: '#ff9800',
  postMarket: '#2962ff',
  overnight: '#9c6ade',
};

export const lightTheme: Theme = {
  background: '#ffffff',
  grid: 'rgba(30, 41, 59, 0.06)',
  preMarketBg: 'rgba(255, 152, 0, 0.08)',
  postMarketBg: 'rgba(41, 98, 255, 0.06)',
  overnightBg: 'rgba(142, 79, 214, 0.06)',
  border: '#e8e8ea',
  text: '#171719',
  textMuted: '#6b6b73',
  up: '#089981',
  down: '#f23645',
  upText: '#067462',
  downText: '#c22b37',
  upVolume: 'rgba(8, 153, 129, 0.25)',
  downVolume: 'rgba(242, 54, 69, 0.25)',
  line: '#2563eb',
  areaTop: 'rgba(37, 99, 235, 0.25)',
  areaBottom: 'rgba(37, 99, 235, 0.0)',
  crosshair: 'rgba(42, 49, 64, 0.4)',
  labelBg: '#2a3140',
  labelText: '#ffffff',
  drawing: '#2563eb',
  holding: '#fbc02d',
  holdingLine: '#b8860b',
  levels: 'rgba(42, 49, 64, 0.3)',
  alert: '#d97706',
  preMarket: '#ff9800',
  postMarket: '#2962ff',
  overnight: '#8e4fd6',
};

type Rgb = [number, number, number];

function channels(color: string): Rgb | null {
  const m = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(color);
  return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : null;
}

function luminance(rgb: Rgb) {
  const [r, g, b] = rgb.map((c) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function textOn(bg: string) {
  const rgb = channels(bg);
  return rgb && luminance(rgb) > 0.5 ? '#131722' : '#fff';
}

const MIN_CONTRAST = 1.8;
const GREY_SPREAD = 24;
const contrast = (a: number, b: number) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

function readable(color: string, theme: Theme) {
  const rgb = channels(color);
  const back = channels(theme.background);
  if (!rgb || !back) {
    return color;
  }
  const behind = luminance(back);
  if (contrast(luminance(rgb), behind) >= MIN_CONTRAST) {
    return color;
  }
  if (Math.max(...rgb) - Math.min(...rgb) < GREY_SPREAD) {
    return theme.text;
  }
  const step = behind > 0.5 ? -6 : 6;
  for (let shift = step; Math.abs(shift) < 256; shift += step) {
    const shifted = rgb.map((c) => Math.min(255, Math.max(0, c + shift))) as Rgb;
    if (contrast(luminance(shifted), behind) >= MIN_CONTRAST) {
      return `#${shifted.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
    }
  }
  return theme.text;
}

const readables = new WeakMap<Theme, Map<string, string>>();

export function legible(color: string, theme: Theme) {
  let known = readables.get(theme);
  if (!known) {
    known = new Map();
    readables.set(theme, known);
  }
  let seen = known.get(color);
  if (seen === undefined) {
    seen = readable(color, theme);
    known.set(color, seen);
  }
  return seen;
}
