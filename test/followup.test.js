// Rapport de suivi : l'état du moment de plusieurs sites choisis, sections cochables, pour soi (pas pour le client).
import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../test-support/server.js';

const srv = await startServer();
test.after(() => srv.stop());

const site = async (name, extra = {}) => {
  const r = await srv.post('/api/watches', { url: `https://${name.toLowerCase()}.test/`, name, enabled: false, ...extra });
  assert.equal(r.status, 200, r.text);
  return r.json;
};
const a = await site('Alpha');
const b = await site('Bravo');
const c = await site('Charlie');

test('options : les quatre sections du cœur', async () => {
  const r = await srv.get('/api/followup/options');
  assert.deepEqual(r.json.sections.map((s) => s.id), ['summary', 'todo', 'uptime', 'expiry']);
});

test('rapport : les sites choisis seulement, imprimable, marqué interne', async () => {
  const r = await srv.get(`/api/followup?ids=${a.id},${c.id}&sections=summary,todo`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
  assert.match(r.text, /Rapport de suivi/);
  assert.match(r.text, /data-print/, 'bouton Imprimer / PDF');
  assert.match(r.text, /ne pas remettre au client/);
  assert.ok(r.text.includes('Alpha') && r.text.includes('Charlie'));
  assert.ok(!r.text.includes('Bravo'), 'Bravo n\'est pas dans la sélection');
});

test('rapport : seules les sections cochées apparaissent', async () => {
  const seul = (await srv.get(`/api/followup?ids=${a.id}&sections=expiry`)).text;
  assert.ok(seul.includes('Échéances') && !seul.includes('Disponibilité 30 j') && !seul.includes('Rien à traiter'));
  const tout = (await srv.get(`/api/followup?ids=${a.id}`)).text;
  assert.ok(tout.includes('Échéances') && tout.includes('Synthèse') && tout.includes('Sur 30 jours'), 'sans « sections » : toutes');
});

test('rapport : identifiants inconnus ignorés, sélection vide ou section inconnue refusées', async () => {
  assert.ok((await srv.get(`/api/followup?ids=${a.id},99999&sections=todo`)).text.includes('Alpha'), 'id inconnu : ignoré');
  assert.equal((await srv.get('/api/followup?ids=99999&sections=todo')).status, 400, 'aucun site valable');
  assert.equal((await srv.get(`/api/followup?ids=${a.id}&sections=nimporte`)).status, 400, 'aucune section connue');
  assert.equal((await srv.get(`/api/followup?ids=${a.id}&sections=`)).status, 400, 'sections vides');
  const sans = (await srv.get('/api/followup?sections=summary')).text;
  assert.ok(sans.includes('Alpha') && sans.includes('Bravo') && sans.includes('Charlie'), 'sans ids : tous les sites');
});

test('rapport : exige la connexion ; la langue demandée est respectée', async () => {
  const en = (await srv.get(`/api/followup?ids=${a.id}&lang=en`)).text;
  assert.match(en, /Follow-up report/);
  assert.match(en, /do not give to the client/);
  srv.logout();
  assert.equal((await srv.get('/api/followup?ids=1')).status, 401);
  assert.equal((await srv.get('/api/followup/options')).status, 401);
  assert.equal(await srv.login(), 200);
});
