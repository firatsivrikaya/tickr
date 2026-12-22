import type { ServerStream } from './serverStream';

const MAX_STREAMS = 4;
const HOLDING = 'streaming-tabs';
const COUNTING = 'streaming-tabs-count';

// A browser opens six connections to a site for all its tabs together, and every tab's stream keeps one for good, so
// the sixth tab would leave none for requests and a seventh couldn't even load. Past four, hidden tabs give theirs up
// until they are looked at again. The locks count the tabs, as a closed or crashed one lets go of its own.
export function shareConnections(stream: Pick<ServerStream, 'pause' | 'resume'>, page = document) {
  const { locks } = navigator;
  if (!locks || typeof BroadcastChannel === 'undefined') {
    return;
  }
  const channel = new BroadcastChannel(HOLDING);
  let release: (() => void) | null = null;

  const hold = () => {
    if (release) {
      return;
    }
    let held = true;
    let letGo = () => {};
    release = () => {
      held = false;
      release = null;
      letGo();
    };
    void locks.request(HOLDING, { mode: 'shared' }, () => {
      if (!held) {
        return;
      }
      channel.postMessage('');
      void yieldIfCrowded();
      return new Promise<void>((resolve) => (letGo = resolve));
    });
  };

  const yieldIfCrowded = () =>
    locks.request(COUNTING, async () => {
      const streams = (await locks.query()).held?.filter((l) => l.name === HOLDING).length ?? 0;
      if (release && page.hidden && streams > MAX_STREAMS) {
        stream.pause();
        release();
      }
    });

  channel.onmessage = () => void yieldIfCrowded();
  page.addEventListener('visibilitychange', () => {
    if (page.hidden) {
      void yieldIfCrowded();
    } else if (!release) {
      stream.resume();
      hold();
    }
  });
  hold();
}
