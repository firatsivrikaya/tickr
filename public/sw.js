self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

const SHOWN = new Request('/alerts-shown');
const MANY = 5;
const tagOf = (e) => `alert-${e.alertId}-${e.symbol}-${e.time}`;

// A push carries no text and several can arrive as one, so the log says what's new: everything since the last one
// shown here, kept in a cache as a worker can be stopped between pushes.
async function newEvents(log) {
  const cache = await caches.open('tickr-push').catch(() => null);
  if (!cache) {
    return log.slice(0, 1);
  }
  const held = await cache.match(SHOWN);
  const shown = new Set(held ? await held.json().catch(() => []) : []);
  // Pushes overlap, and a late one can hold an older log; a tag stays until it's long out of it.
  const all = [...new Set([...log.map(tagOf), ...shown])].slice(0, 500);
  await cache.put(SHOWN, new Response(JSON.stringify(all)));
  return held ? log.filter((e) => !shown.has(tagOf(e))) : log.slice(0, 1);
}

const show = (e) =>
  self.registration.showNotification(e.text, {
    body: e.message || `Price ${Number(e.price).toLocaleString('en-US')}`,
    tag: tagOf(e),
    data: { symbol: e.symbol },
  });

self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      const res = await fetch('/api/alerts/log', { cache: 'no-store' }).catch(() => null);
      const log = res && res.ok ? await res.json().catch(() => null) : null;
      const events = Array.isArray(log) ? await newEvents(log) : null;
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (windows.some((w) => w.visibilityState === 'visible')) {
        return;
      }
      if (!events?.length && !log?.length) {
        await self.registration.showNotification('tickr alert', { body: 'An alert fired.', tag: 'tickr-alert', data: { symbol: null } });
        return;
      }
      // A push must show something, so one that finds its alert already shown shows it again in place.
      if (events.length > MANY) {
        const names = events.map((e) => e.text).slice(0, MANY);
        await self.registration.showNotification(`${events.length} alerts fired`, { body: `${names.join('\n')}\n…`, tag: 'tickr-alerts', data: { symbol: null } });
        return;
      }
      await Promise.all((events.length ? [...events].reverse() : log.slice(0, 1)).map(show));
    })(),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const symbol = event.notification.data && event.notification.data.symbol;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (windows.length) {
        await windows[0].focus();
        if (symbol) {
          windows[0].postMessage({ type: 'open-symbol', symbol });
        }
        return;
      }
      await self.clients.openWindow(symbol ? `/?symbol=${encodeURIComponent(symbol)}` : '/');
    })(),
  );
});
