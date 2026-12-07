// Page « Rapport » de l'application : choix des sites et des données, adresse du rapport, choix mémorisé.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPage, findChrome } from '../test-support/browser.js';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'suricate-appfollowup-'));
process.env.CHROME_PATH = '/nonexistent/chrome';
process.env.SURICATE_CAPTURES = '0';

const dbm = await import('../src/db.js');
const { createApp } = await import('../src/app.js');
const skip = !findChrome() && 'Chrome/Chromium introuvable';

const auth = {
  authenticate: () => ({ user: { id: 1, name: 'alice' }, account: { id: 1 } }),
  register: ({ route }) => route('GET', '/api/auth', () => ({ required: true, authenticated: true, user: { name: 'alice' } }), { public: true }),
};
const mk = (name) => dbm.createWatch({ name, url: `https://${name.toLowerCase()}.test/`, interval: 5, enabled: false, config: { checks: { dns: false, tls: false, rdap: false } } });

test('page Rapport : sites cochés, données cochables, adresse du rapport, choix mémorisé', { skip, timeout: 90000 }, async () => {
  const [a, b] = [await mk('Alpha'), await mk('Bravo')];
  const app = createApp({ auth });
  const base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1')}`;
  const page = await openPage(`${base}/app/rapport`);
  const wait = (expr, ms = 8000) => page.run(`new Promise((res, rej) => { const t0 = Date.now(); const i = setInterval(() => { let ok = false; try { ok = !!(${expr}); } catch {} if (ok) { clearInterval(i); res(true); } else if (Date.now() - t0 > ${ms}) { clearInterval(i); rej(new Error('délai dépassé : ' + ${JSON.stringify(expr)})); } }, 50); })`);
  const href = () => page.run('document.querySelector(".page-head ~ .actions a.btn.primary").getAttribute("href")');
  try {
    await wait('document.querySelectorAll(".fu-grid input[type=checkbox]").length >= 6');
    assert.equal(await page.run('document.querySelector(".nav a.active").dataset.nav'), 'rapport');
    assert.equal(await page.run('document.querySelectorAll(".fu-grid .card:first-child .check-row input").length'), 2, 'un site par case');
    const q = new URLSearchParams((await href()).split('?')[1]);
    assert.deepEqual(q.get('ids').split(',').map(Number).sort(), [a.id, b.id], 'tous les sites cochés au départ');
    assert.equal(q.get('sections'), 'summary,todo,uptime,expiry');
    assert.match(q.get('tz'), /^-?\d+$/);

    // On décoche Bravo et la disponibilité.
    await page.run('[...document.querySelectorAll(".check-row")].find((l) => l.textContent.includes("Bravo")).querySelector("input").click()');
    await page.run('[...document.querySelectorAll(".check-row")].find((l) => l.textContent.includes("Disponibilité")).querySelector("input").click()');
    const q2 = new URLSearchParams((await href()).split('?')[1]);
    assert.equal(q2.get('ids'), String(a.id));
    assert.equal(q2.get('sections'), 'summary,todo,expiry');

    // Rechargement : le choix est mémorisé.
    await page.navigate(`${base}/app/rapport`);
    await wait('document.querySelectorAll(".fu-grid input[type=checkbox]").length >= 6');
    assert.equal(new URLSearchParams((await href()).split('?')[1]).get('ids'), String(a.id));

    // Plus aucun site : le bouton est inactif.
    await page.run('[...document.querySelectorAll(".check-row")].find((l) => l.textContent.includes("Alpha")).querySelector("input").click()');
    assert.equal(await href(), '#');
    assert.equal(await page.run('document.querySelector(".page-head ~ .actions a.btn.primary").getAttribute("aria-disabled")'), 'true');
  } finally {
    await page.close();
    await app.stop();
    dbm.db.close();
  }
});
