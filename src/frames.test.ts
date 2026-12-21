import { describe, expect, it } from 'vitest';
import { framesLabel, shownOn } from './frames';

describe('timeframes something shows on', () => {
  it('shows everywhere without a range, and inside one with both ends included', () => {
    expect(shownOn(undefined, '1m')).toBe(true);
    const on = (frames: object) => ['100T', '5s', '5m', '1h', '1d', '1M'].filter((iv) => shownOn(frames, iv));
    expect(on({ from: '1h' })).toEqual(['1h', '1d', '1M']);
    expect(on({ to: '1h' })).toEqual(['100T', '5s', '5m', '1h']);
    expect(on({ from: '5m', to: '1d' })).toEqual(['5m', '1h', '1d']);
    expect(on({ from: '1h', to: '1h' })).toEqual(['1h']);
  });

  it('tells bars of trades from each other and from seconds', () => {
    expect(['10T', '100T', '1000T', '1s'].filter((iv) => shownOn({ from: '100T', to: '100T' }, iv))).toEqual(['100T']);
  });

  it('names a range', () => {
    expect([undefined, { from: '1d' }, { to: '15m' }, { from: '1h', to: '60m' }, { from: '5m', to: '1h' }].map((f) => framesLabel(f))).toEqual([
      'All timeframes',
      '1D and longer',
      '15m and shorter',
      '1h only',
      '5m to 1h',
    ]);
  });
});
