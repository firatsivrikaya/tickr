// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetUndo, undoToast } from './notify';

const press = (target: EventTarget = document.body) =>
  target.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true, cancelable: true }));

describe('undoToast', () => {
  beforeEach(() => {
    forgetUndo();
    vi.useRealTimers();
  });

  it('is undone by Ctrl+Z once, the newest first', () => {
    const first = vi.fn();
    const second = vi.fn();
    undoToast('Removed RSI', first);
    undoToast('Removed EMA', second);
    press();
    press();
    expect(second).toHaveBeenCalledOnce();
    expect(first).not.toHaveBeenCalled();
  });

  it('leaves Ctrl+Z alone in a text field, and once something newer was done', () => {
    const undo = vi.fn();
    const field = document.body.appendChild(document.createElement('input'));
    undoToast('Removed RSI', undo);
    press(field);
    forgetUndo();
    press();
    expect(undo).not.toHaveBeenCalled();
  });
});
