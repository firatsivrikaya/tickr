export interface TouchHandlers {
  longPress(x: number, y: number): void;
  // A long press let go without moving: the touch equivalent of a right-click.
  longPressRelease(x: number, y: number): void;
  tap(x: number, y: number): void;
  doubleTap(x: number, y: number): void;
  pinchStart(cx: number): void;
  pinch(scale: number, cx: number): void;
  pinchEnd(rest: { x: number; y: number } | null): void;
}

const LONG_PRESS_MS = 450;
const TAP_MS = 250;
const DOUBLE_TAP_MS = 320;
const SLOP = 8;

export class TouchGestures {
  private readonly points = new Map<number, { x: number; y: number }>();
  private pinchDist = 0;
  private press: { id: number; x: number; y: number; at: number; moved: boolean; long: boolean } | null = null;
  private lastTap: { x: number; y: number; at: number } | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  crosshair = false;

  constructor(private readonly on: TouchHandlers) {}

  get pinching() {
    return this.pinchDist > 0;
  }

  down(id: number, x: number, y: number, now = performance.now()) {
    this.points.set(id, { x, y });
    clearTimeout(this.timer);
    if (this.points.size === 2) {
      this.press = null;
      const { dist, cx } = this.span();
      this.pinchDist = Math.max(1, dist);
      this.on.pinchStart(cx);
      return true;
    }
    if (this.points.size > 2) {
      return true;
    }
    this.press = { id, x, y, at: now, moved: false, long: false };
    this.timer = setTimeout(() => {
      if (this.press && !this.press.moved && this.points.size === 1) {
        this.press.long = true;
        this.crosshair = true;
        this.on.longPress(this.press.x, this.press.y);
      }
    }, LONG_PRESS_MS);
    return false;
  }

  move(id: number, x: number, y: number) {
    if (!this.points.has(id)) {
      return false;
    }
    this.points.set(id, { x, y });
    if (this.pinching && this.points.size >= 2) {
      const { dist, cx } = this.span();
      this.on.pinch(dist / this.pinchDist, cx);
      return true;
    }
    if (this.press && Math.hypot(x - this.press.x, y - this.press.y) > SLOP) {
      this.press.moved = true;
      clearTimeout(this.timer);
    }
    return false;
  }

  up(id: number, x: number, y: number, now = performance.now()) {
    this.points.delete(id);
    clearTimeout(this.timer);
    if (this.pinching) {
      if (this.points.size < 2) {
        this.pinchDist = 0;
        this.on.pinchEnd(this.points.values().next().value ?? null);
      }
      return;
    }
    const press = this.press;
    this.press = null;
    if (press && press.id === id && press.long && !press.moved) {
      this.crosshair = false;
      this.on.longPressRelease(press.x, press.y);
      return;
    }
    if (!press || press.id !== id || press.moved || now - press.at > TAP_MS) {
      return;
    }
    const last = this.lastTap;
    if (last && now - last.at < DOUBLE_TAP_MS && Math.hypot(x - last.x, y - last.y) < 30) {
      this.lastTap = null;
      this.on.doubleTap(x, y);
    } else {
      this.lastTap = { x, y, at: now };
      this.on.tap(x, y);
    }
  }

  private span() {
    const [a, b] = [...this.points.values()];
    return { dist: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2 };
  }
}
