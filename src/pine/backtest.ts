import { newYorkDay, utcDay } from '../data/sessions.ts';
import type { ExchangeZone } from '../data/types.ts';
import type { ComputeContext, StrategyReport } from '../indicators/registry.ts';
import { unpack, unpackAll } from './bars.ts';
import { compile, type PineStudy } from './index.ts';

export interface BacktestRequest {
  type: 'backtest';
  source: string;
  params: Record<string, number>;
  texts?: Record<string, string>;
  intervalMs: number;
  zone: ExchangeZone;
  regularHours: boolean;
  bars: Float64Array;
  // False while the last bar is still forming: it's only previewed, as on a chart, so it never trades.
  closed: boolean;
  series: [key: string, bars: Float64Array][];
}

export type BacktestOutput =
  | { type: 'progress'; done: number }
  | { type: 'report'; report: StrategyReport; intrabars: string[] }
  | { type: 'failed'; message: string };

const PROGRESS_EVERY_MS = 100;
const HALF_HOUR = 1_800_000;

// Every half hour keeps its lowest, highest and last equity: drawdowns stay exact, and so do monthly returns, since a
// month starts on a half hour in every time zone charts use.
export function thinEquity(points: StrategyReport['equity']): StrategyReport['equity'] {
  const out: { time: number; equity: number }[] = [];
  for (let i = 0; i < points.length; ) {
    const bucket = Math.floor(points[i].time / HALF_HOUR);
    let lo = i;
    let hi = i;
    let end = i;
    for (; end < points.length && Math.floor(points[end].time / HALF_HOUR) === bucket; end++) {
      lo = points[end].equity < points[lo].equity ? end : lo;
      hi = points[end].equity > points[hi].equity ? end : hi;
    }
    for (const k of [...new Set([lo, hi, end - 1])].sort((a, b) => a - b)) {
      out.push(points[k]);
    }
    i = end;
  }
  return out;
}

export function runBacktest(r: BacktestRequest, onProgress: (done: number) => void = () => {}): BacktestOutput {
  const compiled = compile(r.source);
  if (!compiled.ok) {
    return { type: 'failed', message: compiled.errors[0].message };
  }
  const series = new Map(r.series.map(([key, bars]) => [key, unpackAll(bars)]));
  const count = r.bars.length / 6;
  const ctx: ComputeContext = {
    intervalMs: r.intervalMs,
    sessionOf: r.zone === 'new-york' ? newYorkDay : utcDay,
    zone: r.zone,
    regularHours: r.regularHours,
    intrabars: (key) => series.get(key) ?? null,
    lastBar: { index: count - 1, time: r.bars[(count - 1) * 6] },
  };
  const study = compiled.script.def('backtest').create(r.params, ctx, r.texts) as PineStudy;
  let reported = performance.now();
  for (let i = 0; i < count && !study.error; i++) {
    study.step(unpack(r.bars, i * 6), r.closed || i < count - 1);
    if ((i & 255) === 0 && performance.now() - reported > PROGRESS_EVERY_MS) {
      reported = performance.now();
      onProgress(i / count);
    }
  }
  if (study.error) {
    return { type: 'failed', message: `Line ${study.error.line}: ${study.error.message}` };
  }
  const report = study.strategy?.();
  return report
    ? { type: 'report', report: { ...report, equity: thinEquity(report.equity) }, intrabars: study.intrabars?.() ?? [] }
    : { type: 'failed', message: 'This script isn’t a strategy.' };
}
