import { describe, expect, it } from 'vitest';
import { windowLaunch } from './appWindow.ts';

const URL = 'http://127.0.0.1:8787';
const only = (...paths: string[]) => (path: string) => paths.includes(path);

describe('windowLaunch', () => {
  it('opens an app window in the first Chromium browser it finds', () => {
    const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
    const env = { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' };
    expect(windowLaunch('win32', env, only(edge), URL)).toEqual([edge, [`--app=${URL}`]]);
    const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    expect(windowLaunch('darwin', { HOME: '/Users/a' }, only(chrome), URL)).toEqual([chrome, [`--app=${URL}`]]);
    expect(windowLaunch('linux', { PATH: '/usr/local/bin:/usr/bin' }, only('/usr/bin/chromium', '/usr/bin/brave'), URL)).toEqual([
      '/usr/bin/chromium',
      [`--app=${URL}`],
    ]);
  });

  it('falls back to the default browser without one, or when asked for a tab', () => {
    expect(windowLaunch('win32', {}, () => true, URL)).toEqual(['cmd', ['/c', 'start', '', URL]]);
    expect(windowLaunch('darwin', {}, () => false, URL)).toEqual(['open', [URL]]);
    expect(windowLaunch('linux', { PATH: '/usr/bin' }, () => false, URL)).toEqual(['xdg-open', [URL]]);
    expect(windowLaunch('linux', { PATH: '/usr/bin', TICKR_OPEN: 'tab' }, () => true, URL)).toEqual(['xdg-open', [URL]]);
  });
});
