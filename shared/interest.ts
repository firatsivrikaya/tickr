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
