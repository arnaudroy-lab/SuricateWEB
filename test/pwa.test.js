import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { startServer } from '../test-support/server.js';

const pngSize = (buf) => {
  assert.equal(buf.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', 'signature PNG');
  assert.equal(buf.subarray(12, 16).toString('ascii'), 'IHDR');
  return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
};

test('icônes PWA : PNG aux tailles exigées pour l’installation', () => {
  for (const [file, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]]) {
    assert.deepEqual(pngSize(readFileSync(new URL(`../public/${file}`, import.meta.url))), { w: size, h: size }, file);
  }
});

const srv = await startServer();
test.after(() => srv.stop());

test('manifest : lié dans le head et servi comme manifeste web', async () => {
  const html = await srv.get('/');
  assert.equal(html.status, 200);
  assert.match(html.headers.get('content-type'), /text\/html/);
  assert.match(html.text, /<link rel="manifest" href="\/manifest\.webmanifest">/);
  assert.match(html.text, /name="theme-color"/);
  assert.match(html.text, /rel="apple-touch-icon" href="\/apple-touch-icon\.png"/);

  const man = await srv.get('/manifest.webmanifest');
  assert.equal(man.status, 200);
  assert.match(man.headers.get('content-type'), /^application\/manifest\+json/);
  const json = JSON.parse(man.text);
  assert.equal(json.short_name, 'SuricateWeb');
  assert.equal(json.start_url, '/app', "l'application installée s'ouvre à /app, adresse stable même quand « / » sert une page de présentation");
  assert.equal(json.scope, '/');
  assert.equal(json.display, 'standalone');
  assert.equal(json.lang, 'fr');
  assert.ok(json.icons.some((i) => i.sizes === '192x192' && i.type === 'image/png'));
  assert.ok(json.icons.some((i) => i.sizes === '512x512' && i.type === 'image/png'));

  for (const path of ['/icon-192.png', '/icon-512.png', '/apple-touch-icon.png', '/sw.js']) {
    const res = await srv.get(path);
    assert.equal(res.status, 200, path);
  }
  assert.match((await srv.get('/sw.js')).text, /addEventListener\('fetch'/);
  assert.match((await srv.get('/sw.js')).text, /SHELL = \['\/app'/, 'la coque est mise en cache sous /app');
  const sw = (await srv.get('/sw.js')).text;
  assert.match(sw, /inShell\(url\.pathname\)\) return;/, "seule la coque de l'application est interceptée : les pages publiques et l'API passent par le navigateur");
  assert.ok(!/\/outils|\/blog|\/guides/.test(sw), 'aucune page publique nommée dans le service worker');
  assert.match((await srv.get('/icon-192.png')).headers.get('content-type'), /^image\/png/);
});

/** Exécute public/sw.js dans un faux contexte de service worker : retourne ses écouteurs et ce qu'il affiche / ouvre. */
async function loadWorker() {
  const { runInNewContext } = await import('node:vm');
  const listeners = {};
  const shown = [];
  const opened = [];
  const windows = [];
  const self = {
    location: { origin: 'https://suricate.example' },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    registration: { showNotification: async (title, options) => { shown.push({ title, options }); } },
    clients: { matchAll: async () => windows, openWindow: async (url) => { opened.push(url); }, claim: async () => {} },
    skipWaiting: async () => {},
  };
  runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), { self, URL, caches: {}, fetch: async () => {}, Response, Set, Promise });
  /** Lance un évènement et attend la promesse passée à waitUntil. */
  const fire = async (type, event) => {
    let pending;
    listeners[type]({ ...event, waitUntil: (p) => { pending = p; } });
    await pending;
  };
  return { fire, shown, opened, windows };
}
const pushOf = (value) => ({ data: { json: () => (typeof value === 'string' ? JSON.parse(value) : value), text: () => String(value) } });

test('push : le service worker affiche toujours une notification, limitée à l’application', async () => {
  const w = await loadWorker();
  await w.fire('push', pushOf({ title: 'Boutique — site injoignable', body: 'Délai dépassé', url: '/app/sites/7', tag: 'site-7' }));
  // Les objets viennent d'un autre contexte vm (prototypes différents) : on compare leur forme JSON.
  assert.deepEqual(JSON.parse(JSON.stringify(w.shown[0])), {
    title: 'Boutique — site injoignable',
    options: { body: 'Délai dépassé', icon: '/icon-192.png', tag: 'site-7', renotify: true, data: { url: '/app/sites/7' } },
  });
  // Un message sans étiquette ne remplace rien : pas de « renotify » (le navigateur le refuse sans tag).
  await w.fire('push', pushOf({ title: 'Test' }));
  assert.equal('renotify' in w.shown[1].options, false);
  // Charge illisible, ou vide : une notification quand même (exigence des navigateurs).
  await w.fire('push', pushOf('pas du JSON'));
  assert.equal(w.shown[2].title, 'SuricateWeb');
  await w.fire('push', { data: null });
  assert.equal(w.shown[3].title, 'SuricateWeb');
  // L'adresse vient du réseau : jamais de site extérieur ni de chemin hors de l'application.
  for (const url of ['https://pirate.example/app', '//pirate.example/app', 'javascript:alert(1)', '/api/account', '/applications']) {
    await w.fire('push', pushOf({ title: 'x', url }));
    assert.equal(w.shown.at(-1).options.data.url, '/app', url);
  }
  // Textes bornés.
  await w.fire('push', pushOf({ title: 't'.repeat(500), body: 'b'.repeat(2000) }));
  assert.equal(w.shown.at(-1).title.length, 120);
  assert.equal(w.shown.at(-1).options.body.length, 300);
});

test('clic sur une notification : ouvre le site concerné (fenêtre existante réutilisée)', async () => {
  const w = await loadWorker();
  let closed = 0;
  const click = (url) => ({ notification: { close: () => { closed++; }, data: { url } } });
  await w.fire('notificationclick', click('/app/sites/7'));
  assert.equal(closed, 1);
  assert.deepEqual([...w.opened], ['/app/sites/7'], 'aucune fenêtre : on en ouvre une');
  const calls = [];
  w.windows.push({ url: 'https://suricate.example/app', focus: async () => calls.push('focus'), navigate: async (u) => calls.push(`navigate ${u}`) });
  await w.fire('notificationclick', click('/app/sites/9'));
  assert.deepEqual(calls, ['focus', 'navigate /app/sites/9']);
  assert.deepEqual([...w.opened], ['/app/sites/7'], 'la fenêtre existante est réutilisée');
});
