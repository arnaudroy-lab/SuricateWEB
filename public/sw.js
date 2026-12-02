// SuricateWeb — coque de l'application installable.
// Le réseau prime : le cache ne sert que hors ligne, et SEULEMENT pour la coque de l'application (/app, /app/… et ses fichiers). Tout le reste (API, flux
// d'événements, pages de statut, et les pages publiques de la version hébergée : accueil, blog, outils) passe directement par le navigateur : le service
// worker ne les intercepte pas, ne les met pas en cache et ne modifie pas leurs en-têtes de requête (Sec-Fetch-*).

const CACHE = 'suricateweb-coque-8'; // incrémenté : le service worker ne touche plus qu'à la coque (les anciennes entrées, pages publiques comprises, sont purgées) ; avant : le routeur de l'application lit le chemin (/app/sites/3…) et non plus l'ancre ; la coque est servie pour tout /app/…
const SHELL = ['/app', '/app.js', '/layout.js', '/i18n.js', '/locales/en.json', '/qr.js', '/report.js', '/style.css', '/fonts/inter-latin.woff2', '/fonts/space-grotesk-latin.woff2', '/manifest.webmanifest', '/favicon.svg', '/favicon-32.png', '/icon-192.png', '/icon-512.png', '/apple-touch-icon.png'];

/** La coque : la page de l'application (/app, /app/sites/3…) et les fichiers listés dans SHELL. */
const SHELL_PATHS = new Set(SHELL);
const inShell = (pathname) => pathname === '/app' || pathname.startsWith('/app/') || SHELL_PATHS.has(pathname);

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !inShell(url.pathname)) return;
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(async () => (await caches.match(request)) || (request.mode === 'navigate' ? caches.match('/app') : undefined) || Response.error()),
  );
});
