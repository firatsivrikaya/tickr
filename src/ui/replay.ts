import type { Candle } from '../data/types';
import type { ReplayTrading } from './replayTrading';

export interface ReplayHost {
  snapshot(): Candle[];
  restart(candles: Candle[]): void;
  push(candle: Candle): void;
  pick(onPick: ((index: number) => void) | null): void;
  exit(): void;
  describe(time: number): string;
}

export class Replay {
  active = false;
  private all: Candle[] = [];
  private index = -1;
  private timer: ReturnType<typeof setInterval> | undefined;
  private speed = 1;
  private readonly hint: HTMLElement;
  private readonly controls: HTMLElement;
  private readonly playButton: HTMLButtonElement;
  private readonly time: HTMLElement;

  constructor(
    private readonly bar: HTMLElement,
    private readonly host: ReplayHost,
    readonly trading: ReplayTrading,
  ) {
    this.hint = bar.querySelector('.rp-hint')!;
    this.controls = bar.querySelector('.rp-controls')!;
    this.playButton = bar.querySelector('[data-rp=play]')!;
    this.time = bar.querySelector('.rp-time')!;
    bar.addEventListener('click', (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>('[data-rp]')?.dataset.rp;
      if (act === 'play') {
        this.toggle();
      } else if (act === 'step') {
        this.stepOnce();
      } else if (act === 'exit') {
        this.stop();
      }
    });
    bar.querySelector<HTMLSelectElement>('[data-rp=speed]')!.addEventListener('change', (e) => {
      this.speed = Number((e.target as HTMLSelectElement).value);
      if (this.timer) {
        this.play();
      }
    });
  }

  start() {
    this.reset();
    this.all = this.host.snapshot();
    if (this.all.length < 2) {
      return;
    }
    this.active = true;
    this.bar.hidden = false;
    this.render();
    this.host.pick((i) => this.begin(i));
  }

  stop() {
    if (!this.active) {
      return;
    }
    this.reset();
    this.host.exit();
  }

  reset() {
    this.pause();
    this.trading.stop();
    this.host.pick(null);
    this.active = false;
    this.index = -1;
    this.bar.hidden = true;
  }

  stepOnce() {
    this.pause();
    this.step();
  }

  private begin(index: number) {
    this.index = Math.min(index, this.all.length - 2);
    this.host.restart(this.all.slice(0, this.index + 1));
    this.trading.start();
    this.render();
  }

  private step() {
    if (this.index < 0) {
      return;
    }
    if (this.index >= this.all.length - 1) {
      this.pause();
      return;
    }
    this.index++;
    this.host.push(this.all[this.index]);
    this.trading.bar(this.all[this.index]);
    this.render();
  }

  private toggle() {
    if (this.timer) {
      this.pause();
    } else {
      this.play();
    }
  }

  private play() {
    if (this.index < 0) {
      return;
    }
    clearInterval(this.timer);
    this.timer = setInterval(() => this.step(), 1000 / this.speed);
    this.render();
  }

  private pause() {
    clearInterval(this.timer);
    this.timer = undefined;
    this.render();
  }

  private render() {
    const picking = this.index < 0;
    this.hint.hidden = !picking;
    this.controls.hidden = picking;
    const playing = this.timer !== undefined;
    this.playButton.title = playing ? 'Pause' : 'Play';
    this.playButton.innerHTML = playing
      ? '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 3.5v9M10.5 3.5v9" /></svg>'
      : '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.5v9l7-4.5z" class="fill" /></svg>';
    if (!picking) {
      const done = this.index >= this.all.length - 1;
      this.time.textContent = done ? 'Caught up to the present' : this.host.describe(this.all[this.index].time);
    }
  }
}
