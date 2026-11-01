// Just enough of a browser to run the real Chart: a canvas that records nothing and a frame queue tests can flush.
function fakeContext() {
  const store: Record<string, unknown> = {
    font: '12px x',
    measureText: (s: string) => ({ width: s.length * 6 }),
    createLinearGradient: () => ({ addColorStop() {} }),
  };
  return new Proxy(store, {
    get: (t, k: string) => (k in t ? t[k] : () => {}),
    set: (t, k: string, v) => {
      t[k] = v;
      return true;
    },
  });
}

// Imported before Chart, whose modules look at the browser as they load.
export class FakeElement {
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  children: FakeElement[] = [];
  classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
  hidden = false;
  tabIndex = 0;
  width = 0;
  height = 0;
  textContent = '';
  innerHTML = '';
  className = '';
  title = '';
  offsetWidth = 10;
  offsetHeight = 10;
  scrollHeight = 0;
  clientHeight = 0;
  firstElementChild = null;
  nextElementSibling = null;
  parentElement: FakeElement | null = null;
  private readonly listeners = new Map<string, ((e: unknown) => void)[]>();
  private readonly context = fakeContext();

  setAttribute() {}
  getAttribute() {
    return null;
  }
  removeAttribute() {}
  toggleAttribute() {}
  appendChild(c: FakeElement) {
    this.children.push(c);
    c.parentElement = this;
    return c;
  }
  append(...c: FakeElement[]) {
    c.forEach((x) => this.appendChild(x));
  }
  insertBefore() {}
  replaceChildren(...c: FakeElement[]) {
    this.children = c;
  }
  remove() {}
  addEventListener(type: string, f: (e: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), f]);
  }
  removeEventListener(type: string, f: (e: unknown) => void) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((x) => x !== f));
  }
  fire(type: string, e: unknown) {
    this.listeners.get(type)?.forEach((f) => f(e));
  }
  getContext() {
    return this.context;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 1000, height: 600, bottom: 600, right: 1000 };
  }
  // One element per selector, so what a test finds is what the code wired up.
  private readonly found = new Map<string, FakeElement>();
  querySelector(selector: string) {
    let element = this.found.get(selector);
    if (!element) {
      element = new FakeElement();
      this.found.set(selector, element);
    }
    return element;
  }
  cloneNode() {
    return this;
  }
  contains() {
    return false;
  }
  querySelectorAll() {
    return [];
  }
  closest() {
    return null;
  }
  setPointerCapture() {}
  releasePointerCapture() {}
  hasPointerCapture() {
    return true;
  }
}

const frames: FrameRequestCallback[] = [];
const scope = globalThis as unknown as Record<string, unknown>;

const template = { content: { firstElementChild: new FakeElement() } };
scope.document = { querySelector: () => template, createElement: () => new FakeElement(), activeElement: null, addEventListener() {}, removeEventListener() {} };
scope.window = { devicePixelRatio: 1, addEventListener() {}, removeEventListener() {} };
scope.ResizeObserver = class {
  observe() {}
  disconnect() {}
};
scope.matchMedia = () => ({ matches: false, addEventListener() {} });
scope.Path2D = class {
  moveTo() {}
  lineTo() {}
  arc() {}
  closePath() {}
  rect() {}
};
scope.requestAnimationFrame = (f: FrameRequestCallback) => frames.push(f);
scope.cancelAnimationFrame = () => {};
scope.Worker = class {
  onmessage = null;
  postMessage() {}
};

export function flushFrames() {
  for (let n = 0; n < 50 && frames.length; n++) {
    frames.shift()!(0);
  }
}
