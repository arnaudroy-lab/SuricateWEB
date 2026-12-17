// Pages d'une extension (crochet `pages()` du module d'interface) : une entrée dans le menu, une adresse /app/<id>, une vue rendue par l'extension.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPage, findChrome } from '../test-support/browser.js';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'suricate-extpages-'));
process.env.CHROME_PATH = '/nonexistent/chrome';
process.env.SURICATE_CAPTURES = '0';

const dbm = await import('../src/db.js');
const { createApp } = await import('../src/app.js');
const { setExtension } = await import('../src/extension.js');

// La base est partagée par les tests du fichier : fermée une seule fois, à la fin.
after(() => dbm.db.close());

const skip = !findChrome() && 'Chrome/Chromium introuvable';

// Module d'interface de l'extension : une page valide, une qui usurpe « alertes », une à l'identifiant invalide.
const MODULE = `export default (UI) => ({
  pages: () => [
    { id: 'exemple', label: 'Exemple', icon: 'shield', render: async () => UI.h('div', { class: 'ext-page' }, 'Vue de l\\'extension') },
    { id: 'alertes', label: 'Usurpation', icon: 'bell', render: () => UI.h('div', {}, 'non') },
    { id: 'Mauvais Id', label: 'Invalide', icon: 'bell', render: () => UI.h('div', {}, 'non') },
  ],
});`;

const auth = {
  authenticate: () => ({ user: { id: 1, name: 'alice' }, account: { id: 1 } }),
  register: ({ route }) => route('GET', '/api/auth', () => ({ required: true, authenticated: true, user: { name: 'alice' } }), { public: true }),
};

test('pages d\'extension : entrée de menu, adresse propre, vue rendue ; identifiants réservés ou invalides ignorés', { skip, timeout: 90000 }, async () => {
  const extension = {
    name: 'exemple',
    ui: { script: '/ext-exemple.js' },
    publicHandlers: [{ pattern: /^\/ext-exemple\.js$/, handle: (req, res) => { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(MODULE); } }],
  };
  setExtension(extension);
  const app = createApp({ auth, extension });
  const base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1')}`;
  const page = await openPage(`${base}/app`);
  const wait = (expr, ms = 8000) => page.run(`new Promise((res, rej) => { const t0 = Date.now(); const i = setInterval(() => { let ok = false; try { ok = !!(${expr}); } catch {} if (ok) { clearInterval(i); res(true); } else if (Date.now() - t0 > ${ms}) { clearInterval(i); rej(new Error('délai dépassé : ' + ${JSON.stringify(expr)})); } }, 50); })`);
  try {
    await wait('document.querySelector(".nav a")');
    const hrefs = await page.run('[...document.querySelectorAll(".nav a")].map((a) => a.getAttribute("href"))');
    assert.deepEqual(hrefs, ['/app', '/app/alertes', '/app/rapport', '/app/exemple', '/app/reglages'], 'une seule entrée ajoutée, après Rapport et avant Réglages');
    await page.run('document.querySelector(\'.nav a[href="/app/exemple"]\').click()');
    await wait('document.querySelector(".ext-page")');
    assert.equal(await page.run('location.pathname'), '/app/exemple');
    assert.equal(await page.run('document.querySelector(".nav a.active").dataset.nav'), 'exemple');
    // Accès direct (signet, rechargement) : le serveur sert l'application, le routeur affiche la vue de l'extension.
    await page.navigate(`${base}/app/exemple`);
    await wait('document.querySelector(".ext-page")');
    assert.equal(await page.run('document.querySelector(".ext-page").textContent'), 'Vue de l\'extension');
  } finally {
    await page.close();
    await app.stop();
    setExtension(null);
  }
});

test('formulaire d\'un site : le crochet formSection reçoit le site modifié (son identifiant)', { skip, timeout: 90000 }, async () => {
  const module = `export default (UI) => ({
    formSection: (c, { site }) => {
      (window.__formSites ||= []).push(site ? site.id : null);
      return { node: UI.h('div', { class: 'ext-form' }, site ? 'site ' + site.id : 'nouveau site'), read: () => ({}) };
    },
  });`;
  const extension = {
    name: 'exemple',
    ui: { script: '/ext-form.js' },
    publicHandlers: [{ pattern: /^\/ext-form\.js$/, handle: (req, res) => { res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(module); } }],
  };
  setExtension(extension);
  const app = createApp({ auth, extension });
  const base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1')}`;
  const created = await fetch(`${base}/api/watches`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'http://127.0.0.1:9/', name: 'Exemple' }) });
  assert.equal(created.status, 200, 'le site est créé');
  const { id } = await created.json();
  const page = await openPage(`${base}/app/sites/${id}`);
  const wait = (expr, ms = 8000) => page.run(`new Promise((res, rej) => { const t0 = Date.now(); const i = setInterval(() => { let ok = false; try { ok = !!(${expr}); } catch {} if (ok) { clearInterval(i); res(true); } else if (Date.now() - t0 > ${ms}) { clearInterval(i); rej(new Error('délai dépassé : ' + ${JSON.stringify('${expr}')})); } }, 50); })`);
  try {
    await wait('[...document.querySelectorAll("button")].some((b) => b.textContent.trim() === "Modifier")');
    await page.run('[...document.querySelectorAll("button")].find((b) => b.textContent.trim() === "Modifier").click()');
    await wait('document.querySelector(".ext-form")');
    assert.equal(await page.run('document.querySelector(".ext-form").textContent'), `site ${id}`);
    assert.deepEqual(await page.run('window.__formSites'), [id]);
  } finally {
    await page.close();
    await app.stop();
    setExtension(null);
  }
});
