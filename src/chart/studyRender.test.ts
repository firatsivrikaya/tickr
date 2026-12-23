import './fakeBrowser';
import { expect, it } from 'vitest';
import { inkOn } from './drawings';
import { toHexColor } from './studyRender';

it('writes dark on a light signal, however its colour is given', () => {
  for (const color of ['#ffeb3b', '#ffeb3bff', 'rgba(255, 235, 59, 1)']) {
    expect(inkOn(toHexColor(color))).toBe('#131722');
  }
});
