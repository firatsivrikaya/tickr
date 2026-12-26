import { withAlpha, type DashStyle } from './drawings';
import { darkTheme, legible, lightTheme, textOn, type Theme } from './theme';

export const LOOK_COLORS = [
  'bodyUp',
  'bodyDown',
  'borderUp',
  'borderDown',
  'wickUp',
  'wickDown',
  'background',
  'vertGrid',
  'horzGrid',
  'crosshair',
] as const;
export type LookColor = (typeof LOOK_COLORS)[number];
export type LookColors = Partial<Record<LookColor, string>>;
export type ThemeName = 'dark' | 'light';

export interface ChartLook {
  colors: Record<ThemeName, LookColors>;
  vertGrid: boolean;
  horzGrid: boolean;
  crosshair: DashStyle;
  priceLine: boolean;
  symbolLabel: boolean;
  previousClose: boolean;
  highLow: boolean;
  plusButton: boolean;
}

export interface CandleColors {
  body: string;
  border: string;
  wick: string;
}

export interface ChartTheme extends Theme {
  candleUp: CandleColors;
  candleDown: CandleColors;
  barUp: string;
  barDown: string;
  vertGrid: string;
  horzGrid: string;
}

export const defaultLook = (): ChartLook => ({
  colors: { dark: {}, light: {} },
  vertGrid: true,
  horzGrid: true,
  crosshair: 'dashed',
  priceLine: true,
  symbolLabel: true,
  previousClose: false,
  highLow: false,
  plusButton: true,
});

const isHex = (v: unknown): v is string => typeof v === 'string' && /^#[\da-f]{6}$/i.test(v);
const fieldsOf = (v: unknown) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});

function parseColors(raw: unknown): LookColors {
  const stored = fieldsOf(raw);
  return Object.fromEntries(LOOK_COLORS.filter((k) => isHex(stored[k])).map((k) => [k, stored[k]]));
}

export function parseLook(raw: unknown): ChartLook {
  const stored = fieldsOf(raw);
  const colors = fieldsOf(stored.colors);
  const { crosshair } = stored;
  return {
    colors: { dark: parseColors(colors.dark), light: parseColors(colors.light) },
    vertGrid: stored.vertGrid !== false,
    horzGrid: stored.horzGrid !== false,
    crosshair: crosshair === 'solid' || crosshair === 'dotted' ? crosshair : 'dashed',
    priceLine: stored.priceLine !== false,
    symbolLabel: stored.symbolLabel !== false,
    previousClose: stored.previousClose === true,
    highLow: stored.highLow === true,
    plusButton: stored.plusButton !== false,
  };
}

export function themed(name: ThemeName, look: ChartLook): ChartTheme {
  const own = look.colors[name];
  const plain = name === 'dark' ? darkTheme : lightTheme;
  const base = !own.background ? plain : textOn(own.background) === '#fff' ? darkTheme : lightTheme;
  const theme: Theme = {
    ...base,
    background: own.background ?? plain.background,
    crosshair: own.crosshair ?? base.crosshair,
  };
  const candle = (body: string, border?: string, wick?: string): CandleColors => {
    const outline = legible(body, theme);
    return { body, border: border ?? outline, wick: wick ?? outline };
  };
  const barUp = legible(own.bodyUp ?? base.up, theme);
  const barDown = legible(own.bodyDown ?? base.down, theme);
  const volumeAlpha = base === darkTheme ? 0.3 : 0.25;
  return {
    ...theme,
    upVolume: withAlpha(barUp, volumeAlpha),
    downVolume: withAlpha(barDown, volumeAlpha),
    candleUp: candle(own.bodyUp ?? base.up, own.borderUp, own.wickUp),
    candleDown: candle(own.bodyDown ?? base.down, own.borderDown, own.wickDown),
    barUp,
    barDown,
    vertGrid: own.vertGrid ?? base.grid,
    horzGrid: own.horzGrid ?? base.grid,
  };
}

function solid(color: string, background: string) {
  const m = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(color);
  if (!m) {
    return color;
  }
  const alpha = Number(m[4]);
  const channel = (k: number) => {
    const behind = parseInt(background.slice(2 * k - 1, 2 * k + 1), 16);
    return Math.round(Number(m[k]) * alpha + behind * (1 - alpha)).toString(16).padStart(2, '0');
  };
  return `#${channel(1)}${channel(2)}${channel(3)}`;
}

export function shownColors(name: ThemeName, look: ChartLook): Record<LookColor, string> {
  const t = themed(name, look);
  return {
    bodyUp: t.candleUp.body,
    bodyDown: t.candleDown.body,
    borderUp: t.candleUp.border,
    borderDown: t.candleDown.border,
    wickUp: t.candleUp.wick,
    wickDown: t.candleDown.wick,
    background: t.background,
    vertGrid: solid(t.vertGrid, t.background),
    horzGrid: solid(t.horzGrid, t.background),
    crosshair: solid(t.crosshair, t.background),
  };
}
