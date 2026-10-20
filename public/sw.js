self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      if (windows.some((w) => w.visibilityState === 'visible')) {
        return;
      }
      const res = await fetch('/api/alerts/latest', { cache: 'no-store' }).catch(() => null);
      const latest = res && res.ok ? await res.json().catch(() => null) : null;
      await self.registration.showNotification(latest ? latest.text : 'tickr alert', {
        body: latest ? latest.message || `Price ${Number(latest.price).toLocaleString('en-US')}` : 'An alert fired.',
        tag: latest ? `alert-${latest.alertId}-${latest.time}` : 'tickr-alert',
        data: { symbol: latest ? latest.symbol : null },
      });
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
