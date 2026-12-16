// The address lobby.ws served another app before this one. That app registered a service worker from
// this path, for every page of the address, and a browser that was there still runs it. The browser asks
// for this file again when it opens the page, and puts what is below in the old worker's place. It takes
// over at once, deletes the old worker's cache and takes itself out of the browser. It answers no request
// and leaves the pages that are open alone. Nothing of this page registers a service worker.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => {
  event.waitUntil(caches.delete('lobby-shell-v1').then(() => self.registration.unregister()));
});
