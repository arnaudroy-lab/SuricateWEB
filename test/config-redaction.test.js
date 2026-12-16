// Jetons dans la configuration d'un site : la fiche (GET /api/watches/:id) est lisible par tout compte qui a « site:read »,
// y compris un invité en lecture seule. Elle ne doit donc révéler aucun secret à qui ne peut pas modifier le site :
// ni l'adresse secrète de la page d'état, ni ce que l'extension déclare secret (crochet redactConfig, ex. le jeton de lecture du plugin CMS).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'suricate-redact-'));
process.env.CHROME_PATH = '/nonexistent/chrome';
process.env.SURICATE_CAPTURES = '0';

const dbm = await import('../src/db.js');
const { createApp } = await import('../src/app.js');
const { setExtension } = await import('../src/extension.js');

const A = 21;
const STATUS_TOKEN = 'etat-secret-0123456789abcdef';
const CMS_TOKEN = 'jeton-de-lecture-0123456789abcdef';
const noNet = { checks: { dns: false, tls: false, rdap: false }, screenshot: { enabled: false } };
const w = await dbm.createWatch({
  name: 'Boutique', url: 'https://exemple.invalid/', interval: 60, enabled: false, accountId: A,
  config: { ...noNet, statusPage: { enabled: true, token: STATUS_TOKEN, title: 'Etat' }, cms: { type: 'wordpress', token: CMS_TOKEN, mode: 'plugin' } },
});

const USERS = { owner: { user: { id: 1, name: 'owner' }, account: { id: A } }, guest: { user: { id: 2, name: 'guest' }, account: { id: A } } };
const READ_ONLY = new Set(['site:read', 'group:read', 'alert:read']);
const authorize = (ctx, action) => (ctx.user.name === 'owner' ? true : READ_ONLY.has(action));
// Une extension qui déclare « token » secret dans config.cms.
const SECRET_URL = 'https://exemple.invalid/widget/secret.json';
const extension = { detailFields: (_w, { mayEdit } = {}) => (mayEdit ? { secretUrl: SECRET_URL } : {}), redactConfig: (cms) => { const { token, ...rest } = cms || {}; return rest; } };
const auth = { authenticate: (req) => USERS[req.headers['x-user']] ?? null, register: ({ route }) => route('GET', '/api/auth', () => ({}), { public: true }) };
const app = createApp({ auth, authorize, extension });
const base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1')}`;
test.after(async () => { await app.stop(); setExtension(null); dbm.db.close(); });

const get = async (as, path) => {
  const r = await fetch(base + path, { headers: { 'x-user': as } });
  const text = await r.text();
  return { status: r.status, text, json: JSON.parse(text) };
};

test('le propriétaire (site:update) voit la configuration complète, jetons compris', async () => {
  const r = await get('owner', `/api/watches/${w.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.json.config.statusPage.token, STATUS_TOKEN);
  assert.equal(r.json.config.cms.token, CMS_TOKEN);
  assert.equal(r.json.secretUrl, SECRET_URL, 'le crochet detailFields sait que le lecteur peut modifier');
});

test('un invité en lecture seule ne reçoit aucun jeton : ni page d\'état, ni crochet redactConfig (recherche dans tout le JSON)', async () => {
  const r = await get('guest', `/api/watches/${w.id}`);
  assert.equal(r.status, 200);
  assert.ok(!r.text.includes(STATUS_TOKEN), 'jeton de la page d\'état');
  assert.ok(!r.text.includes(CMS_TOKEN), 'jeton de l\'extension');
  assert.ok(!r.text.includes(SECRET_URL), 'champ détaillé réservé à qui peut modifier (detailFields, mayEdit faux)');
  assert.equal(r.json.config.statusPage.enabled, true, 'le reste de la configuration reste lisible');
  assert.equal(r.json.config.cms.type, 'wordpress');
});

test('la liste des sites ne contient pas non plus ces jetons, pour l\'invité', async () => {
  const r = await get('guest', '/api/watches');
  assert.ok(!r.text.includes(STATUS_TOKEN) && !r.text.includes(CMS_TOKEN));
});

test('sans le crochet redactConfig, la configuration de l\'extension n\'est pas transmise à un invité (par prudence)', async () => {
  const bare = createApp({ auth, authorize });
  const b = `http://127.0.0.1:${await bare.listen(0, '127.0.0.1')}`;
  setExtension(null);
  const r = await fetch(`${b}/api/watches/${w.id}`, { headers: { 'x-user': 'guest' } });
  const text = await r.text();
  await bare.stop();
  assert.ok(!text.includes(CMS_TOKEN) && !text.includes(STATUS_TOKEN));
});
