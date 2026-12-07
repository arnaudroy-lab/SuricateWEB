import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../test-support/server.js';
import { openPage, findChrome } from '../test-support/browser.js';

// Bouton « Menu » de la barre du bas (téléphone) : il donne accès à ce que la barre ne montre pas (forfait, liens de compte, Telegram, thème, déconnexion…).
const srv = await startServer({ env: { SURICATE_DEMO: '1' } });
test.after(() => srv.stop());
const skip = !findChrome() && 'Chrome/Chromium introuvable';

async function appPage(width, mobile) {
  const page = await openPage(`${srv.base}/`);
  await page.run(`fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'boss', password: 'motdepasse-test-1' }) }).then((r) => r.status)`);
  await page.viewport(width, 800, { dpr: 2, mobile });
  await page.navigate(`${srv.base}/app`);
  const wait = (expr, ms = 8000) => page.run(`new Promise((res, rej) => { const t0 = Date.now(); const i = setInterval(() => { let ok = false; try { ok = !!(${expr}); } catch {} if (ok) { clearInterval(i); res(true); } else if (Date.now() - t0 > ${ms}) { clearInterval(i); rej(new Error('délai : ' + ${JSON.stringify(expr)})); } }, 80); })`);
  await wait('document.querySelector(".sidebar")');
  const shown = () => page.run(`getComputedStyle(document.querySelector('.more-panel')).display !== 'none'`);
  return { page, wait, shown };
}

test('téléphone : le menu s\'ouvre au-dessus de la barre, se referme (bouton, Échap, clic à côté, changement de page) et contient le forfait quand il existe', { skip, timeout: 90000 }, async () => {
  const { page, wait, shown } = await appPage(375, true);
  try {
    assert.equal(await shown(), false, 'fermé au chargement');
    assert.equal(await page.run(`document.querySelector('.nav-more').getAttribute('aria-expanded')`), 'false');
    assert.deepEqual(await page.run(`[...document.querySelectorAll('.nav > *')].map((e) => e.querySelector('span').textContent.trim())`), ['Sites', 'Alertes', 'Rapport', 'Réglages', 'Menu']);

    // Le bloc forfait (version hébergée) est dans le panneau : invisible barre fermée, visible menu ouvert. On le simule comme le fait paintPlanBox.
    await page.run(`(() => { const b = document.querySelector('#plan-box'); b.hidden = false; const a = document.createElement('a'); a.href = '/api/account/pages/forfaits'; a.textContent = 'Mon forfait'; b.append(a); })()`);
    assert.equal(await page.run(`document.querySelector('#plan-box a').getBoundingClientRect().width`), 0, 'barre fermée : le forfait n\'est pas affiché');
    assert.equal(await page.run(`!!document.querySelector('.more-panel #plan-box')`), true, 'le bloc forfait est dans le panneau');

    await page.run(`document.querySelector('.nav-more').click()`);
    assert.equal(await shown(), true);
    assert.equal(await page.run(`document.querySelector('.nav-more').getAttribute('aria-expanded')`), 'true');
    assert.ok(await page.run(`document.querySelector('#plan-box a').getBoundingClientRect().width > 100`), 'menu ouvert : le lien « Mon forfait » est affiché');
    assert.ok(await page.run(`document.querySelector('#plan-box a').getBoundingClientRect().height >= 40`), 'cible tactile d\'au moins 40 px');

    // Échap referme et rend le focus au bouton.
    await page.run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
    assert.equal(await shown(), false);
    assert.equal(await page.run(`document.activeElement.className`), 'nav-more');

    // Clic à côté : referme.
    await page.run(`document.querySelector('.nav-more').click()`);
    assert.equal(await shown(), true);
    await page.run(`document.querySelector('#view').click()`);
    assert.equal(await shown(), false, 'un clic dans la page referme le menu');

    // Changement de page : referme (la barre du bas reste cliquable pendant que le menu est ouvert).
    await page.run(`document.querySelector('.nav-more').click()`);
    await page.run(`document.querySelector('.nav a[href="/app/alertes"]').click()`);
    await wait(`location.pathname === '/app/alertes'`);
    assert.equal(await shown(), false, 'naviguer referme le menu');
    assert.equal(await page.run(`document.querySelector('.nav-more').getAttribute('aria-expanded')`), 'false');
  } finally { page.close(); }
});

test('bureau : pas de bouton Menu, le panneau n\'a pas de boîte et l\'ordre de la barre latérale est inchangé (Telegram, langue, icônes)', { skip, timeout: 60000 }, async () => {
  const { page } = await appPage(1280, false);
  try {
    assert.equal(await page.run(`getComputedStyle(document.querySelector('.nav-more')).display`), 'none');
    assert.equal(await page.run(`getComputedStyle(document.querySelector('.more-panel')).display`), 'contents');
    const tops = await page.run(`(() => { const t = (s) => Math.round(document.querySelector(s).getBoundingClientRect().top); return { tg: t('.tg-state'), lang: t('.side-foot .lang-select'), actions: t('.side-actions') }; })()`);
    assert.ok(tops.tg < tops.lang && tops.lang < tops.actions, `ordre Telegram < langue < icônes : ${JSON.stringify(tops)}`);
    // Ouvrir le panneau par erreur n'a aucun effet au bureau (la classe est sans règle).
    await page.run(`document.querySelector('.sidebar').classList.add('more-open')`);
    assert.equal(await page.run(`getComputedStyle(document.querySelector('.more-panel')).display`), 'contents');
  } finally { page.close(); }
});
