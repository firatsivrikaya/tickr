import { expect, it } from 'vitest';
import { orderOf } from './barTable';

it('lists the newest bars first, and those without a value last whichever way they are sorted', () => {
  const values = [3, NaN, 9, 3];
  const order = (by: number, dir: 1 | -1) => [...orderOf(4, { by, dir }, (i) => values[i])];
  expect(order(-1, -1)).toEqual([3, 2, 1, 0]);
  expect(order(-1, 1)).toEqual([0, 1, 2, 3]);
  expect(order(0, -1)).toEqual([2, 3, 0, 1]);
  expect(order(0, 1)).toEqual([3, 0, 2, 1]);
});
