import { describe, expect, it } from 'vitest';
import { parseTip } from './tooltip';

describe('parseTip', () => {
  it('splits a trailing shortcut into keys', () => {
    expect(parseTip('Create alert (Alt+A)')).toEqual({ label: 'Create alert', keys: ['Alt', 'A'] });
    expect(parseTip('Redo (Ctrl+Shift+Z)')).toEqual({ label: 'Redo', keys: ['Ctrl', 'Shift', 'Z'] });
    expect(parseTip('Indicators (/)')).toEqual({ label: 'Indicators', keys: ['/'] });
  });

  it('keeps what follows the shortcut as part of the label', () => {
    expect(parseTip('Snapshot and export (Alt+S saves an image)')).toEqual({
      label: 'Snapshot and export: saves an image',
      keys: ['Alt', 'S'],
    });
  });

  it('leaves brackets that hold no shortcut alone', () => {
    expect(parseTip('Search symbol (start typing anywhere)')).toEqual({ label: 'Search symbol (start typing anywhere)', keys: [] });
    expect(parseTip('Toggle theme')).toEqual({ label: 'Toggle theme', keys: [] });
  });
});
