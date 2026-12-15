import { runBacktest, type BacktestRequest } from './backtest';
import { ScriptHost, type HostRequest } from './scriptHost';

const host = new ScriptHost();

self.onmessage = (e: MessageEvent<HostRequest | BacktestRequest>) => {
  const out =
    e.data.type === 'backtest' ? runBacktest(e.data, (done) => self.postMessage({ type: 'progress', done })) : host.handle(e.data);
  if (out) {
    self.postMessage(out);
  }
};
