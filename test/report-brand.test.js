import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Identité d'agence sur le rapport mensuel remis au client (crochet facultatif `reportBrand`).
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'suricate-brand-'));

const dbm = await import('../src/db.js');
const { monthRange, siteReport, renderReport, sanitizeBrand, renderStatusPage, statusData } = await import('../src/report.js');
const { setExtension } = await import('../src/extension.js');
const { createApp } = await import('../src/app.js');

const NOW = Date.parse('2026-11-02T10:00:00Z');
const w = await dbm.createWatch({ name: 'Cabinet', url: 'https://www.cabinet.example/', interval: 5, config: { checks: { dns: false, tls: false, rdap: false } } });
const watch = await dbm.getWatch(w.id);
const range = monthRange('2026-10', 0, NOW);
const sites = [await siteReport(watch, range, NOW)];
const args = { title: 'Cabinet', sites, range, nav: { base: '/r' }, generatedAt: NOW };
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const BRAND = { name: 'Agence <Lumière>', logo: PNG, color: '#aa3300', footer: 'Contact : 01 02 03', hideApp: false };

test('sans identité, le rapport est identique (absente, null, invalide)', () => {
  const base = renderReport(args);
  assert.equal(renderReport({ ...args, brand: null }), base);
  assert.equal(renderReport({ ...args, brand: undefined }), base);
  assert.equal(renderReport({ ...args, brand: { color: '#aa3300' } }), base, 'ni nom ni logo valides : ignorée');
  assert.match(base, /\/icon-192\.png/);
});

test('l\'en-tête montre le nom et le logo de l\'agence, échappés', () => {
  const html = renderReport({ ...args, brand: BRAND });
  assert.match(html, /<img src="data:image\/png;base64,iVBORw0KGgo=" alt=""/);
  assert.match(html, /Agence &lt;Lumière&gt;/);
  assert.ok(!/Agence <Lumière>/.test(html));
  assert.ok(!html.includes('/icon-192.png'));
  assert.ok(!/<header class="rp-top">[\s\S]*?<\/header>/.exec(html)[0].includes('SuricateWeb'), 'pas de SuricateWeb dans l\'en-tête');
});

test('la couleur redéfinit --accent ; une couleur invalide n\'ajoute rien', () => {
  assert.match(renderReport({ ...args, brand: BRAND }), /--accent:#aa3300/);
  for (const color of ['red', '#fff', 'url(x)', '#12345g']) assert.ok(!renderReport({ ...args, brand: { ...BRAND, color } }).includes('--accent:'), color);
});

test('pied de page : nom de l\'agence, texte libre ; SuricateWeb sauf hideApp', () => {
  const foot = (b) => /<footer class="rp-foot">([\s\S]*?)<\/footer>/.exec(renderReport({ ...args, brand: b }))[1];
  assert.match(foot(BRAND), /Rapport généré par Agence &lt;Lumière&gt;/);
  assert.match(foot(BRAND), /Contact : 01 02 03/);
  assert.match(foot(BRAND), /SuricateWeb/);
  assert.ok(!foot({ ...BRAND, hideApp: true }).includes('SuricateWeb'));
});

test('tout est échappé et un logo qui n\'est pas une image acceptée est ignoré', () => {
  const html = renderReport({ ...args, brand: { ...BRAND, name: '<script>x</script>', footer: '"><img onerror=1>' } });
  assert.ok(!html.includes('<script>x') && !html.includes('"><img onerror'));
  for (const logo of ['data:image/svg+xml;base64,PHN2Zz4=', 'https://x.test/a.png', 'data:image/png;base64,"onerror=1']) {
    const h = renderReport({ ...args, brand: { ...BRAND, logo } });
    assert.ok(!/<img src="(data:image\/svg|https)/.test(h) && !h.includes('onerror=1'), logo + ' : ignoré');
    assert.ok(!h.includes('/icon-192.png'), 'le nom de l\'agence reste, sans logo SuricateWeb');
  }
  assert.equal(sanitizeBrand('x'), null);
  assert.equal(sanitizeBrand({ name: 'A'.repeat(200) }).name.length, 80);
});

test('la page de statut ne change pas avec le crochet installé', async () => {
  const data = await statusData(watch, 0, NOW);
  setExtension(null);
  const before = renderStatusPage({ title: 'x', host: 'h', data, now: NOW });
  setExtension({ reportBrand: () => BRAND });
  const after = renderStatusPage({ title: 'x', host: 'h', data, now: NOW });
  setExtension(null);
  assert.equal(after, before);
});

const auth = {
  authenticate: () => ({ user: { id: 1, name: 'alice' }, account: { id: 1 } }),
  register: ({ route }) => route('GET', '/api/auth', () => ({ required: true, authenticated: true, user: { name: 'alice' } }), { public: true }),
};

test('les routes du rapport appellent le crochet avec ctx ; un crochet défaillant ne casse rien', async () => {
  const group = await dbm.createGroup?.({ name: 'Client A' });
  let seen = null;
  const extension = { name: 'marque', reportBrand: (ctx) => { seen = ctx; return BRAND; } };
  setExtension(extension);
  const app = createApp({ auth, extension });
  const base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1')}`;
  try {
    const get = async (path) => { const r = await fetch(base + path); return { status: r.status, text: await r.text() }; };
    let r = await get(`/api/watches/${w.id}/report?month=2026-10`);
    assert.equal(r.status, 200);
    assert.match(r.text, /Agence &lt;Lumière&gt;/);
    assert.ok(seen && seen.account?.id === 1, 'le crochet reçoit ctx (compte)');
    if (group) {
      await dbm.db.run('UPDATE watches SET group_id = ? WHERE id = ?', [group.id, w.id]);
      r = await get(`/api/groups/${group.id}/report?month=2026-10`);
      assert.match(r.text, /Agence &lt;Lumière&gt;/, 'rapport de groupe');
    }
    for (const bad of [() => { throw new Error('boum'); }, () => 'n\'importe quoi', () => Promise.reject(new Error('async'))]) {
      extension.reportBrand = bad;
      r = await get(`/api/watches/${w.id}/report?month=2026-10`);
      assert.equal(r.status, 200);
      assert.match(r.text, /icon-192\.png/, 'sans identité');
    }
  } finally { await app.stop(); setExtension(null); }
});
