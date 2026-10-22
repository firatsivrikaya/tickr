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
