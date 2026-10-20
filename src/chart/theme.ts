export interface Theme {
  background: string;
  grid: string;
  extendedHours: string;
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
  extendedHours: 'rgba(106, 160, 255, 0.05)',
  border: '#232833',
  text: '#c3c9d4',
  textMuted: '#7a8394',
  up: '#26b67f',
  down: '#ef4f5f',
  upVolume: 'rgba(38, 182, 127, 0.28)',
  downVolume: 'rgba(239, 79, 95, 0.28)',
  line: '#4c8dff',
  areaTop: 'rgba(76, 141, 255, 0.32)',
  areaBottom: 'rgba(76, 141, 255, 0.0)',
  crosshair: 'rgba(195, 201, 212, 0.45)',
  labelBg: '#384050',
  labelText: '#f2f4f7',
  drawing: '#4c8dff',
  drawingSelected: '#f0b429',
  levels: 'rgba(160, 174, 192, 0.35)',
  alert: '#f29b2e',
  preMarket: '#e8833a',
  postMarket: '#a78bfa',
  overnight: '#60a5fa',
};

export const lightTheme: Theme = {
  background: '#ffffff',
  grid: 'rgba(30, 41, 59, 0.06)',
  extendedHours: 'rgba(31, 90, 214, 0.045)',
  border: '#e3e6eb',
  text: '#2a3140',
  textMuted: '#6b7383',
  up: '#139a68',
  down: '#d93848',
  upVolume: 'rgba(19, 154, 104, 0.25)',
  downVolume: 'rgba(217, 56, 72, 0.25)',
  line: '#2563eb',
  areaTop: 'rgba(37, 99, 235, 0.25)',
  areaBottom: 'rgba(37, 99, 235, 0.0)',
  crosshair: 'rgba(42, 49, 64, 0.4)',
  labelBg: '#2a3140',
  labelText: '#ffffff',
  drawing: '#2563eb',
  drawingSelected: '#d97706',
  levels: 'rgba(42, 49, 64, 0.3)',
  alert: '#d97706',
  preMarket: '#c2410c',
  postMarket: '#7c3aed',
  overnight: '#2563eb',
};
