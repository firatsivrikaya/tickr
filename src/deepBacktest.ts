import { fetchRange } from './data/history';
import { intervalMs } from './data/intervals';
import type { DataFeed } from './data/types';
import type { ComputeContext, Params, StrategyReport, Texts } from './indicators/registry';
import type { BacktestOutput, BacktestRequest } from './pine/backtest';
import { packAll } from './pine/bars';
import { resolveSeries, type SeriesTarget } from './scriptSeries';
import { WORKER_FAILED } from './staleBuild';

// As many as TradingView's deep backtest reads.
const MAX_BARS = 2_000_000;

export interface DeepSource {
  feed: DataFeed;
  chart: SeriesTarget;
  context: ComputeContext;
  // The chart's own run of the strategy, which knows its settings and the other series it reads.
  strategy: { def: { source?: string }; params: Params; texts?: Texts; intrabars: string[]; upstream?: unknown };
}

export interface DeepProgress {
  stage: 'bars' | 'busy' | 'run';
  done: number;
}

export interface DeepResult {
  report: StrategyReport;
  bars: number;
  from: number;
  to: number;
}

type RunWorker = (r: BacktestRequest, onProgress: (done: number) => void, signal: AbortSignal) => Promise<BacktestOutput>;

const runInWorker: RunWorker = (request, onProgress, signal) =>
  new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./pine/worker.ts', import.meta.url), { type: 'module' });
    const end = () => {
      signal.removeEventListener('abort', cancel);
      worker.terminate();
    };
    const cancel = () => {
      end();
      reject(signal.reason as Error);
    };
    signal.addEventListener('abort', cancel);
    worker.onmessage = (e: MessageEvent<BacktestOutput>) => {
      if (e.data.type === 'progress') {
        onProgress(e.data.done);
        return;
      }
      end();
      resolve(e.data);
    };
    worker.onerror = () => {
      end();
      dispatchEvent(new Event(WORKER_FAILED));
      reject(new Error('The backtest stopped unexpectedly. A shorter range needs less memory.'));
    };
    worker.postMessage(request, [request.bars.buffer, ...request.series.map(([, bars]) => bars.buffer)]);
  });

export async function deepBacktest(
  { feed, chart, context, strategy }: DeepSource,
  range: { from: number; to: number },
  onProgress: (p: DeepProgress) => void,
  signal: AbortSignal,
  run: RunWorker = runInWorker,
  now = Date.now(),
): Promise<DeepResult> {
  if (strategy.upstream) {
    throw new Error('This strategy reads another indicator’s line, which only the chart’s bars have. Pick a price as its source to run it on dates.');
  }
  const to = Math.min(range.to, now);
  const reached = new Map<string, number>();
  const report = (stage: DeepProgress['stage']) => {
    const parts = [...reached.values()];
    onProgress({ stage, done: parts.reduce((s, v) => s + v, 0) / parts.length });
  };
  const load = async (key: string, target: SeriesTarget, from: number, max: number) => {
    reached.set(key, 0);
    const bars = await fetchRange(feed, target.symbol, target.interval, {
      from,
      to,
      regularHours: target.regularHours,
      dividends: target.dividends,
      signal,
      max,
      onProgress: (done) => {
        reached.set(key, done);
        report('bars');
      },
      onBusy: () => report('busy'),
    });
    reached.set(key, 1);
    return packAll(bars);
  };

  const series = new Map<string, Float64Array>();
  const loadSeries = (keys: string[]) =>
    Promise.all(
      keys.map(async (key) => {
        const s = resolveSeries(feed, key, chart);
        series.set(key, s ? await load(key, s, range.from - s.warmup, s.max) : new Float64Array(0));
      }),
    );
  const [bars] = await Promise.all([load('', chart, range.from, MAX_BARS), loadSeries(strategy.intrabars)]);
  if (!bars.length) {
    throw new Error('There are no bars in this range.');
  }
  const last = bars[bars.length - 6];
  const request = {
    type: 'backtest' as const,
    source: strategy.def.source ?? '',
    params: strategy.params,
    ...(strategy.texts && { texts: strategy.texts }),
    intervalMs: intervalMs(chart.interval),
    zone: context.zone ?? 'utc',
    regularHours: chart.regularHours,
    closed: last + intervalMs(chart.interval) <= now,
  };
  // A script may turn to another series only somewhere in the range; it then runs again with that one loaded too.
  for (;;) {
    onProgress({ stage: 'run', done: 0 });
    const given = [...series].map(([key, list]): [string, Float64Array] => [key, list.slice()]);
    const out = await run({ ...request, bars: bars.slice(), series: given }, (done) => onProgress({ stage: 'run', done }), signal);
    if (out.type !== 'report') {
      throw new Error(out.type === 'failed' ? out.message : 'The backtest didn’t finish.');
    }
    const missing = out.intrabars.filter((key) => !series.has(key));
    if (!missing.length) {
      return { report: out.report, bars: bars.length / 6, from: bars[0], to: last };
    }
    await loadSeries(missing);
  }
}
