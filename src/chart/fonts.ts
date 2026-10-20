// The chart's canvases can't use CSS variables, so they follow the app's font through these.
export const SYSTEM_FONTS = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

export let FONT_FAMILY = SYSTEM_FONTS;
export let FONT = `11px ${FONT_FAMILY}`;
export let FONT_BOLD = `600 12px ${FONT_FAMILY}`;

export function setFontFamily(family: string) {
  FONT_FAMILY = family;
  FONT = `11px ${family}`;
  FONT_BOLD = `600 12px ${family}`;
}
