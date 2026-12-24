// A canvas that writes down what is drawn on it, a line for each mark, the way chart/examples/scenes.rs writes the Rust chart's out.
export function color(css, alpha = 1) {
  if (typeof css !== 'string') return css;
  let m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)$/.exec(css);
  let c;
  if (m) c = [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]];
  else {
    let h = css.slice(1);
    if (h.length === 3) h = [...h].map((x) => x + x).join('');
    c = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    c.push(h.length === 8 ? parseInt(h.slice(6), 16) / 255 : 1);
  }
  const a = Math.round(c[3] * 255);
  if (!a) return '0,0,0,0';
  return `${c[0]},${c[1]},${c[2]},${Math.round(a * alpha)}`;
}

class Path {
  constructor(from) { this.v = from ? [...from.v] : []; }
  add(at, verb, ...n) { this.v.push([verb, at, ...n]); }
}
const verbs = {
  moveTo: (p, o, x, y) => p.v.push(['M', x + o.x, y + o.y]),
  lineTo: (p, o, x, y) => p.v.push([p.v.length ? 'L' : 'M', x + o.x, y + o.y]),
  quadraticCurveTo: (p, o, a, b, x, y) => p.v.push(['Q', a + o.x, b + o.y, x + o.x, y + o.y]),
  closePath: (p) => p.v.push(['Z']),
  arc: (p, o, x, y, r, a, b, back) => p.v.push(['A', x + o.x, y + o.y, r, r, a, b, back ? 1 : 0]),
  ellipse: (p, o, x, y, rx, ry, _, a, b) => p.v.push(['A', x + o.x, y + o.y, rx, ry, a, b, 0]),
  rect: (p, o, x, y, w, h) => p.v.push(['B', x + o.x, y + o.y, w, h]),
  roundRect: (p, o, x, y, w, h, r) => p.v.push(['R', x + o.x, y + o.y, w, h, r]),
};
const NONE = { x: 0, y: 0 };
globalThis.Path2D = class extends Path {};
for (const [name, f] of Object.entries(verbs)) globalThis.Path2D.prototype[name] = function (...a) { f(this, NONE, ...a); };

const n = (v) => String(Math.round(v * 1000) / 1000);
const text = (p) => p.v.map(([k, ...a]) => [k, ...a.map(n)].join(' ')).join(' ');

export function recorder(dpr) {
  const lines = [];
  const pen = { fillStyle: '#000000', strokeStyle: '#000000', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter', globalAlpha: 1, font: '10px x', textAlign: 'left', textBaseline: 'alphabetic', dash: [], x: 0, y: 0, angle: 0, clip: null };
  let now = { ...pen }, saved = [], path = new Path();
  const where = () => (now.clip ? `[${now.clip.map(n).join(',')}${now.inPath ? ',p' : ''}]` : '[]');
  const moved = (p) => (now.x || now.y ? { v: p.v.map(([k, x, y, ...r]) => (k === 'Z' ? [k] : k === 'Q' ? [k, x + now.x, y + now.y, r[0] + now.x, r[1] + now.y] : [k, x + now.x, y + now.y, ...r])) } : p);
  const paint = (style) => (style?.stops ? `shade ${style.y0 + now.y} ${style.stops[0]} ${style.y1 + now.y} ${style.stops[1]}` : color(style, now.globalAlpha));
  const own = {
    fillRect: (x, y, w, h) => lines.push(`rect ${where()} ${paint(now.fillStyle)} ${n(x + now.x)} ${n(y + now.y)} ${n(w)} ${n(h)}`),
    strokeRect(x, y, w, h) { const p = new Path(); verbs.rect(p, now, x, y, w, h); own.stroke(p, true); },
    beginPath() { path = new Path(); },
    fill(p) { const q = p ? moved(p) : path; if (q.v.length) lines.push(`fill ${where()} ${paint(now.fillStyle)} ${text(q)}`); },
    stroke(p, done) {
      const q = p && !done ? moved(p) : (p ?? path);
      if (q.v.length) lines.push(`stroke ${where()} ${color(now.strokeStyle, now.globalAlpha)} ${n(now.lineWidth)} ${n(now.dash[0] ?? 0)} ${n(now.dash[1] ?? 0)} ${now.lineCap} ${now.lineJoin === 'round'} ${text(q)}`);
    },
    fillText(s, x, y) { own.letters('text', now.fillStyle, s, x, y); },
    strokeText(s, x, y) { own.letters('outline', now.strokeStyle, s, x, y); },
    letters(kind, style, s, x, y) {
      if (!s) return;
      const [, bold, size] = /^(600 )?([\d.]+)px/.exec(now.font);
      const [cos, sin] = [Math.cos(now.angle), Math.sin(now.angle)];
      lines.push(`${kind} ${where()} ${color(style, now.globalAlpha)} ${n(+size)} ${!!bold} ${now.textAlign} ${now.textBaseline} ${n(x * cos - y * sin + now.x)} ${n(x * sin + y * cos + now.y)} ${n(now.angle)} ${JSON.stringify(s)}`);
    },
    measureText: (s) => ({ width: s.length * 6 }),
    setLineDash: (d) => (now.dash = d),
    save: () => saved.push({ ...now }),
    restore: () => (now = saved.pop() ?? now),
    clip(p) {
      if (p) { now.inPath = true; return; }
      const [, x, y, w, h] = path.v[0];
      const c = now.clip ?? [-1e6, -1e6, 1e6, 1e6];
      now.clip = [Math.max(c[0], x), Math.max(c[1], y), Math.min(c[2], x + w), Math.min(c[3], y + h)];
    },
    setTransform(a, b, c, d, e, f) { now.x = e / dpr; now.y = f / dpr; now.angle = 0; },
    translate(x, y) { now.x += x; now.y += y; },
    rotate(a) { now.angle += a; },
    clearRect() {},
    drawImage: () => {},
    createLinearGradient: (x0, y0, x1, y1) => ({ y0, y1, stops: [], addColorStop(at, c) { this.stops.push(color(c)); } }),
    canvas: { get height() { return recorder.height; } },
  };
  for (const [name, f] of Object.entries(verbs)) own[name] = (...a) => f(path, now, ...a);
  const ctx = new Proxy(own, { get: (t, k) => (k in t ? t[k] : now[k]), set: (t, k, v) => { now[k] = v; return true; } });
  return { ctx, lines, color };
}
