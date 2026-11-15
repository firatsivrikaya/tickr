export interface Theme {
  background: string;
  grid: string;
  // Backgrounds of the pre-market, after-hours and overnight bars, faint tints of their tags' colours.
  preMarketBg: string;
  postMarketBg: string;
  overnightBg: string;
  border: string;
  text: string;
  textMuted: string;
  up: string;
  down: string;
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
  // A tag's fill can be brighter than a thin line can be and still show on the background.
  holdingLine: string;
  drawingSelected: string;
  levels: string;
  alert: string;
  preMarket: string;
  postMarket: string;
  overnight: string;
}

export const darkTheme: Theme = {
  background: '#0e1116',
  grid: 'rgba(160, 174, 192, 0.07)',
  preMarketBg: 'rgba(255, 152, 0, 0.07)',
  postMarketBg: 'rgba(41, 98, 255, 0.09)',
  overnightBg: 'rgba(156, 106, 222, 0.09)',
  border: '#232833',
  text: '#c3c9d4',
  textMuted: '#7a8394',
  up: '#089981',
  down: '#f23645',
  upVolume: 'rgba(8, 153, 129, 0.3)',
  downVolume: 'rgba(242, 54, 69, 0.3)',
  line: '#4c8dff',
  areaTop: 'rgba(76, 141, 255, 0.32)',
  areaBottom: 'rgba(76, 141, 255, 0.0)',
  crosshair: 'rgba(195, 201, 212, 0.45)',
  labelBg: '#384050',
  labelText: '#f2f4f7',
  drawing: '#4c8dff',
  holding: '#ffeb3b',
  holdingLine: '#ffeb3b',
  drawingSelected: '#f0b429',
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
  border: '#e3e6eb',
  text: '#2a3140',
  textMuted: '#6b7383',
  up: '#089981',
  down: '#f23645',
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
  drawingSelected: '#d97706',
  levels: 'rgba(42, 49, 64, 0.3)',
  alert: '#d97706',
  preMarket: '#ff9800',
  postMarket: '#2962ff',
  overnight: '#8e4fd6',
};

// White reads on the tag colours, except light ones such as the dark theme's yellow holding tag, which take dark text.
export function textOn(bg: string) {
  const m = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(bg);
  if (!m) {
    return '#fff';
  }
  const lin = (hex: string) => {
    const c = parseInt(hex, 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(m[1]) + 0.7152 * lin(m[2]) + 0.0722 * lin(m[3]) > 0.5 ? '#131722' : '#fff';
}
