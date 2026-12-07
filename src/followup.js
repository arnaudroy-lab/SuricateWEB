// Rapport de suivi : l'état du moment de plusieurs sites choisis, pour VOUS (ce qu'il reste à faire chez chaque client), pas pour le client.
// À côté du rapport mensuel (src/report.js, remis au client, centré sur la période écoulée) : ici, pas de période, seulement « où en est-on ? ».
//
// Les sections sont cochables. Le cœur en fournit quatre ; l'extension peut en ajouter (crochets followupSections / followupCard, voir extension.js).
import { hook } from './extension.js';
import { esc, SEV } from './util.js';
import { tr, plural } from './i18n.js';
import { fmtDate, fmtDateTime, fmtPct, upCls, brand, page } from './report.js';

const DAY_MS = 86400e3;

/** Un module d'extension en défaut ne doit pas empêcher d'obtenir le rapport : sa section manque, le reste s'affiche. */
const safe = (fn, fallback) => { try { return fn() ?? fallback; } catch (e) { console.error(`Rapport de suivi : extension en défaut (${e.message})`); return fallback; } };

/** Sections du cœur, puis celles de l'extension : [{ id, label }]. Les libellés suivent la langue du contexte. */
export function followupSections() {
  const core = [
    { id: 'summary', label: tr('Synthèse (tableau de tous les sites)') },
    { id: 'todo', label: tr('À faire : incidents ouverts et alertes non lues') },
    { id: 'uptime', label: tr('Disponibilité sur 24 h et 30 jours') },
    { id: 'expiry', label: tr('Échéances : certificat TLS et nom de domaine') },
  ];
  const ext = safe(() => hook('followupSections', []), [])
    .filter((s) => /^[a-z][a-z0-9-]{1,30}$/.test(s?.id) && typeof s.label === 'string' && !core.some((c) => c.id === s.id));
  return [...core, ...ext];
}

const STATUS = {
  ok: ['ok', () => tr('Tout va bien')], warning: ['warn', () => tr('À surveiller')], critical: ['crit', () => tr('Critique')],
  down: ['crit', () => tr('Hors ligne')], paused: ['mute', () => tr('En pause')], pending: ['mute', () => tr('Pas encore contrôlé')],
};
const statusPill = (st) => { const [cls, label] = STATUS[st] || STATUS.pending; return `<span class="pill ${cls}">${esc(label())}</span>`; };

/** Incidents encore ouverts (non acquittés), les plus graves d'abord. */
const openIncidents = (s) => s.incidents.filter((i) => !i.acked).sort((a, b) => (SEV[b.severity] || 0) - (SEV[a.severity] || 0));
const unreadTotal = (s) => (s.unread?.critical || 0) + (s.unread?.warning || 0) + (s.unread?.info || 0);
const sevPill = (sev) => `<span class="pill ${sev === 'critical' ? 'crit' : sev === 'warning' ? 'warn' : 'mute'}">${esc(sev === 'critical' ? tr('critique') : sev === 'warning' ? tr('attention') : tr('info'))}</span>`;

/** Nombre de jours avant une échéance, avec la couleur qui va avec (moins de 7 jours : critique ; moins de 30 : à prévoir). */
function expiryLine(label, t, now, tz) {
  if (!t) return null;
  const days = Math.floor((t - now) / DAY_MS);
  const cls = days < 0 || days < 7 ? 'crit' : days < 30 ? 'warn' : 'ok';
  const when = days < 0 ? tr('expiré depuis {n}', { n: plural(-days, tr('jour'), tr('jours')) }) : tr('dans {n}', { n: plural(days, tr('jour'), tr('jours')) });
  return `<li><span class="k">${esc(label)}</span><span class="pill ${cls}">${esc(when)}</span> <span class="muted rp-small">${esc(fmtDate(t, tz))}</span></li>`;
}

function todoBlock(s) {
  const open = openIncidents(s);
  const unread = unreadTotal(s);
  if (!open.length && !unread) return `<h3>${tr('À faire')}</h3><p><span class="pill ok">${tr('Rien à traiter')}</span></p>`;
  return `<h3>${tr('À faire')}</h3>${open.length ? `<ul class="rp-list">${open.map((i) => `<li>${sevPill(i.severity)} ${esc(i.title)}</li>`).join('')}</ul>` : ''}`
    + (unread ? `<p class="muted rp-small">${tr('{n} non lue(s) dans l\'application.', { n: plural(unread, tr('alerte'), tr('alertes')) })}</p>` : '');
}

function uptimeBlock(s) {
  if (s.mode === 'domain') return `<h3>${tr('Disponibilité')}</h3><p class="muted">${tr('Surveillance du nom de domaine seul : pas de mesure de disponibilité du site.')}</p>`;
  return `<h3>${tr('Disponibilité')}</h3><div class="rp-stats" style="grid-template-columns:repeat(2,minmax(0,1fr))">`
    + `<div class="rp-stat"><b class="${upCls(s.uptime)}">${fmtPct(s.uptime)}</b><span>${tr('Sur 24 h')}</span></div>`
    + `<div class="rp-stat"><b class="${upCls(s.uptime30)}">${fmtPct(s.uptime30)}</b><span>${tr('Sur 30 jours')}</span></div></div>`;
}

function expiryBlock(s, now, tz) {
  const lines = [expiryLine(tr('Certificat TLS'), s.tlsExpires, now, tz), expiryLine(tr('Nom de domaine'), s.domainExpires, now, tz)].filter(Boolean);
  return `<h3>${tr('Échéances')}</h3>${lines.length ? `<ul class="rp-checks">${lines.join('')}</ul>` : `<p class="rp-empty">${tr('Aucune échéance connue pour ce site.')}</p>`}`;
}

/**
 * Le rapport de suivi.
 * `sites` : résumés de site (ceux de GET /api/watches : état, incidents, non lus, disponibilité, échéances) ; `watches` : les sites eux-mêmes, même ordre
 * (l'extension y lit son relevé). `wanted` : ids de sections choisies.
 */
export function renderFollowup({ sites, watches, wanted, tz = 0, now = Date.now(), appName = 'SuricateWeb' }) {
  const has = (id) => wanted.includes(id);
  const extSections = followupSections().filter((s) => wanted.includes(s.id) && !['summary', 'todo', 'uptime', 'expiry'].includes(s.id));
  const head = `<header class="rp-top">${brand()}<div class="rp-nav noprint"><button class="btn" type="button" data-back>${tr('← Retour')}</button><button class="btn primary" type="button" data-print>${tr('Imprimer / PDF')}</button></div></header>
<div class="rp-head"><h1>${tr('Rapport de suivi')}</h1><p>${esc(tr('État au {when} · {n}', { when: fmtDateTime(now, tz), n: plural(sites.length, tr('site'), tr('sites')) }))}</p></div>`;

  const todoCount = sites.reduce((t, s) => t + openIncidents(s).length, 0);
  const summary = has('summary') ? `<div class="card rp-card"><h2>${tr('Synthèse')}</h2><table class="rp-table"><thead><tr><th>${tr('Site')}</th><th>${tr('État')}</th><th class="r">${tr('À faire')}</th><th class="r">${tr('Disponibilité 30 j')}</th></tr></thead><tbody>${sites.map((s) => {
    const n = openIncidents(s).length;
    return `<tr><td><b>${esc(s.name)}</b>${hostOf(s.url) === s.name ? '' : `<br><span class="muted rp-small">${esc(hostOf(s.url))}</span>`}</td><td>${statusPill(s.status)}</td><td class="r">${n ? `<span class="pill ${n ? 'warn' : 'ok'}">${n}</span>` : '<span class="pill ok">0</span>'}</td><td class="r">${s.mode === 'domain' ? '—' : esc(fmtPct(s.uptime30))}</td></tr>`;
  }).join('')}</tbody></table><p class="muted rp-small">${tr('{n} à traiter au total.', { n: plural(todoCount, tr('point'), tr('points')) })}</p></div>` : '';

  const body = sites.map((s, i) => {
    const w = watches[i];
    const parts = [];
    if (has('todo')) parts.push(todoBlock(s));
    if (has('uptime')) parts.push(uptimeBlock(s));
    if (has('expiry')) parts.push(expiryBlock(s, now, tz));
    for (const sec of extSections) {
      const html = safe(() => hook('followupCard', '', sec.id, w, now, tz), '');
      if (typeof html === 'string' && html) parts.push(html);
    }
    if (!parts.length) return '';
    return `<section class="rp-site ${i ? 'rp-sep' : ''}"><div class="card rp-card"><h2>${esc(s.name)}${hostOf(s.url) === s.name ? '' : ` <span class="muted rp-small">· ${esc(hostOf(s.url))}</span>`} ${statusPill(s.status)}</h2>${parts.join('')}</div></section>`;
  }).join('\n');
  const foot = `<footer class="rp-foot">${esc(tr('Rapport de suivi généré par {app} le {when}. Document interne : ne pas remettre au client.', { app: appName, when: fmtDateTime(now, tz) }))}</footer>`;
  return page({ title: tr('Rapport de suivi'), body: head + summary + body + foot, head: '<script src="/report.js" defer></script>' });
}

const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
