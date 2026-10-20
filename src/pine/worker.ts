import { ScriptHost, type HostRequest } from './scriptHost';

const host = new ScriptHost();

self.onmessage = (e: MessageEvent<HostRequest>) => {
  const out = host.handle(e.data);
  if (out) {
    self.postMessage(out);
  }
};
