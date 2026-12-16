import { runBacktest, type BacktestRequest } from './backtest';
import { Backlog } from './backlog';
import { ScriptHost, type HostRequest } from './scriptHost';

const host = new ScriptHost();
const backlog = new Backlog();
const turn = new MessageChannel();

function handle(msg: HostRequest) {
  const out = host.handle(msg);
  if (out) {
    self.postMessage(out);
  }
}

// One request a turn, so the messages that came in during a long run are in the backlog before the next one starts.
turn.port1.onmessage = () => {
  const msg = backlog.next();
  if (msg) {
    handle(msg);
  }
  if (!backlog.empty) {
    turn.port2.postMessage(null);
  }
};

self.onmessage = (e: MessageEvent<HostRequest | BacktestRequest>) => {
  const msg = e.data;
  if (msg.type === 'backtest') {
    self.postMessage(runBacktest(msg, (done) => self.postMessage({ type: 'progress', done })));
  } else if (backlog.empty && msg.type !== 'begin') {
    handle(msg);
  } else {
    if (backlog.empty) {
      turn.port2.postMessage(null);
    }
    backlog.add(msg);
  }
};
