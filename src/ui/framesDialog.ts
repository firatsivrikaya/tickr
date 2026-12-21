import { intervalLabel, type Interval } from '../data/intervals';
import { frameRank, type Frames } from '../frames';
import { promptFields } from './prompt';

const COMMON: Interval[] = ['1s', '5s', '15s', '30s', '1m', '3m', '5m', '15m', '30m', '45m', '1h', '2h', '4h', '1d', '1w', '1M', '3M', '12M'];
const ANY = 'any';

export async function askFrames(dialog: HTMLDialogElement, interval: Interval, current: Frames = {}): Promise<{ frames: Frames | undefined } | null> {
  const { from, to } = current;
  const intervals = [...new Set([...COMMON, interval, ...(from ? [from] : []), ...(to ? [to] : [])])].sort((a, b) => frameRank(a) - frameRank(b));
  const options = [ANY, ...intervals.map(intervalLabel)];
  const values = await promptFields(dialog, 'Show on timeframes', [
    { label: 'Shortest', value: from ? intervalLabel(from) : ANY, options },
    { label: 'Longest', value: to ? intervalLabel(to) : ANY, options },
  ]);
  if (!values) {
    return null;
  }
  let [low, high] = values.map((label) => intervals.find((iv) => intervalLabel(iv) === label));
  if (low && high && frameRank(low) > frameRank(high)) {
    [low, high] = [high, low];
  }
  return { frames: low || high ? { ...(low && { from: low }), ...(high && { to: high }) } : undefined };
}
