// The entry script a page names. Every build renames it, so a page whose own differs from the one the server now
// serves was opened before an update.
export const entryOf = (html: string) => /<script type="module"[^>]*\ssrc="([^"]+)"/.exec(html)?.[1];

export const WORKER_FAILED = 'workerfailed';
const RELOAD_DELAY_MS = 600;

let check: Promise<boolean> | null = null;

// A page left open across an update asks for files only the old build had. Resolves true when that is the case, with
// the page about to reload onto the new build.
export function reloadIfUpdated(announce: () => void): Promise<boolean> {
  return (check ??= (async () => {
    const mine = document.querySelector('script[type=module][src]')?.getAttribute('src');
    const html = await fetch('/', { cache: 'no-store' })
      .then((r) => (r.ok ? r.text() : ''))
      .catch(() => '');
    const served = entryOf(html);
    if (!mine || !served || served === mine) {
      check = null;
      return false;
    }
    announce();
    setTimeout(() => location.reload(), RELOAD_DELAY_MS);
    return true;
  })());
}
