/*
 * Service worker: lets the hosted game start without a connection.
 * Newest first: every visit asks the server for the page, and the saved copy is
 * used only if that fails or is slow, so players who are online run the latest
 * version and can find each other's Rooms (docs/adr/0003-installable-hosted-game.md).
 */

// Every GitHub Pages project of one account shares an origin, and so its caches: touch only our own.
const CACHE_PREFIX = 'fuse-frenzy-';
const CACHE = `${CACHE_PREFIX}v1`;
const SLOW_NETWORK_MS = 3000;

const PAGE = new URL('./', self.location.href).href;
const FILES = [
  PAGE,
  ...['manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png'].map(
    path => new URL(path, PAGE).href,
  ),
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then(cache => cache.addAll(FILES.map(url => new Request(url, { cache: 'no-cache' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches
      .keys()
      .then(names => names.filter(name => name.startsWith(CACHE_PREFIX) && name !== CACHE))
      .then(old => Promise.all(old.map(name => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  const url = new URL(event.request.url);
  url.search = '';
  if (url.href === `${PAGE}index.html`) url.href = PAGE;
  if (!FILES.includes(url.href)) return; // not ours: the browser handles it as usual

  const fresh = fetchAndSave(url.href);
  event.waitUntil(fresh.catch(() => {})); // a slow answer is still saved for next time
  event.respondWith(newestAvailable(url.href, fresh));
});

/** Fetches a file and saves it. Rejects unless the server sent the file itself. */
async function fetchAndSave(url) {
  // redirect: 'error' so a Wi-Fi sign-in page is never mistaken for the game.
  const response = await fetch(url, { cache: 'no-cache', redirect: 'error' });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const cache = await caches.open(CACHE);
  await cache.put(url, response.clone());
  return response;
}

/** The fresh response, or the saved one if the network fails or is too slow. */
async function newestAvailable(url, fresh) {
  const cache = await caches.open(CACHE);
  const saved = await cache.match(url);
  if (!saved) return fresh;
  const slow = new Promise(resolve => setTimeout(resolve, SLOW_NETWORK_MS, saved));
  return Promise.race([fresh.catch(() => saved), slow]);
}
