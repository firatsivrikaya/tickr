import type { Interval } from '../data/intervals';
import { framesLabel, type Frames } from '../frames';
import type { MenuItem } from './contextMenu';

export function framesItem(interval: Interval, current: Frames | undefined, set: (frames: Frames | undefined) => void, custom: () => void): MenuItem {
  const quick = [undefined, { from: interval, to: interval }, { from: interval }, { to: interval }];
  const chosen = framesLabel(current);
  return {
    label: 'Show on',
    submenu: () => [
      ...quick.map((frames) => ({ label: framesLabel(frames), checked: framesLabel(frames) === chosen, action: () => set(frames) })),
      ...(quick.some((frames) => framesLabel(frames) === chosen) ? [] : [{ label: chosen, checked: true, action: () => {} }]),
      'separator',
      { label: 'Custom range…', action: custom },
    ],
  };
}
