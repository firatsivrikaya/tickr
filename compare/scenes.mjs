// The scenes draws.mjs draws: every chart style, every indicator, every drawing tool, and what a person does with them.
import { readdirSync, readFileSync } from 'node:fs';

const BUNDLED = 'ts/src/pine/bundled';
const HOUR = 3_600_000, DAY = 86_400_000, START = Date.UTC(2026, 0, 5);
let seed = 1;
const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

export function bars(n, { base = 100, start = START, ms = HOUR, wild = 0.01 } = {}) {
  let price = base;
  const cut = (v) => Number(v.toFixed(base < 1 ? 6 : 2));
  return Array.from({ length: n }, (_, i) => {
    const open = cut(price);
    price = Math.max(base * 0.2, price + (rand() - 0.5) * base * wild);
    const close = cut(price);
    return { time: start + i * ms, open, high: cut(Math.max(open, close) + rand() * base * wild * 0.4), low: cut(Math.min(open, close) - rand() * base * wild * 0.4), close, volume: Math.round(rand() * 90000 + 1000) };
  });
}

const scene = (name, more = {}) => {
  seed = 1 + [...name].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 1e6, 7);
  const s = {
    name, w: 1100, h: 700, dpr: 1, dark: false, look: {}, interval: '1h', ms: HOUR, style: 'candles', volume: true, mode: 'linear', box: 0,
    indicators: [], drawings: [], comparisons: [], alerts: [], trades: [], marks: [], events: [], sessions: [], bells: [], liquidations: [], books: [], steps: [], extended: null, change: null, funding: null, footprint: null, countdown: false, ...more,
  };
  s.bars ??= bars(300, { ms: s.ms, ...more.make });
  return s;
};

const STYLES = ['candles', 'hollow', 'volcandles', 'heikin', 'bars', 'highlow', 'line', 'linemarkers', 'stepline', 'area', 'hlcarea', 'baseline', 'columns', 'renko', 'linebreak', 'range', 'kagi', 'pnf', 'tpo'];
export const ONE = ['crossline', 'arrowup', 'arrowdown', 'pricelabel', 'flag', 'anchoredvp'];
export const SHAPES = { infoline: 2, trendangle: 2, crossline: 1, flattop: 3, disjoint: 3, schiff: 3, modschiff: 3, circle: 2, rotrect: 3, arc: 3, curve: 3, doublecurve: 4, path: 5, polyline: 4, arrowmarker: 2, arrowup: 1, arrowdown: 1, datepricerange: 2, pricelabel: 1, flag: 1, fibchannel: 3, fibtimezone: 2, fibfan: 2, fibtime: 3, fibcircles: 2, fibspiral: 2, fibarcs: 2, fibwedge: 3, pitchfan: 3, gannbox: 2, gannsquare: 2, gannfan: 2, regression: 2, anchoredvp: 1, forecast: 2, sector: 3, pricenote: 2, xabcd: 5, cypher: 5, abcd: 4, headshoulders: 7, trianglepattern: 4, threedrives: 7, elliottimpulse: 6, elliottcorrection: 4, elliotttriangle: 6, elliottdouble: 4, elliotttriple: 6, cyclic: 2, timecycles: 2, sineline: 2, gannfixed: 2, ghostfeed: 4, barspattern: 2 };
const TWO = ['trend', 'ray', 'extended', 'arrow', 'rect', 'ellipse', 'fib', 'measure', 'pricerange', 'daterange', 'vprofile', 'channel'];
const at = (i) => START + i * HOUR;
const spots = [[215, 101], [240, 97], [255, 103], [262, 98.5], [270, 104], [280, 99], [288, 102]];
const flat = (n) => spots.slice(0, n).flatMap(([i, p]) => [at(i), p]);

export function scenes(indicators, addScript) {
  const out = [];
  for (const style of STYLES) {
    out.push(scene(`style ${style}`, { style, steps: [['move', 500, 200]] }));
    out.push(scene(`style ${style} close up`, { style, dark: true, dpr: 1.5, steps: [['wheel', 600, 0, -900], ['move', 300, 300]] }));
    out.push(scene(`style ${style} live`, { style, bars: bars(120), steps: bars(6, { start: at(119), base: 101, wild: 0.03 }).map((b) => ['bar', b]) }));
    out.push(scene(`style ${style} older`, { style, bars: bars(150), steps: [['wheel', 500, -400, 0], ['older', bars(200, { start: START - 200 * HOUR })]] }));
  }
  for (const [name, more] of Object.entries({
    empty: { bars: [] }, one: { make: {}, bars: bars(1) }, dear: { make: { base: 91234 } }, cheap: { make: { base: 0.0004321 } }, narrow: { w: 380, h: 640 }, tiny: { w: 200, h: 120 },
    minutes: { interval: '1m', ms: 60_000 }, days: { interval: '1d', ms: DAY }, weeks: { interval: '1w', ms: 7 * DAY }, seconds: { interval: '5s', ms: 5000 },
    log: { mode: 'log', make: { wild: 0.1 } }, percent: { mode: 'percent' }, novolume: { volume: false }, zoomed: { steps: [['wheel', 700, 0, 1500]] },
    look: { look: { colors: { dark: {}, light: { bodyUp: '#ffffff', borderUp: '#111111', wickUp: '#222222', background: '#fdf6e3', vertGrid: '#dddddd', crosshair: '#ff0000' } }, crosshair: 'dotted', priceLine: false, symbolLabel: false, horzGrid: false }, steps: [['move', 400, 100]] },
    countdown: { countdown: true, bars: bars(200, { start: Date.UTC(2026, 1, 20, 12) - 199 * HOUR - 1_800_000 }) },
  })) out.push(scene(`chart ${name}`, more));

  for (const d of indicators) {
    out.push(scene(`study ${d.id}`, { indicators: [{ uid: 'a', id: d.id, params: {} }], steps: [['move', 700, 300]] }));
    out.push(scene(`study ${d.id} live`, { indicators: [{ uid: 'a', id: d.id, params: {} }], dark: true, bars: bars(260), steps: [['wheel', 700, 0, -500], ...bars(3, { start: at(259), base: 99 }).map((b) => ['bar', b])] }));
  }
  const rsi = { uid: 'r', id: 'rsi', params: {} }, macd = { uid: 'm', id: 'macd', params: {} }, ema = { uid: 'e', id: 'ema', params: { length: 20 } };
  out.push(scene('panes', { indicators: [ema, rsi, macd], steps: [['move', 500, 600]] }));
  out.push(scene('panes hidden', { indicators: [ema, { ...rsi, hidden: true }, macd, { ...ema, uid: 'f', hidden: true }], steps: [['move', 500, 600]] }));
  out.push(scene('panes sized', { indicators: [rsi, { ...macd, size: 0.4 }] }));
  out.push(scene('panes dragged', { indicators: [rsi, macd], steps: [['down', 300, 408], ['move', 300, 340], ['up', 300, 340], ['down', 300, 538], ['move', 300, 500], ['up', 300, 500]] }));
  out.push(scene('panes reading', { indicators: [rsi, { uid: 'x', id: 'ema', params: { length: 9 }, sources: { source: { uid: 'r', line: 0 } } }] }));
  out.push(scene('styled study', { indicators: [{ ...rsi, styles: [{ color: '#ff0000', width: 3 }], levels: [{ value: 80, color: '#00ff00' }, { hidden: true }], fills: { band: { color: '#0000ff' }, gradientHidden: true }, hue: 90 }, { uid: 'b', id: 'bb', params: {}, styles: [{ hidden: true }], hue: 137.5 }] }));
  out.push(scene('longer study', { interval: '1h', indicators: [{ uid: 'l', id: 'ema', params: { length: 5 }, timeframe: '4h' }] }));
  out.push(scene('framed study', { indicators: [{ ...ema, frames: { from: '4h' } }, { ...ema, uid: 'z', frames: { to: '1h' } }] }));

  const script = (name, source, more = {}) => {
    const made = addScript(name, source);
    out.push(scene(`script ${name}`, { scripts: [made], indicators: [{ uid: 's', id: made.id, params: {} }], steps: [['move', 700, 300]], ...more }));
  };
  for (const f of readdirSync(BUNDLED).filter((x) => x.endsWith('.pine') && !x.startsWith('library'))) {
    const source = readFileSync(`${BUNDLED}/${f}`, 'utf8');
    // JavaScript's logarithm is off in the last digit, which this one's levels hang on.
    if (!/^import /m.test(source)) script(f.slice(0, -5), source.replace('_log ? log(_src)', '_log ? (_src)'), { bars: bars(400, { wild: 0.02 }) });
  }
  const shapes = ['none', 'xcross', 'cross', 'triangleup', 'triangledown', 'flag', 'circle', 'arrowup', 'arrowdown', 'label_up', 'label_down', 'label_left', 'label_right', 'label_lower_left', 'label_lower_right', 'label_upper_left', 'label_upper_right', 'label_center', 'square', 'diamond', 'text_outline'];
  script('labels', `//@version=5\nindicator("t", overlay = true)\nif barstate.islast\n${shapes.map((x, i) => `    label.new(bar_index - ${i * 6}, close + ${i % 5 - 2}, "a ${x}\\nb", style = label.style_${x}, color = color.new(color.blue, ${i * 4}), textcolor = color.${i % 2 ? 'white' : 'red'}, size = size.${['auto', 'tiny', 'small', 'normal', 'large', 'huge'][i % 6]}, textalign = text.align_${['left', 'center', 'right'][i % 3]}${i % 4 === 3 ? ', yloc = yloc.abovebar' : ''})`).join('\n')}`);
  script('lines', `//@version=5\nindicator("t", overlay = true)\nif barstate.islast\n${['solid', 'dashed', 'dotted', 'arrow_left', 'arrow_right', 'arrow_both'].flatMap((x, i) => ['none', 'left', 'right', 'both'].map((e, k) => `    line.new(bar_index - ${20 + i * 9 + k}, close - ${i}, bar_index - ${k * 5}, close + ${k}, color = color.red, width = ${i % 3 + 1}, style = line.style_${x}, extend = extend.${e})`)).join('\n')}\n    line.new(time - 86400000, 99, time + 7200000, 101, xloc = xloc.bar_time)\n    line.new(bar_index, 1, bar_index, 2, extend = extend.both)`);
  script('boxes', `//@version=5\nindicator("t", overlay = true)\nif barstate.islast\n${['none', 'left', 'right', 'both'].map((e, k) => `    box.new(bar_index - ${30 + k * 9}, close + ${k + 1}, bar_index - ${k * 6}, close - ${k}, border_color = color.green, border_width = ${k}, border_style = line.style_${['solid', 'dashed', 'dotted', 'solid'][k]}, extend = extend.${e}, bgcolor = color.new(color.orange, 80), text = "box ${k}", text_halign = text.align_${['left', 'center', 'right', 'left'][k]}, text_valign = text.align_${['top', 'center', 'bottom', 'bottom'][k]}, text_size = size.small)`).join('\n')}`);
  const places = ['top_left', 'top_center', 'top_right', 'middle_left', 'middle_center', 'middle_right', 'bottom_left', 'bottom_center', 'bottom_right'];
  script('tables', `//@version=5\nindicator("t", overlay = true)\nif barstate.islast\n${places.map((x, i) => `    t${i} = table.new(position.${x}, 3, 2, bgcolor = color.new(color.gray, 70), frame_color = color.black, frame_width = ${i % 3}, border_color = color.red, border_width = ${i % 2})\n    table.cell(t${i}, 0, 0, "head\\ntwo", text_halign = text.align_left)\n    table.cell(t${i}, 1, 0, "b", bgcolor = color.yellow, text_size = size.large)\n    table.cell(t${i}, 1, 1, "lower", text_valign = text.align_bottom)\n    table.cell(t${i}, 2, 1, "x", text_halign = text.align_right)${i % 2 ? `\n    table.merge_cells(t${i}, 0, 0, 1, 0)` : ''}`).join('\n')}`);
  script('plots', `//@version=5\nindicator("t")\na = plot(close, "a", color = close > open ? color.green : color.red, linewidth = 3)\nb = plot(sma(close), "b", style = plot.style_stepline)\nplot(high, style = plot.style_cross)\nplot(low, style = plot.style_circles, linewidth = 4)\nplot(close > 100 ? close : na, style = plot.style_linebr)\nplot(close, style = plot.style_areabr, color = color.new(color.blue, 80))\nplot(close - open, style = plot.style_columns, offset = 3)\nfill(a, b, color = close > open ? color.new(color.green, 80) : na)\nhline(101)\nbgcolor(close > open ? color.new(color.lime, 90) : na)\nplotshape(close > open, style = shape.labelup, text = "up", location = location.belowbar, color = color.green)\nplotshape(close < open, style = shape.triangledown)\nplotchar(close > 101, char = "x")`.replace('sma(close)', 'ta.sma(close, 5)'));
  script('shades', `//@version=5\nindicator("t")\nm = ta.sma(close, 9)\na = plot(close)\nb = plot(m)\nfill(a, b, close, m, color.new(color.green, 20), color.new(color.red, 60))`);
  script('barcolor', `//@version=5\nindicator("t", overlay = true)\nbarcolor(close > open ? color.purple : close < close[1] ? color.orange : na)`);
  script('barcolor hollow', `//@version=5\nindicator("t", overlay = true)\nbarcolor(close > open ? color.purple : close < close[1] ? color.orange : na)`, { style: 'hollow' });

  const styles = [{}, { color: '#ff9900', width: 3, dash: 'dashed' }, { dash: 'dotted' }];
  const put = (name, d, more = {}) => {
    out.push(scene(`drawing ${name}`, { drawings: [{ id: 'd', ...d }], ...more }));
    out.push(scene(`drawing ${name} styled`, { drawings: [{ id: 'd', ...d, style: styles[1] }], dark: true, steps: [['down', 700, 350], ['up', 700, 350]], ...more }));
    out.push(scene(`drawing ${name} dotted`, { drawings: [{ id: 'd', ...d, style: styles[2], locked: true }], steps: [['move', 760, 300]], ...more }));
  };
  put('hline', { kind: 'hline', price: 101, label: 'A level', labelH: 'left' });
  put('hray', { kind: 'hray', time: at(230), price: 99, label: 'From here', labelV: 'bottom' });
  put('vline', { kind: 'vline', time: at(260), label: 'Then' });
  put('avwap', { kind: 'avwap', time: at(200) });
  for (const kind of TWO) {
    put(kind, { kind, t1: at(230), p1: 98, t2: at(275), p2: 103, ...(kind === 'channel' ? { offset: 2 } : {}) });
    out.push(scene(`drawing ${kind} back`, { drawings: [{ id: 'd', kind, t1: at(280), p1: 103, t2: at(210), p2: 97, ...(kind === 'channel' ? { offset: -1.5 } : {}), label: 'Back', style: { stats: ['price', 'percent', 'bars', 'angle'], ends: ['arrow', 'arrow'] } }] }));
  }
  for (const kind of ['triangle', 'fibext', 'pitchfork']) put(kind, { kind, t1: at(220), p1: 97, t2: at(250), p2: 104, t3: at(270), p3: 99 });
  for (const kind of ['brush', 'highlighter']) put(kind, { kind, points: flat(7) });
  for (const [kind, n] of Object.entries(SHAPES)) put(kind, { kind, points: flat(n), ...(kind === 'barspattern' ? { bars: [0, 1, -1, 0.5, 0.5, 2, 0, 1.5, 1.5, 1.8, -0.5, 0] } : {}) });
  for (const kind of ['text', 'pin', 'signpost', 'comment', 'table', 'icon']) put(kind, { kind, t: at(250), p: 100, text: kind === 'table' ? 'One | Two\nthree | four | five' : kind === 'icon' ? '★' : 'Some words\non two lines' });
  put('callout', { kind: 'callout', t: at(240), p: 99, bt: at(265), bp: 103, text: 'Look here' });
  for (const kind of ['long', 'short']) {
    const s = kind === 'long' ? 1 : -1;
    put(kind, { kind, start: at(240), end: at(290), entry: 100, target: 100 + 3 * s, stop: 100 - 1.5 * s });
    out.push(scene(`drawing ${kind} sized`, { drawings: [{ id: 'd', kind, start: at(240), end: at(290), entry: 100, target: 100 + 9 * s, stop: 100 - 9 * s, account: 10000, risk: 1.5 }] }));
  }
  for (const kind of ['fib', 'fibext', 'fibchannel', 'fibfan', 'fibtime', 'fibcircles', 'fibarcs', 'fibwedge', 'pitchfan', 'fibtimezone']) {
    const where = kind === 'fib' ? { t1: at(230), p1: 98, t2: at(275), p2: 103 } : kind === 'fibext' ? { t1: at(220), p1: 97, t2: at(250), p2: 104, t3: at(270), p3: 99 } : { points: flat(SHAPES[kind]) };
    const fib = [{ left: true, right: true, reverse: true, text: 'percent', align: 'center', rise: 'top', size: 14, fill: 0.3 }, { oneColor: 'theme', prices: false, align: 'right', rise: 'bottom', trend: false, levels: [{ value: 0.7, color: '#ff0000', on: true }, { value: 0.3, color: '#00ff00', on: true }, { value: 0.5, color: '#0000ff', on: false }] }, { oneColor: '#8844ff', log: true, text: 'none', align: 'right', right: true }];
    fib.forEach((f, k) => out.push(scene(`fib ${kind} ${k}`, { drawings: [{ id: 'd', kind, ...where, style: { fib: f } }] })));
  }

  const move = (x1, y1, x2, y2) => [['down', x1, y1], ['move', (x1 + x2) / 2, (y1 + y2) / 2], ['move', x2, y2], ['up', x2, y2]];
  const click = (x, y) => [['move', x, y], ['down', x, y], ['up', x, y]];
  out.push(scene('panned', { steps: move(500, 200, 650, 260) }));
  out.push(scene('panned level', { steps: move(500, 200, 650, 204) }));
  out.push(scene('time dragged', { steps: move(500, 690, 620, 690) }));
  out.push(scene('price dragged', { steps: move(1060, 200, 1060, 330) }));
  out.push(scene('price dragged aside', { steps: move(1060, 200, 1000, 205) }));
  out.push(scene('price reset', { steps: [...move(1060, 200, 1060, 330), ['double', 1060, 200]] }));
  out.push(scene('keys', { steps: ['Left', 'Left', 'Up', 'Home', 'Right', 'End', 'Down', 'Left'].map((k, i) => ['key', k, i === 1]) }));
  out.push(scene('shift measure', { steps: [['down', 300, 200, true], ['move', 420, 320], ['up', 420, 320]] }));
  out.push(scene('zoomed in', { steps: [['tool', 'zoom'], ...move(500, 200, 700, 260)] }));
  out.push(scene('zooming', { steps: [['tool', 'zoom'], ['down', 500, 200], ['move', 700, 260]] }));
  out.push(scene('dot pointer', { steps: [['tool', 'dot'], ['move', 500, 200]] }));
  out.push(scene('demo pointer', { steps: [['tool', 'demo'], ['move', 500, 200]] }));
  out.push(scene('synced', { steps: [['synced', at(260)]] }));
  out.push(scene('range', { steps: [['range', at(100), at(160)]] }));
  out.push(scene('moment', { steps: [['moment', at(50)]] }));
  for (const kind of [...TWO, 'triangle', 'fibext', 'pitchfork', 'hline', 'hray', 'vline', 'avwap', 'long', 'short', ...Object.keys(SHAPES)]) {
    const n = SHAPES[kind] ?? (kind === 'channel' || ['triangle', 'fibext', 'pitchfork'].includes(kind) ? 3 : 2);
    const pts = [[620, 200], [700, 320], [760, 180], [800, 300], [840, 220], [880, 330], [920, 240]].slice(0, n);
    const steps = [['tool', kind], ...pts.flatMap(([x, y]) => click(x, y))];
    if (kind === 'path' || kind === 'polyline' || kind === 'ghostfeed') steps.push(['key', 'Enter']);
    out.push(scene(`drawn ${kind}`, { steps }));
    out.push(scene(`drawn ${kind} magnet`, { steps: [['magnet'], ...steps, ['move', 100, 100]] }));
  }
  for (const kind of ['brush', 'highlighter']) out.push(scene(`drawn ${kind}`, { steps: [['tool', kind], ...move(600, 200, 800, 300)] }));
  out.push(scene('drafting', { steps: [['tool', 'trend'], ...click(600, 200), ['move', 700, 300]] }));
  out.push(scene('drafting channel', { steps: [['tool', 'channel'], ...click(600, 200), ...click(700, 300), ['move', 650, 350]] }));
  const line = { id: 'd', kind: 'trend', t1: at(230), p1: 98, t2: at(275), p2: 103 }, box = { id: 'b', kind: 'rect', t1: at(240), p1: 97, t2: at(290), p2: 101 };
  for (const [x, y] of [[640, 300], [760, 250], [800, 200], [850, 330], [900, 380]]) {
    out.push(scene(`dragged from ${x}`, { drawings: [line, box], steps: [...move(x, y, x + 60, y - 40)] }));
    out.push(scene(`dragged back from ${x}`, { drawings: [line, box], steps: [...move(x, y, x + 60, y - 40), ['key', 'Undo']] }));
  }
  out.push(scene('deleted', { drawings: [box], steps: [...click(800, 330), ['key', 'Delete']] }));
  out.push(scene('undone', { drawings: [box], steps: [...click(800, 330), ['key', 'Delete'], ['key', 'Undo'], ['key', 'Redo'], ['key', 'Undo']] }));
  out.push(scene('copied', { drawings: [box], steps: [...click(800, 330), ['key', 'Copy'], ['key', 'Paste'], ['key', 'Paste']] }));
  out.push(scene('erased', { drawings: [line, box], steps: [['tool', 'eraser'], ...click(800, 330)] }));

  out.push(scene('compared', { comparisons: [{ id: 'x', label: 'XYZ', color: '#ff8800', bars: bars(280, { base: 20 }) }, { id: 'y', label: 'Hidden', color: '#00ff88', hidden: true, bars: bars(280, { base: 5 }) }], mode: 'percent', steps: [['move', 600, 200]] }));
  out.push(scene('lines', { alerts: [{ id: 'a', price: 101, active: true }, { id: 'b', price: 99, active: false }], trades: [{ price: 100, label: '10 @ 100', tone: 'holding' }, { price: 102, label: 'Buy 5', tone: 'order', id: 't' }, { price: 98, label: 'Stop', tone: 'down', id: 's' }], steps: [['move', 300, 220]] }));
  out.push(scene('alert moved', { alerts: [{ id: 'a', price: 101, active: true }], steps: move(400, 239, 400, 300) }));
  out.push(scene('signs', { events: [{ time: at(240), kind: 'earnings', lines: ['E'] }, { time: at(240), kind: 'dividend', lines: ['D'] }, { time: at(260), kind: 'split', lines: ['S'] }], marks: [{ time: at(250) + 5, side: 'buy', lines: ['b'] }, { time: at(250) + 9, side: 'buy', lines: ['b'] }, { time: at(270), side: 'sell', lines: ['s'] }], change: { time: at(235), lines: ['older'] } }));
  out.push(scene('extended', { extended: { price: 103, phase: 'pre', delayed: true }, sessions: Array.from({ length: 14 }, (_, d) => { const o = START + d * DAY; return { nightOpen: o, preOpen: o + 4 * HOUR, open: o + 9 * HOUR, close: o + 16 * HOUR, postClose: o + 20 * HOUR }; }) }));
  out.push(scene('bells', { drawings: [line, { id: 'h', kind: 'hline', price: 99 }, box], bells: [{ drawing: 'd', active: true, title: '' }, { drawing: 'h', active: false, title: '' }, { drawing: 'b', active: true, title: '', price: 100 }] }));
  out.push(scene('liquidated', { liquidations: Array.from({ length: 60 }, (_, i) => ({ time: at(230 + (i % 50)) + i, price: 99 + (i % 7) * 0.4, quantity: 100 * (i % 13), long: i % 3 === 0 })), steps: [['move', 700, 200]] }));
  out.push(scene('heat', { books: Array.from({ length: 5 }, (_, i) => ({ time: at(295 + i), bids: Array.from({ length: 30 }, (_, k) => [Number((100 - k * 0.05).toFixed(2)), 10 + ((k * 7 + i) % 40)]), asks: Array.from({ length: 30 }, (_, k) => [Number((100.05 + k * 0.05).toFixed(2)), 5 + ((k * 11 + i) % 60)]) })) }));
  out.push(scene('funding', { funding: { rate: 0.000123, next: Date.UTC(2026, 1, 20, 15, 20) } }));
  const prints = (from, n) => Array.from({ length: n }, (_, i) => [at(from + i), Array.from({ length: 30 }, (_, k) => [Math.round((98.5 + k * 0.1) * 100), (k * 37 + i * 11) % 900, (k * 53 + i * 7) % 2500])]);
  const outlook = { points: ['2026-01-10', '2026-01-23', '2026-02-20', '2026-03-20', '2026-06-18'].map((expiry, i) => ({ expiry, iv: 0.2 + i * 0.05 })), strikes: Array.from({ length: 15 }, (_, i) => ({ strike: 93 + i, callVolume: i * 137.5, putVolume: 1900 - i * 90, callInterest: 20 * i * i, putInterest: 0 })) };
  const layers = [{ move: true }, { move: true, deviations: 2, dark: true }, { profile: true }, { profile: true, metric: 'interest' }, { move: true, profile: true }];
  layers.forEach((overlay, i) => out.push(scene(`options ${i}`, { options: outlook, overlay: { horizon: 30, deviations: 1, metric: 'volume', ...overlay }, bars: bars(200, { start: Date.UTC(2026, 1, 20, 11) - 199 * DAY, ms: DAY }), interval: '1d', ms: DAY, dark: i === 4, steps: [['move', 500, 200]] })));
  for (const far of [0, 1]) out.push(scene(`footprint ${far}`, { style: 'footprint', footprint: { step: 0.01, from: at(292), start: far ? at(292) + 5 : null, loading: false, bars: prints(292, 8) }, steps: far ? [['wheel', 500, 0, 600]] : [] }));
  const marks = { look: { previousClose: true, highLow: true }, steps: [['move', 500, 200]] };
  out.push(scene('chart marks', marks), scene('chart marks of days', { ...marks, interval: '1d', ms: DAY }), scene('chart plus pointed at', { steps: [['move', 1018, 200]] }));
  out.push(scene('chart without the plus', { look: { plusButton: false }, steps: [['move', 1018, 200]] }), scene('chart indexed', { mode: 'indexed', ...marks }));
  // Everything that draws beside the bars once more with low prices on top.
  return out.concat(out.filter((s) => !s.name.startsWith('study') || !s.name.endsWith('live')).map((s) => ({ ...s, name: `flipped ${s.name}`, flipped: true })));
}
