// The golden angle spreads repeat copies of an indicator around the colour wheel without two landing close.
const STEP = 137.5;

function rgbOf(color: string): [number, number, number, number] | null {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((d) => d + d).join('') : hex;
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
    return [r, g, b, full.length === 8 ? parseInt(full.slice(6), 16) / 255 : 1];
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)$/i.exec(color);
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])] : null;
}

export function shiftHue(color: string, degrees: number) {
  const parsed = rgbOf(color);
  if (!parsed || degrees % 360 === 0) {
    return color;
  }
  const [r, g, b] = parsed.slice(0, 3).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) {
    return color;
  }
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = (max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60;
  const hue = (((h + degrees) % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const [r1, g1, b1] = hue < 60 ? [c, x, 0] : hue < 120 ? [x, c, 0] : hue < 180 ? [0, c, x] : hue < 240 ? [0, x, c] : hue < 300 ? [x, 0, c] : [c, 0, x];
  const m = l - c / 2;
  const [R, G, B] = [r1, g1, b1].map((v) => Math.round((v + m) * 255));
  return `rgba(${R}, ${G}, ${B}, ${parsed[3]})`;
}

// A hue for one more copy of an indicator already on the chart, so the copies can be told apart; the first copy
// keeps the indicator's own colours.
export function repeatHue(hues: (number | undefined)[]) {
  if (hues.length === 0) {
    return undefined;
  }
  const used = new Set(hues.map((h) => h ?? 0));
  let k = 1;
  while (used.has((k * STEP) % 360)) {
    k++;
  }
  return (k * STEP) % 360;
}
