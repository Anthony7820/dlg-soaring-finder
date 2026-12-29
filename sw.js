/* ===========================================================================
   sw.js — offline shell for the soaring finder.

   THE RULE THAT MATTERS: a soaring app must never show a stale forecast.
   Yesterday's convective numbers look exactly like today's, and a pilot has
   no way to tell. So the live data services are NOT intercepted at all --
   they go straight to the network and fail honestly when there is no signal,
   which the app already handles by degrading to the proxy or saying it
   cannot solve.

   What IS cached:
     - the app shell, network-first, so fixes land immediately on a good
       connection but the app still opens on a dead one.
     - terrain tiles and basemap tiles, cache-first. Elevation for a given
       z/x/y never changes, so this is both correct and the single biggest
       bandwidth saving available -- the ground you fly most gets downloaded
       once instead of on every visit.
   =========================================================================== */
const VERSION = 'v2.6.0';
const SHELL = 'shell-' + VERSION;
const TILES = 'tiles-' + VERSION;
const TILE_CAP = 600;                      // ~30-60 MB of elevation/basemap

const SHELL_FILES = [
  '/', '/index.html', '/physics.js', '/brief.js', '/airspace.js',
  '/launch.js', '/landcover.js', '/manifest.webmanifest',
  '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/club-icon.svg'
];

// Never touched by the service worker, in any circumstance.
const LIVE_ONLY = [
  'open-meteo.com',        // the forecast itself
  'supabase.co',           // community board, auth
  'nominatim',             // geocoding
  'overpass'               // building footprints
];

const isTile = (u) =>
  /tile|terrarium|elevation|basemaps|\/\d+\/\d+\/\d+\.(png|jpg|webp|pbf)/i.test(u.pathname + u.hostname);

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(SHELL)
      // addAll fails the whole install if any one file 404s, which would leave
      // the app with no offline shell at all; take what we can get.
      .then((c) => Promise.allSettled(SHELL_FILES.map((f) => c.add(f))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== SHELL && k !== TILES).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

async function trim(cacheName, cap) {
  const c = await caches.open(cacheName);
  const keys = await c.keys();
  if (keys.length <= cap) return;
  // Oldest-inserted first; good enough and far cheaper than tracking access.
  await Promise.all(keys.slice(0, keys.length - cap).map((k) => c.delete(k)));
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;

  let url;
  try { url = new URL(req.url); } catch (_) { return; }

  // Live data: do not intercept. Let it hit the network and fail honestly.
  if (LIVE_ONLY.some((h) => url.hostname.includes(h))) return;

  // Tiles: cache-first. Immutable per z/x/y, so a hit is always correct.
  if (isTile(url)) {
    e.respondWith((async () => {
      const c = await caches.open(TILES);
      const hit = await c.match(req);
      if (hit) return hit;
      try {
        const res = await fetch(req);
        if (res && (res.ok || res.type === 'opaque')) {
          c.put(req, res.clone()).then(() => trim(TILES, TILE_CAP)).catch(() => {});
        }
        return res;
      } catch (err) {
        return hit || Response.error();
      }
    })());
    return;
  }

  // Everything else (the shell, CDN libs, fonts): network-first so a fix is
  // never held back by a cache, with the cached copy as the offline fallback.
  e.respondWith((async () => {
    try {
      const res = await fetch(req);
      if (res && res.ok && url.origin === self.location.origin) {
        const c = await caches.open(SHELL);
        c.put(req, res.clone()).catch(() => {});
      }
      return res;
    } catch (err) {
      const hit = await caches.match(req);
      if (hit) return hit;
      if (req.mode === 'navigate') {
        const shell = await caches.match('/index.html');
        if (shell) return shell;
      }
      return Response.error();
    }
  })());
});
