// Rapport de suivi, dans le même processus : état d'un site (incidents) et sections ajoutées par une extension.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'suricate-followup-'));
process.env.CHROME_PATH = '/nonexistent/chrome';
process.env.SURICATE_CAPTURES = '0';

const dbm = await import('../src/db.js');
const { createApp } = await import('../src/app.js');
const { setExtension } = await import('../src/extension.js');

const auth = {
  authenticate: () => ({ user: { id: 1, name: 'alice' }, account: { id: 1 } }),
  register: ({ route }) => route('GET', '/api/auth', () => ({ required: true, authenticated: true, user: { name: 'alice' } }), { public: true }),
};
const extension = {
  name: 'exemple',
  followupSections: () => [{ id: 'exemple', label: 'Mon extension' }, { id: 'todo', label: 'Usurpation' }, { id: 'Mauvais Id', label: 'x' }],
  followupCard: (id, w) => (id === 'exemple' ? `<h3>Carte de ${w.name}</h3>` : ''),
};
setExtension(extension);
const app = createApp({ auth, extension });
const base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1')}`;
test.after(async () => { await app.stop(); setExtension(null); dbm.db.close(); });
const get = async (path) => { const r = await fetch(base + path); return { status: r.status, text: await r.text() }; };

const mk = (name) => dbm.createWatch({ name, url: `https://${name.toLowerCase()}.test/`, interval: 5, enabled: false, config: { checks: { dns: false, tls: false, rdap: false } } });
const w = await mk('Bravo');

test('un incident ouvert est listé ; acquitté, il ne l\'est plus', async () => {
  const state = { incidents: { down: { severity: 'critical', title: 'Le site ne répond plus' }, rdap_expiring: { severity: 'warning', title: 'Domaine bientôt expiré' } } };
  await dbm.db.run('UPDATE watches SET state = ? WHERE id = ?', [JSON.stringify(state), w.id]);
  const r = (await get(`/api/followup?ids=${w.id}&sections=todo`)).text;
  assert.ok(r.includes('Le site ne répond plus') && r.includes('Domaine bientôt expiré'));
  assert.ok(r.indexOf('Le site ne répond plus') < r.indexOf('Domaine bientôt'), 'le plus grave d\'abord');
  assert.ok(!r.includes('Rien à traiter'));
  await dbm.db.run('UPDATE watches SET state = ? WHERE id = ?', [JSON.stringify({ ...state, domainAck: { rdap_expiring: { severity: 'warning', expires: null } } }), w.id]);
  const acked = (await get(`/api/followup?ids=${w.id}&sections=todo`)).text;
  assert.ok(acked.includes('Le site ne répond plus') && !acked.includes('Domaine bientôt'), 'acquitté : plus à faire');
});

test('sections de l\'extension : proposées, rendues pour chaque site ; identifiants invalides ou déjà pris ignorés', async () => {
  const opts = JSON.parse((await get('/api/followup/options')).text).sections.map((s) => s.id);
  assert.deepEqual(opts, ['summary', 'todo', 'uptime', 'expiry', 'exemple']);
  assert.ok((await get(`/api/followup?ids=${w.id}&sections=exemple`)).text.includes('Carte de Bravo'));
  assert.ok(!(await get(`/api/followup?ids=${w.id}&sections=todo`)).text.includes('Carte de'), 'section non cochée : absente');
});

test('un échec de l\'extension ne casse pas le rapport', async () => {
  setExtension({ ...extension, followupCard: () => { throw new Error('boum'); } });
  try { assert.equal((await get(`/api/followup?ids=${w.id}&sections=exemple`)).status, 200); } finally { setExtension(extension); }
});
