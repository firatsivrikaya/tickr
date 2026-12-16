import type { HostRequest } from './scriptHost';

// What the worker has yet to do. A study starts over each time a series it reads arrives or older bars load, often
// several times while one run is going, and only the last start counts: it replaces the ones still waiting and the bars
// that followed them.
export class Backlog {
  private waiting: HostRequest[] = [];

  get empty() {
    return this.waiting.length === 0;
  }

  add(msg: HostRequest) {
    if (msg.type === 'begin') {
      this.waiting = this.waiting.filter((m) => m.key !== msg.key || (m.type !== 'begin' && m.type !== 'commit' && m.type !== 'tip'));
    } else if (msg.type === 'dispose') {
      this.waiting = this.waiting.filter((m) => m.key !== msg.key);
    }
    this.waiting.push(msg);
  }

  next() {
    return this.waiting.shift();
  }
}
