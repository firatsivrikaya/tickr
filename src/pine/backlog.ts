import type { HostRequest } from './scriptHost';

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
