import { intervalCount, intervalLabel, intervalMs, isTicks, type Interval } from './data/intervals';

export interface Frames {
  from?: Interval;
  to?: Interval;
}

// Bars of trades have no length, so they rank by count below one second, the shortest bar that has one.
export const frameRank = (interval: Interval) => (isTicks(interval) ? intervalCount(interval) / 100 : intervalMs(interval));

export function shownOn(frames: Frames | undefined, interval: Interval) {
  if (!frames) {
    return true;
  }
  const at = frameRank(interval);
  return !(frames.from && at < frameRank(frames.from)) && !(frames.to && at > frameRank(frames.to));
}

export function framesLabel({ from, to }: Frames = {}) {
  if (from && to) {
    return frameRank(from) === frameRank(to) ? `${intervalLabel(from)} only` : `${intervalLabel(from)} to ${intervalLabel(to)}`;
  }
  return from ? `${intervalLabel(from)} and longer` : to ? `${intervalLabel(to)} and shorter` : 'All timeframes';
}
