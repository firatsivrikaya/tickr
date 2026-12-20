import { delimiter, join } from 'node:path';

type Env = Record<string, string | undefined>;
export type Launch = [command: string, args: string[]];

const WINDOWS = ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'];
const MAC = ['Google Chrome', 'Microsoft Edge', 'Brave Browser', 'Chromium'];
const LINUX = ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser', 'microsoft-edge-stable', 'microsoft-edge', 'brave-browser', 'brave'];

function candidates(platform: string, env: Env): string[] {
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter((root) => root !== undefined);
    return WINDOWS.flatMap((path) => roots.map((root) => `${root}\\${path}`));
  }
  if (platform === 'darwin') {
    const roots = ['/Applications', ...(env.HOME ? [join(env.HOME, 'Applications')] : [])];
    return MAC.flatMap((name) => roots.map((root) => `${root}/${name}.app/Contents/MacOS/${name}`));
  }
  const dirs = (env.PATH ?? '').split(delimiter).filter(Boolean);
  return LINUX.flatMap((name) => dirs.map((dir) => join(dir, name)));
}

export function tabLaunch(platform: string, url: string): Launch {
  if (platform === 'win32') {
    return ['cmd', ['/c', 'start', '', url]];
  }
  return [platform === 'darwin' ? 'open' : 'xdg-open', [url]];
}

// Chromium browsers draw `--app` pages in a window of their own, with no tabs or address bar.
export function windowLaunch(platform: string, env: Env, exists: (path: string) => boolean, url: string): Launch {
  const browser = env.TICKR_OPEN === 'tab' ? undefined : candidates(platform, env).find(exists);
  return browser ? [browser, [`--app=${url}`]] : tabLaunch(platform, url);
}
