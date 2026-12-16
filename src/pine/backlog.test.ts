import { expect, it } from 'vitest';
import { Backlog } from './backlog';
import type { HostRequest } from './scriptHost';

const begin = (key: number, n: number): HostRequest => ({ type: 'begin', key, bars: new Float64Array(n) });
const tip = (key: number): HostRequest => ({ type: 'tip', key, bar: [] });
const commit = (key: number): HostRequest => ({ type: 'commit', key, bar: [] });
const series = (key: number, timeframe: string): HostRequest => ({ type: 'intrabars', key, timeframe, bars: new Float64Array() });

function left(...messages: HostRequest[]) {
  const backlog = new Backlog();
  messages.forEach((m) => backlog.add(m));
  const out: HostRequest[] = [];
  while (!backlog.empty) {
    out.push(backlog.next()!);
  }
  return out;
}

it('runs only the last of the starts waiting, with every series that arrived', () => {
  const [a, b, last] = [series(1, 'A'), series(1, 'B'), begin(1, 3)];
  expect(left(begin(1, 1), tip(1), a, begin(1, 2), commit(1), tip(1), b, last)).toEqual([a, b, last]);
});

it('keeps what follows the last start, and other studies', () => {
  const kept = [begin(2, 1), tip(2), begin(1, 2), commit(1), tip(1)];
  expect(left(begin(1, 1), ...kept)).toEqual(kept);
});

it('drops all that waits for a study the chart has let go of', () => {
  expect(left(begin(1, 1), series(1, 'A'), tip(2), { type: 'dispose', key: 1 })).toEqual([tip(2), { type: 'dispose', key: 1 }]);
});
