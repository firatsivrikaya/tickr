export const $ = <T extends HTMLElement = HTMLElement>(sel: string) => {
  const el = document.querySelector<T>(sel);
  if (!el) {
    throw new Error(`Missing element ${sel}`);
  }
  return el;
};

export const press = (el: Element, on: boolean) => {
  el.classList.toggle('active', on);
  el.setAttribute('aria-pressed', String(on));
};

// Rewriting what is already there still replaces the nodes, so a price tick would pay for their layout. Markup is
// compared with what was last written here, so an element written this way must not be written any other way.
const written = new WeakMap<Element, string>();

export const setHtml = (el: Element, markup: string) => {
  if (written.get(el) !== markup) {
    written.set(el, markup);
    el.innerHTML = markup;
  }
};

export const setText = (el: Element, text: string) => {
  if (el.textContent !== text) {
    el.textContent = text;
  }
};
