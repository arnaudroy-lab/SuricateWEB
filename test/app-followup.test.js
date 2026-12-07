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
  const [a, b, c] = [await mk('Alpha'), await mk('Bravo'), await mk('Charlie')];
  const g = await dbm.createGroup({ name: 'Client A' });
  for (const w of [a, b]) await dbm.db.run('UPDATE watches SET group_id = ? WHERE id = ?', [g.id, w.id]);
  const app = createApp({ auth });
  const base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1')}`;
  const page = await openPage(`${base}/app/rapport`);
  const wait = (expr, ms = 8000) => page.run(`new Promise((res, rej) => { const t0 = Date.now(); const i = setInterval(() => { let ok = false; try { ok = !!(${expr}); } catch {} if (ok) { clearInterval(i); res(true); } else if (Date.now() - t0 > ${ms}) { clearInterval(i); rej(new Error('délai dépassé : ' + ${JSON.stringify(expr)})); } }, 50); })`);
  const href = () => page.run('document.querySelector(".fu-side a.btn.primary").getAttribute("href")');
  const click = (sel, text) => page.run(`[...document.querySelectorAll(${JSON.stringify(sel)})].find((l) => l.textContent.includes(${JSON.stringify(text)})).querySelector("input").click()`);
  const ready = 'document.querySelectorAll(".fu-tile").length >= 3 && document.querySelector(".fu-side a.btn.primary")';
  try {
    await wait(ready);
    assert.equal(await page.run('document.querySelector(".nav a.active").dataset.nav'), 'rapport');
    assert.equal(await page.run('document.querySelectorAll(".fu-tile").length'), 3, 'une tuile par site');
    assert.equal(await page.run('[...document.querySelectorAll(".fu-group-name")].map((e) => e.textContent).join("|")'), 'Client A|Sans groupe', 'les groupes puis les sites sans groupe');
    const q = new URLSearchParams((await href()).split('?')[1]);
    assert.deepEqual(q.get('ids').split(',').map(Number).sort(), [a.id, b.id, c.id], 'tous les sites cochés au départ');
    assert.equal(q.get('sections'), 'summary,todo,uptime,expiry');
    assert.match(q.get('tz'), /^-?\d+$/);

    // Groupe : case à état partiel quand un seul de ses sites est décoché, puis la case du groupe décoche tout le groupe.
    await click('.fu-tile', 'Bravo');
    assert.equal(await page.run('document.querySelector(".fu-group-head input").indeterminate'), true);
    assert.equal(await page.run('document.querySelector(".fu-group-head .muted").textContent'), '1/2');
    await click('.fu-group-head', 'Client A'); // état partiel → coche tout le groupe
    assert.equal(await page.run('document.querySelector(".fu-group-head input").checked'), true);
    await click('.fu-group-head', 'Client A'); // tout coché → décoche tout
    assert.equal(new URLSearchParams((await href()).split('?')[1]).get('ids'), String(c.id));
    await click('.fu-group-head', 'Client A');

    // Recherche : seuls les sites trouvés restent ; « Aucun » ne touche que les sites affichés.
    await page.run('(() => { const i = document.querySelector(".fu-bar input"); i.value = "charl"; i.dispatchEvent(new Event("input")); })()');
    assert.equal(await page.run('[...document.querySelectorAll(".fu-tile")].filter((t) => !t.hidden).length'), 1);
    assert.equal(await page.run('[...document.querySelectorAll(".fu-group")].filter((g) => !g.hidden).length'), 1, 'un groupe sans site trouvé disparaît');
    await page.run('[...document.querySelectorAll(".fu-bar .btn")].find((x) => x.textContent === "Aucun").click()');
    assert.deepEqual(new URLSearchParams((await href()).split('?')[1]).get('ids').split(',').map(Number).sort(), [a.id, b.id], 'Charlie décoché, les autres gardés');
    await page.run('(() => { const i = document.querySelector(".fu-bar input"); i.value = ""; i.dispatchEvent(new Event("input")); })()');

    // On décoche Bravo et la disponibilité.
    await click('.fu-tile', 'Bravo');
    await click('.fu-opt', 'Disponibilité');
    const q2 = new URLSearchParams((await href()).split('?')[1]);
    assert.equal(q2.get('ids'), String(a.id));
    assert.equal(q2.get('sections'), 'summary,todo,expiry');
    assert.match(await page.run('document.querySelector(".fu-total").textContent'), /1 site sélectionné · 3 sections/);

    // Rechargement : le choix est mémorisé.
    await page.navigate(`${base}/app/rapport`);
    await wait(ready);
    assert.equal(new URLSearchParams((await href()).split('?')[1]).get('ids'), String(a.id));

    // Plus aucun site : le bouton est inactif.
    await click('.fu-tile', 'Alpha');
    assert.equal(await href(), '#');
    assert.equal(await page.run('document.querySelector(".fu-side a.btn.primary").getAttribute("aria-disabled")'), 'true');
  } finally {
    await page.close();
    await app.stop();
    dbm.db.close();
  }
});
