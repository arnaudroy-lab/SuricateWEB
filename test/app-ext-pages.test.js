// Pages d'une extension (crochet `pages()` du module d'interface) : une entrée dans le menu, une adresse /app/<id>, une vue rendue par l'extension.
import test from 'node:test';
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
    dbm.db.close();
  }
});
