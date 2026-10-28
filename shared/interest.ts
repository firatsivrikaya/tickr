// Work several callers wait for, given up only once every one of them has: each joins with its own signal, and one
// joining without a signal keeps it going to the end. The work reads `signal` to stop what it hasn't started yet.
export class Interest {
  private readonly controller = new AbortController();
  private waiting = 0;
  private kept = false;

  get signal() {
    return this.controller.signal;
  }

  join(signal?: AbortSignal) {
    if (!signal) {
      this.kept = true;
      return;
    }
    if (signal.aborted) {
      return;
    }
    this.waiting++;
    signal.addEventListener(
      'abort',
      () => {
        if (--this.waiting === 0 && !this.kept) {
          this.controller.abort();
        }
      },
      { once: true },
    );
  }
}
