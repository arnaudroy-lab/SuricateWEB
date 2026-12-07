import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../test-support/server.js';
import { openPage, findChrome } from '../test-support/browser.js';

// Routeur de l'interface : les pages ont une adresse (/app, /app/alertes, /app/reglages, /app/sites/<id>), plus d'ancre « #/… ».
const srv = await startServer({ env: { SURICATE_DEMO: '1' } });
test.after(() => srv.stop());

const skip = !findChrome() && 'Chrome/Chromium introuvable';

test('interface : adresses par chemin, navigation sans rechargement, précédent/suivant, ancres d\'origine converties', { skip, timeout: 90000 }, async () => {
  const id = (await srv.post('/api/watches', { url: 'http://127.0.0.1:9/', name: 'Site routé', interval: 15 })).json.id;
  const page = await openPage(`${srv.base}/`);
  const wait = (expr, ms = 8000) => page.run(`new Promise((res, rej) => { const t0 = Date.now(); const i = setInterval(() => { let ok = false; try { ok = !!(${expr}); } catch {} if (ok) { clearInterval(i); res(true); } else if (Date.now() - t0 > ${ms}) { clearInterval(i); rej(new Error('délai : ' + ${JSON.stringify(expr)})); } }, 80); })`);
  const where = () => page.run('location.pathname + location.search + location.hash');
  try {
    await page.run(`fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'boss', password: 'motdepasse-test-1' }) }).then((r) => r.status)`);

    // Installation autonome : « / » sert l'application, dont l'adresse devient /app.
    await page.navigate(`${srv.base}/`);
    await wait('document.querySelector(".sidebar")');
    assert.equal(await where(), '/app');

    // Les liens du menu sont de vraies adresses ; un clic ne recharge pas la page (un marqueur posé sur window survit).
    const hrefs = await page.run('[...document.querySelectorAll(".nav a")].map((a) => a.getAttribute("href"))');
    assert.deepEqual(hrefs, ['/app', '/app/alertes', '/app/rapport', '/app/reglages']);
    await page.run('window.__marqueur = 1');
    await page.run('document.querySelector(\'.nav a[href="/app/reglages"]\').click()');
    await wait('document.querySelector(".settings")');
    assert.equal(await where(), '/app/reglages');
    assert.equal(await page.run('window.__marqueur'), 1, 'navigation sans rechargement');
    assert.equal(await page.run('document.querySelector(".nav a.active").dataset.nav'), 'reglages');

    // Une fiche de site, puis « précédent » ramène aux réglages.
    await page.run(`history.pushState(null, '', '/app/sites/${id}'); dispatchEvent(new PopStateEvent('popstate'))`);
    await wait('document.querySelector(".detail-head")');
    await page.run('history.back()');
    await wait('document.querySelector(".settings")');
    assert.equal(await where(), '/app/reglages');
    assert.equal(await page.run('window.__marqueur'), 1);

    // Accès direct (signet, rechargement) à une sous-page : le serveur sert l'application, le routeur affiche la bonne page.
    await page.navigate(`${srv.base}/app/sites/${id}/domaine`);
    await wait('document.querySelector(".detail-head")');
    assert.equal(await where(), `/app/sites/${id}/domaine`);
    await page.navigate(`${srv.base}/app/alertes`);
    await wait('document.querySelector(".alerts-page, .alert, .empty")');
    assert.equal(await page.run('document.querySelector(".nav a.active").dataset.nav'), 'alertes');

    // Une ancre d'origine (signet, application installée avant /app) est convertie sans recharger, et affiche la bonne page.
    await page.navigate(`${srv.base}/app#/sites/${id}`);
    await wait('document.querySelector(".detail-head")');
    assert.equal(await where(), `/app/sites/${id}`);
    await page.navigate(`${srv.base}/#/reglages`);
    await wait('document.querySelector(".settings")');
    assert.equal(await where(), '/app/reglages');
  } finally {
    await page.close();
  }
});
