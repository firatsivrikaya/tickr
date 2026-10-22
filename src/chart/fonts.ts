// The chart's canvases can't use CSS variables, so they follow the app's font through these.
// The operating system's own interface font, as most trading platforms use it.
export const SYSTEM_FONTS = '-apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, Ubuntu, sans-serif';

export let FONT_FAMILY = SYSTEM_FONTS;
export let FONT = `12px ${FONT_FAMILY}`;
export let FONT_BOLD = `600 12px ${FONT_FAMILY}`;
// The price scale's labels on a phone, where its width comes out of a narrow plot.
export let FONT_SMALL = `11px ${FONT_FAMILY}`;

export function setFontFamily(family: string) {
  FONT_FAMILY = family;
  FONT = `12px ${family}`;
  FONT_BOLD = `600 12px ${family}`;
  FONT_SMALL = `11px ${family}`;
}
