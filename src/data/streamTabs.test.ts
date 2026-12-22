import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shareConnections } from './streamTabs';

type Held = { name: string };

class Browser {
  held: Held[] = [];
  channels: { onmessage: (() => void) | null }[] = [];
  private counting = Promise.resolve();

  locks = {
    request: async (name: string, a: unknown, b?: () => unknown) => {
      const run = (b ?? a) as () => unknown;
      if (name.endsWith('count')) {
        return (this.counting = this.counting.then(async () => void (await run())));
      }
      await null;
      const entry: Held = { name };
      this.held.push(entry);
      await run();
      this.held.splice(this.held.indexOf(entry), 1);
    },
    query: async () => ({ held: this.held }),
  };

  openTab(hidden: boolean) {
    const listeners: (() => void)[] = [];
    const doc = { hidden, addEventListener: (_: string, fn: () => void) => listeners.push(fn) };
    const { channels } = this;
    const tab = { streaming: true, show: (on: boolean) => ((doc.hidden = !on), listeners.forEach((fn) => fn())) };
    vi.stubGlobal('navigator', { locks: this.locks });
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        onmessage: (() => void) | null = null;
        constructor() {
          channels.push(this);
        }
        postMessage() {
          channels.forEach((c) => c !== this && c.onmessage?.());
        }
      },
    );
    shareConnections({ pause: () => (tab.streaming = false), resume: () => (tab.streaming = true) }, doc as unknown as Document);
    return tab;
  }
}

const settle = () => new Promise((r) => setTimeout(r, 20));

describe('tabs sharing the browser’s connections', () => {
  let browser: Browser;
  beforeEach(() => {
    browser = new Browser();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('leaves four tabs streaming, the one looked at among them', async () => {
    const tabs = Array.from({ length: 7 }, () => browser.openTab(true));
    const seen = browser.openTab(false);
    await settle();
    expect(seen.streaming).toBe(true);
    expect([...tabs, seen].filter((t) => t.streaming)).toHaveLength(4);
  });

  it('gives a tab its stream back as soon as it is looked at, and takes one from a hidden tab', async () => {
    const tabs = Array.from({ length: 6 }, () => browser.openTab(true));
    await settle();
    const quiet = tabs.find((t) => !t.streaming)!;
    quiet.show(true);
    expect(quiet.streaming).toBe(true);
    await settle();
    expect(quiet.streaming).toBe(true);
    expect(tabs.filter((t) => t.streaming)).toHaveLength(4);
  });

  it('leaves a few tabs alone, hidden or not', async () => {
    const tabs = [browser.openTab(true), browser.openTab(true), browser.openTab(false), browser.openTab(true)];
    await settle();
    expect(tabs.every((t) => t.streaming)).toBe(true);
  });
});
