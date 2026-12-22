// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { showContextMenu } from './contextMenu';

const COLORS = ['#4c8dff', '#26b67f'];

function open(selected: string | undefined, pick: (color: string) => void) {
  showContextMenu(10, 10, [{ caption: 'Color', choices: COLORS.map((color) => ({ value: color, color })), selected, anyColor: true, pick }]);
  return [...document.querySelectorAll<HTMLButtonElement>('.ctx-row button')];
}

describe('a color row that takes any color', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    window.matchMedia = () => ({ matches: false }) as MediaQueryList;
  });

  it('ends in a swatch that opens the color picker and passes on what was chosen', () => {
    const pick = vi.fn();
    const buttons = open('#26b67f', pick);
    expect(buttons).toHaveLength(3);
    expect(buttons[2].getAttribute('aria-checked')).toBe('false');
    buttons[2].click();
    expect(document.querySelector('.ctx-menu')).toBeNull();
    const input = document.querySelector<HTMLInputElement>('input[type=color]')!;
    expect(input.value).toBe('#26b67f');
    input.value = '#123456';
    input.dispatchEvent(new Event('change'));
    expect(pick).toHaveBeenCalledWith('#123456');
  });

  it('shows a color outside the presets on that swatch', () => {
    const buttons = open('#123456', () => {});
    expect(buttons[2].getAttribute('aria-checked')).toBe('true');
    expect(buttons[2].style.background).toBe('rgb(18, 52, 86)');
    expect(buttons.slice(0, 2).map((b) => b.getAttribute('aria-checked'))).toEqual(['false', 'false']);
  });
});

describe('scrolling', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    window.matchMedia = () => ({ matches: false }) as MediaQueryList;
  });

  it('inside a menu longer than the window keeps it open, and behind it closes it', () => {
    showContextMenu(10, 10, [{ label: 'Chart type', submenu: () => [{ label: 'Kagi', action: () => {} }] }]);
    document.querySelector<HTMLButtonElement>('.ctx-menu button')!.click();
    for (const menu of document.querySelectorAll('.ctx-menu')) {
      menu.dispatchEvent(new Event('scroll'));
    }
    expect(document.querySelectorAll('.ctx-menu')).toHaveLength(2);
    document.body.dispatchEvent(new Event('scroll'));
    expect(document.querySelector('.ctx-menu')).toBeNull();
  });
});
