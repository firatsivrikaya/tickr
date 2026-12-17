import { readdirSync, readFileSync, writeFileSync } from 'node:fs';

// Development only: the app never calls TradingView.

const DIR = 'src/pine/bundled';
const HEADER = /^(\/\/ .+ published as an open-source (?:script|library) on TradingView:)\n\/\/ (https:\/\/\S+?)(?: \(version of [\d-]+\))?\.\n(\/\/ Bundled with tickr.*)\n/;
const AGENT = { 'User-Agent': 'Mozilla/5.0' };
const update = process.argv.includes('--update');

// tickr's fixes to bundled scripts, applied before comparing and when rewriting, so a fix neither reads as an update
// nor is lost in one.
const FIXES: Record<string, [from: string, to: string][]> = {
  'fed-net-liquidity.pine': [
    ['rrp   = request.security("FRED:RRPONTSYD", "D", close)\n', 'rrp   = request.security("FRED:RRPONTSYD", "D", close) * 1000\n'],
  ],
  'global-liquidity-index.pine': [
    ...[
      'PBC Balance Sheet',
      'BOE Balance Sheet',
      'Other Balance Sheets',
      'Euro Area Money Supply',
      'China Money Supply',
      'Japan Money Supply',
      'UK Money Supply',
      'Other Money Supplies',
    ].map((title): [string, string] => [`input.bool(true, title = '${title}')`, `input.bool(false, title = '${title}')`]),
    ['manual_corr(gli_src, price_src, offset_value, length_value)', 'manual_corr(offset_value, length_value)'],
    ['gli_src[j + abs_offset] : gli_src[j]', 'total_sma[j + abs_offset] : total_sma[j]'],
    ['price_src[j + abs_offset] : price_src[j]', 'price_sma[j + abs_offset] : price_sma[j]'],
    [
      'for offset_i = min_offset to max_offset by 10\n    offset_corr = manual_corr(total_sma, price_sma, offset_i, corr_length)\n    if not na(offset_corr) and offset_corr > best_corr\n        best_corr := offset_corr\n        best_offset := offset_i',
      'if barstate.islast\n    for offset_i = min_offset to max_offset by 10\n        offset_corr = manual_corr(offset_i, corr_length)\n        if not na(offset_corr) and offset_corr > best_corr\n            best_corr := offset_corr\n            best_offset := offset_i',
    ],
  ],
  'hourly-trading-system.pine': [
    [
      '        hourHL.unshift(label.new(hourLowi,hourLow,"L[1]",xloc.bar_time,textcolor = color.white, color=color.new(color.red,0), style=label.style_label_up))',
      '        hourHL.unshift(label.new(hourLowi,hourLow,"L[1]",xloc.bar_time,textcolor = color.white, color=color.new(color.red,0), style=label.style_label_up))\n        if hourHL.size() > 100\n            hourHL.pop()\n            hourHL.pop()',
    ],
  ],
  'mtf-fair-value-gap.pine': [
    [
      'BullFVG[1] and wick >= avgFVG * BodySens\n        prev = array.get(TLine, 0)\n        array.unshift(TLine, math.avg(ohlc4, prev))\n',
      'BullFVG[1] and wick >= avgFVG * BodySens\n        prev = array.get(TLine, 0)\n        array.unshift(TLine, math.avg(ohlc4, prev))\n        array.pop(TLine)\n',
    ],
    [
      'BearFVG[1] and wick >= avgFVG * BodySens\n        prev = array.get(TLine, 0)\n        array.unshift(TLine, math.avg(ohlc4, prev))\n',
      'BearFVG[1] and wick >= avgFVG * BodySens\n        prev = array.get(TLine, 0)\n        array.unshift(TLine, math.avg(ohlc4, prev))\n        array.pop(TLine)\n',
    ],
    ['        array.unshift(TLine, prev)\n', '        array.unshift(TLine, prev)\n        array.pop(TLine)\n'],
  ],
  'order-breaker-blocks.pine': [
    [
      '    if showBull > 0\n        for i = 0 to math.min(showBull-1, bullish_ob.size())',
      '    if showBull > 0 and bullish_ob.size() > 0\n        for i = 0 to math.min(showBull, bullish_ob.size())-1',
    ],
    [
      '    if showBear > 0\n        for i = 0 to math.min(showBear-1, bearish_ob.size())',
      '    if showBear > 0 and bearish_ob.size() > 0\n        for i = 0 to math.min(showBear, bearish_ob.size())-1',
    ],
  ],
  'supertrend-ai.pine': [
    [
      '        if new_centroids.get(0) == centroids.get(0) and new_centroids.get(1) == centroids.get(1) and new_centroids.get(2) == centroids.get(2)\n',
      '        same = true\n        for c = 0 to 2\n            same := same and (new_centroids.get(c) == centroids.get(c) or na(new_centroids.get(c)) and na(centroids.get(c)))\n        if same\n',
    ],
  ],
};

function fixed(file: string, source: string): string | null {
  let out = source;
  for (const [from, to] of FIXES[file] ?? []) {
    if (!out.includes(from)) {
      return null;
    }
    out = out.replace(from, to);
  }
  return out;
}

const titleOf = (source: string) => /^\s*(?:indicator|study|strategy|library)\(\s*(?:title\s*=\s*)?["']([^"']+)/m.exec(source)?.[1] ?? null;
const normal = (source: string) => `${source.replace(/\r\n/g, '\n').trimEnd()}\n`;

interface Published {
  raw: string;
  source: string;
  date: string;
}

async function published(url: string, title: string | null): Promise<Published | null> {
  const page = await (await fetch(url, { headers: AGENT })).text();
  const ids = [...new Set(page.match(/PUB;[A-Za-z0-9]+/g) ?? [])];
  const found: Published[] = [];
  for (const id of ids) {
    const res = await fetch(`https://pine-facade.tradingview.com/pine-facade/get/${encodeURIComponent(id)}/last`, { headers: AGENT });
    if (!res.ok) {
      continue;
    }
    const body = (await res.json()) as { source?: string; updated?: string; created?: string };
    if (typeof body.source === 'string') {
      found.push({ raw: body.source, source: normal(body.source), date: (body.updated ?? body.created ?? '').slice(0, 10) });
    }
  }
  return found.find((p) => titleOf(p.source) === title) ?? (found.length === 1 ? found[0] : null);
}

let changed = 0;
let failed = 0;
for (const file of readdirSync(DIR).filter((f) => f.endsWith('.pine')).sort()) {
  const path = `${DIR}/${file}`;
  const text = readFileSync(path, 'utf8');
  const header = HEADER.exec(text);
  if (!header) {
    console.log(`${file}: no credit header`);
    failed++;
    continue;
  }
  const ours = normal(text.slice(header[0].length));
  const latest = await published(header[2], titleOf(ours)).catch(() => null);
  if (!latest) {
    console.log(`${file}: couldn't read its published source`);
    failed++;
    continue;
  }
  const source = fixed(file, latest.source);
  const raw = fixed(file, latest.raw.replace(/\r\n/g, '\n'));
  if (source === null || raw === null) {
    console.log(`${file}: updated ${latest.date || '(no date)'}, and tickr's fix no longer applies; review it by hand`);
    changed++;
    continue;
  }
  if (source === ours) {
    console.log(`${file}: up to date`);
    continue;
  }
  changed++;
  console.log(`${file}: updated ${latest.date || '(no date)'}${update ? ', rewritten' : ''}`);
  if (update) {
    const version = latest.date ? ` (version of ${latest.date})` : '';
    writeFileSync(path, `${header[1]}\n// ${header[2]}${version}.\n${header[3]}\n${raw}`);
  }
}
console.log(`${changed} changed, ${failed} unreadable${changed && !update ? '; run with --update to rewrite them' : ''}`);
if (failed > 0) {
  process.exitCode = 1;
}
