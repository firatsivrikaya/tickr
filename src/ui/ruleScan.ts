import type { Candle } from '../data/types';
import { indicatorById } from '../indicators/registry';
import { isScriptRule, type RuleResult, type ScreenRule } from '../indicators/rules';
import type { RuleAnswer, RuleRequest } from '../pine/ruleHost';
import { WORKER_FAILED } from '../staleBuild';

// A script may do a million steps on every bar, so one that takes this long is stopped and its worker replaced.
const TOO_SLOW_MS = 10_000;

export interface Verdict {
  results: (RuleResult | null)[];
  error: string | null;
}

interface Job {
  request: RuleRequest;
  done(verdict: Verdict): void;
}

interface Lane {
  worker: Worker;
  job: Job | null;
  timer?: ReturnType<typeof setTimeout>;
}

// Runs rules that use scripts in workers, one symbol at a time in each.
export class RuleScan {
  private readonly size = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
  private readonly lanes: Lane[] = [];
  private readonly waiting: Job[] = [];
  private keys = 0;

  evaluate(rules: ScreenRule[], candles: Candle[], intervalMs: number, newYork: boolean): Promise<Verdict> {
    const sources: Record<string, string> = {};
    for (const { id } of rules.filter(isScriptRule)) {
      sources[id] = indicatorById(id)?.source ?? '';
    }
    const bars = new Float64Array(candles.length * 6);
    candles.forEach((c, i) => bars.set([c.time, c.open, c.high, c.low, c.close, c.volume], i * 6));
    return new Promise((done) => {
      this.waiting.push({ request: { key: ++this.keys, rules, sources, bars, intervalMs, newYork }, done });
      this.next();
    });
  }

  private next() {
    while (this.waiting.length) {
      const lane = this.lanes.find((l) => !l.job) ?? (this.lanes.length < this.size ? this.open() : null);
      if (!lane) {
        return;
      }
      const job = (lane.job = this.waiting.shift()!);
      lane.timer = setTimeout(() => {
        this.drop(lane);
        this.settle(lane, { results: job.request.rules.map(() => null), error: 'The script is too slow to run over a list' });
      }, TOO_SLOW_MS);
      lane.worker.postMessage(job.request, [job.request.bars.buffer]);
    }
  }

  private open() {
    const lane: Lane = { worker: new Worker(new URL('../pine/ruleWorker.ts', import.meta.url), { type: 'module' }), job: null };
    lane.worker.onmessage = (e: MessageEvent<RuleAnswer>) => this.settle(lane, e.data);
    lane.worker.onerror = () => {
      dispatchEvent(new Event(WORKER_FAILED));
      this.drop(lane);
      this.settle(lane, { results: (lane.job?.request.rules ?? []).map(() => null), error: 'The script couldn’t be run' });
    };
    this.lanes.push(lane);
    return lane;
  }

  private drop(lane: Lane) {
    lane.worker.terminate();
    this.lanes.splice(this.lanes.indexOf(lane), 1);
  }

  private settle(lane: Lane, { results, error }: Verdict) {
    clearTimeout(lane.timer);
    const { job } = lane;
    lane.job = null;
    job?.done({ results, error });
    this.next();
  }
}
