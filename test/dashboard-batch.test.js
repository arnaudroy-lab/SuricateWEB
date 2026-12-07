import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Tableau de bord : les pannes sont lues en une requête pour tous les sites, sans changer les chiffres.
process.env.DATA_DIR = mkdtempSync(join(tmpdir(), 'suricate-batch-'));
const dbm = await import('../src/db.js');

const D = 86400e3;
const H = 3600e3;
const NOW = Date.parse('2026-11-02T10:00:00Z');

const site = async (name) => {
  const w = await dbm.createWatch({ name, url: `https://${name}.example/`, interval: 5, config: { checks: { dns: false, tls: false, rdap: false } } });
  await dbm.db.run('UPDATE watches SET created_at = ? WHERE id = ?', [NOW - 60 * D, w.id]);
  return await dbm.getWatch(w.id);
};
const a = await site('a');
const b = await site('b');
const c = await site('c');
// a : une panne terminée la veille, une en cours ; b : une panne ancienne (hors des 30 jours) ; c : aucune.
await dbm.closeOutage(await dbm.openOutage(a.id, NOW - 30 * H, 'x', 500), NOW - 29 * H);
await dbm.openOutage(a.id, NOW - 2 * H, 'y', 500);
await dbm.closeOutage(await dbm.openOutage(b.id, NOW - 50 * D, 'z', 500), NOW - 49 * D);

test('disponibilité : mêmes chiffres avec les pannes lues d’un coup et site par site', async () => {
  const all = await dbm.outagesSince(NOW - 30 * D);
  assert.deepEqual(Object.keys(all).sort(), [String(a.id)], 'seule a a une panne dans les 30 jours (b est plus ancien)');
  for (const w of [a, b, c]) {
    for (const days of [1, 7, 30]) {
      const seul = await dbm.uptimeBetween(w, NOW - days * D, NOW, NOW);
      const lot = await dbm.uptimeBetween(w, NOW - days * D, NOW, NOW, all[w.id] || []);
      assert.deepEqual(lot, seul, `site ${w.name}, ${days} j`);
    }
  }
  assert.ok((await dbm.uptimeBetween(a, NOW - D, NOW, NOW, all[a.id])).uptime < 100);
  assert.equal((await dbm.uptimeBetween(a, NOW - D, NOW, NOW, all[a.id])).outages, 1, '24 h : seule la panne en cours');
  assert.equal((await dbm.uptimeBetween(a, NOW - 7 * D, NOW, NOW, all[a.id])).outages, 2, '7 j : les deux');
  assert.equal((await dbm.uptimeBetween(c, NOW - D, NOW, NOW, [])).uptime, 100);
});

test('sparklines : un tableau par site, du plus ancien au plus récent, échec = null', async () => {
  const ins = (id, ts, ok, ms) => dbm.db.run('INSERT INTO checks(watch_id, ts, ok, code, ms, alerts) VALUES(?,?,?,?,?,0)', [id, ts, ok, ok ? 200 : 500, ms]);
  for (const [i, ok] of [1, 1, 0, 1].entries()) await ins(a.id, NOW - (4 - i) * 60e3, ok, 100 + i);
  for (let i = 0; i < 60; i++) await ins(b.id, NOW - (60 - i) * 60e3, 1, 200 + i); // plus que la limite : on garde les plus récents
  const s = await dbm.sparklines(40);
  assert.deepEqual(s[a.id], [100, 101, null, 103]);
  assert.equal(s[b.id].length, 40);
  assert.equal(s[b.id].at(-1), 259);
  assert.deepEqual(s[c.id], []);
});
