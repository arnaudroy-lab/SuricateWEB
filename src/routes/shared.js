// Fonctions communes aux modules de routes : validation d'un site, résumé pour le tableau de bord, réglages publics.
// Elles reçoivent `ctx` (utilisateur, application) quand elles en ont besoin : rien n'est lu dans l'environnement ici.
import { HttpError } from '../http.js';
import { getExtensions } from '../extensions.js';
import { randomBytes } from 'node:crypto';
import { settingsFor, statusTokenInUse, getWatch, updateWatch, normalizeConfig, defaultConfig, DEFAULT_KEYWORDS, uptimeBetween, DAY_MS } from '../db.js';
import { isRunning } from '../scheduler.js';
import { resolvePage } from '../pages.js';
import { engine, browserLabel } from '../screenshot.js';
import { parseHtml, selectAll } from '../html.js';
import { clamp, SEV } from '../util.js';
import { retranslate } from '../i18n.js';
import { getExtension, hook } from '../extension.js';
import { maskWebhook } from '../slack.js';
import { REGEX_MAX_COUNT, REGEX_MAX_LENGTH } from '../safe-regex.js';

export function normalizeUrl(input) {
  let u = String(input || '').trim();
  if (!u) throw new HttpError(400, "L'adresse du site est obligatoire");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = 'https://' + u;
  let url;
  try {
    url = new URL(u);
  } catch {
    throw new HttpError(400, 'Adresse invalide');
  }
  if (!/^https?:$/.test(url.protocol)) throw new HttpError(400, 'Seules les adresses http:// et https:// sont acceptées');
  return url.href;
}

/** Garde réseau : une adresse interdite (réseau privé, port non autorisé…) est refusée dès la saisie, avec la raison. */
export function assertUrlAllowed(url) {
  try {
    getExtensions().netGuard.checkUrl(url);
  } catch (e) {
    throw new HttpError(400, e.message);
  }
}

export function validateConfig(cfg, siteUrl) {
  for (const p of cfg.pages) {
    if (!resolvePage(siteUrl, p)) throw new HttpError(400, `Page invalide ou extérieure au site : ${p.url}`);
  }
  if (cfg.ignoreRegex.length > REGEX_MAX_COUNT) throw new HttpError(400, `Trop d'expressions régulières (${REGEX_MAX_COUNT} au plus)`);
  for (const r of cfg.ignoreRegex) {
    if (r.length > REGEX_MAX_LENGTH) throw new HttpError(400, `Expression régulière trop longue (${REGEX_MAX_LENGTH} caractères au plus) : ${r.slice(0, 40)}…`);
    try {
      new RegExp(r, 'i');
    } catch {
      throw new HttpError(400, `Expression régulière invalide : ${r}`);
    }
  }
}

export const SELECTOR_CHECK = async (cfg) => {
  const dummy = parseHtml('<div></div>');
  for (const s of [cfg.selector, cfg.excludeSelector].filter(Boolean)) {
    try {
      selectAll(dummy, s);
    } catch (e) {
      throw new HttpError(400, e.message);
    }
  }
};

export const RESET_KEYS = ['selector', 'excludeSelector', 'ignoreRegex', 'images'];

/** Même échéance, à deux jours près : un renouvellement (souvent +1 an) ne correspond pas. */

export const sameExpiry = (a, b) => (a == null || b == null ? a == null && b == null : Math.abs(a - b) < 2 * 864e5);

/**
 * Le rappel « le domaine expire bientôt » quitte l'accueil une fois acquitté,
 * tant que l'échéance est la même et qu'elle n'est pas devenue plus grave (30 j → moins de 7).
 * La date reste dans le détail du site.
 */

export function domainExpiryAcked(w, ctx) {
  const cur = w.state.incidents?.rdap_expiring;
  if (!cur) return false;
  const rank = SEV[cur.severity] || 0;
  const expires = w.state.rdap?.expires ?? null;
  const stored = w.state.domainAck?.rdap_expiring;
  if (stored && rank <= (SEV[stored.severity] || 0) && sameExpiry(stored.expires ?? null, expires)) return true;
  const seen = ctx.domainExpiry?.get(w.id);
  return !!(seen && !seen.unread && rank <= seen.max);
}

/** Incidents de l’extension (voir src/extension.js) : acquittables, leurs données et alertes restent. */

export const isExtensionIncident = (key) => !!getExtension()?.ownsIncident?.(key); // incidents de l'extension : acquittables (voir src/extension.js)

/** Acquitté tant que l'incident n'est ni plus grave ni plus gros (plus de fichiers ou de comptes) qu'au moment du clic. */

export function extensionIncidentAcked(w, key, i) {
  const stored = w.state.incidentAck?.[key];
  return !!stored && (SEV[i.severity] || 0) <= (SEV[stored.severity] || 0) && (i.count ?? 0) <= (stored.count ?? 0);
}

/**
 * Mémorise l'acquittement sur le site : il survit aux contrôles suivants, même sans alerte non lue.
 * `id` doit déjà avoir été contrôlé (site obtenu par ctx.data, ou alerte marquée lue par ctx.data.markAlertsRead) : cette fonction
 * ne vérifie pas le compte. Elle sert aussi au lecteur des boutons Telegram, qui n'a pas de compte (installation à compte unique).
 */
export async function rememberDomainAck(id) {
  const w = await getWatch(id);
  if (!w) return;
  const state = { ...w.state };
  const inc = state.incidents?.rdap_expiring;
  if (inc) state.domainAck = { ...(state.domainAck || {}), rdap_expiring: { severity: inc.severity, expires: state.rdap?.expires ?? null } };
  const cms = Object.entries(state.incidents || {}).filter(([k]) => isExtensionIncident(k));
  if (cms.length) state.incidentAck = { ...(state.incidentAck || {}), ...Object.fromEntries(cms.map(([k, i]) => [k, { severity: i.severity, count: i.count ?? 0 }])) };
  if (inc || cms.length) await updateWatch(id, { state });
}

/**
 * Mesure des étapes d'une requête, renvoyée dans l'en-tête standard `Server-Timing` (visible dans l'onglet Réseau des outils du navigateur :
 * Chrome › requête › Timing). Que des durées, rien de sensible. Sert à voir sur quelle étape un appel passe son temps sur une vraie base.
 */
export function stepTimer(ctx) {
  const steps = [];
  const t0 = performance.now();
  const fn = async (name, work) => {
    const a = performance.now();
    try { return await work; } finally { steps.push([name, performance.now() - a]); }
  };
  fn.add = (name, ms) => steps.push([name, ms]);
  fn.done = () => {
    steps.push(['total', performance.now() - t0]);
    ctx.headers['server-timing'] = steps.map(([n, ms]) => `${n};dur=${ms.toFixed(1)}`).join(', ');
  };
  return fn;
}

export async function summarize(w, ctx) {
  const quietDomain = domainExpiryAcked(w, ctx);
  const incidents = Object.entries(w.state.incidents || {}).map(([key, i]) => ({ key, ...i, title: retranslate(i.title), detail: retranslate(i.detail), ...((key === 'rdap_expiring' && quietDomain) || (isExtensionIncident(key) && extensionIncidentAcked(w, key, i)) ? { acked: true } : {}) }));
  const open = incidents.filter((i) => !i.acked);
  const unread = ctx.unread[w.id] || { critical: 0, warning: 0, info: 0 };
  let status = 'ok';
  if (!w.enabled) status = 'paused';
  else if (!w.lastCheck) status = 'pending';
  else if (open.some((i) => i.severity === 'critical') || unread.critical) status = 'critical';
  else if (open.some((i) => i.severity === 'warning') || unread.warning) status = 'warning';
  if (status === 'critical' && w.state.incidents?.down) status = 'down';
  const stats = ctx.stats[w.id] || {};
  const now = Date.now();
  const domainOnly = w.config.mode === 'domain';
  return {
    id: w.id, name: w.name, url: w.url, interval: w.interval, enabled: w.enabled, tags: w.tags, mode: w.config.mode,
    shot: ctx.shots?.[w.id] || null, shotError: w.shotError || null, groupId: w.groupId, position: w.position,
    status, running: isRunning(w.id),
    lastCheck: w.lastCheck, nextRun: w.enabled ? w.nextRun : null, lastCode: w.lastCode, lastMs: w.lastMs, lastError: w.lastError,
    title: w.state.title || '', finalUrl: w.state.finalUrl || '',
    incidents,
    unread, avgMs: stats.avgMs ?? null, spark: stats.spark || [],
    // Pannes lues d'un coup pour tout le tableau de bord (ctx.outages) : sinon deux requêtes par site, qui s'ajoutent sur une base distante.
    uptime: domainOnly ? null : (await uptimeBetween(w, now - DAY_MS, now, now, ctx.outages ? ctx.outages[w.id] || [] : null)).uptime,
    uptime30: domainOnly ? null : (await uptimeBetween(w, now - 30 * DAY_MS, now, now, ctx.outages ? ctx.outages[w.id] || [] : null)).uptime,
    tlsExpires: w.state.tls?.expires || null, domainExpires: w.state.rdap?.expires || null,
    maintenanceUntil: ctx.maint?.get(w.id)?.end ?? null,
    // Champs de l'extension (voir src/extension.js).
    ...(ctx.hookMs ? ((t0) => { const f = hook('listFields', {}, w); ctx.hookMs.listFields += performance.now() - t0; return f; })(performance.now()) : hook('listFields', {}, w)),
  };
}

/** Chiffres du tableau de bord (alertes non lues, statistiques, captures, maintenances), pour les sites du compte seulement. */
export async function buildCtx(ctx, step = (_name, work) => work) {
  // Dernière alerte d'échéance déjà émise (domainExpiry) : sert à la retirer de l'accueil une fois lue.
  const stats = await step('stats24h', ctx.data.checkStatsSince(Date.now() - 864e5));
  for (const [id, spark] of Object.entries(await step('sparklines', ctx.data.sparklines(40)))) (stats[id] ||= {}).spark = spark;
  return {
    unread: await step('nonLues', ctx.data.unreadAlertCounts()), stats, shots: await step('captures', ctx.data.latestScreenshots()),
    domainExpiry: await step('echeances', ctx.data.domainExpiryAlertState()), maint: await step('maintenances', ctx.data.activeMaintenanceMap()),
    outages: await step('pannes', ctx.data.outagesSince(Date.now() - 30 * DAY_MS)),
  };
}

export const alertRow = (r) => ({
  id: r.id, watchId: r.watch_id, watchName: r.watch_name, ts: r.ts, severity: r.severity, type: r.type, title: retranslate(r.title),
  detail: retranslate(r.detail), snapshotId: r.snapshot_id, prevSnapshotId: r.prev_snapshot_id, read: !!r.read, notified: !!r.notified, notifyError: r.notify_error, maintenance: r.maintenance > 0,
});

const SECRET_KEY = /token|secret|password|key/i;

/**
 * Configuration d'un site telle qu'un accès limité (invité) peut la voir : sans les en-têtes personnalisés (Authorization, Cookie…) ni les
 * secrets de l'extension (jeton du plugin…). Avec eux, un invité en lecture seule agirait directement sur le site surveillé. Sans non plus le jeton de
 * la page de statut, même désactivée : son adresse, publique, survivrait au retrait de l'invité. Le cœur ne connaît
 * pas la configuration de l'extension : il écarte toute clé dont le nom annonce un secret. Copie : l'objet d'origine n'est jamais modifié.
 */
export function configForGuest(config) {
  return { ...config, headers: {}, statusPage: { ...config.statusPage, token: '' }, cms: Object.fromEntries(Object.entries(config.cms ?? {}).filter(([k]) => !SECRET_KEY.test(k))) };
}

export const maskToken = (t) => (t ? t.slice(0, 4) + '••••••••' + t.slice(-4) : '');

/** Réglages tels que l'interface les voit (jeton Telegram masqué). `ctx` apporte l'utilisateur connecté et les infos de l'application. */
export async function publicSettings(ctx) {
  const s = await settingsFor(ctx.account.id); // installation + réglages du compte
  // Qui ne peut pas modifier les réglages (invité) n'a pas à voir la conversation Telegram ni le jeton (même masqué) du titulaire.
  const mayEdit = ctx.can ? await ctx.can('settings:write') : true;
  return {
    telegram: mayEdit
      ? { ...s.telegram, token: '', tokenSet: !!s.telegram.token, tokenMasked: maskToken(s.telegram.token) }
      : { ...s.telegram, token: '', chatId: '', tokenSet: false, tokenMasked: '' },
    // Le webhook Slack est un secret (comme le jeton Telegram) : jamais renvoyé, seulement masqué pour qui peut modifier les réglages.
    slack: mayEdit
      ? { ...s.slack, webhookUrl: '', webhookSet: !!s.slack.webhookUrl, webhookMasked: maskWebhook(s.slack.webhookUrl) }
      : { ...s.slack, webhookUrl: '', webhookSet: false, webhookMasked: '' },
    baseUrl: s.baseUrl, defaultInterval: s.defaultInterval, userAgent: s.userAgent, builtinKeywords: s.builtinKeywords,
    retention: s.retention, cmsAfterDays: s.cmsAfterDays, language: ctx.user?.language ?? s.language, authUser: ctx.user?.name ?? '', defaultKeywords: DEFAULT_KEYWORDS,
    screenshots: { available: engine.available(), allowed: (await ctx.limits()).screenshots !== false, browser: browserLabel(), usage: await ctx.data.screenshotUsage() },
    app: ctx.app.info,
  };
}

/**
 * Valide et normalise les données d'un site pour le compte de `ctx`. Les plafonds du forfait (ctx.limits(), ex. { minIntervalMin })
 * s'appliquent : un intervalle plus court est ramené au minimum autorisé, jamais refusé. Un groupe d'un autre compte est « inconnu ».
 */
export async function watchInput(ctx, body, existing) {
  const s = await settingsFor(ctx.account.id);
  const limits = await ctx.limits();
  const cfg = normalizeConfig({ ...(existing?.config || defaultConfig()), ...(body.config || {}), checks: { ...(existing?.config.checks || {}), ...(body.config?.checks || {}) } });
  // Extension : valide et complète sa configuration (jetons…), ou refuse (HttpError) — voir src/extension.js.
  await hook('configureWatch', undefined, cfg, { ctx, existing }); // asynchrone permis (ex. lire le forfait du compte)
  const url = body.url !== undefined ? normalizeUrl(body.url) : existing.url;
  assertUrlAllowed(url);
  validateConfig(cfg, url);
  // Une capture n'a pas à être plus fréquente que le contrôle le plus fréquent permis par le forfait : même plancher (jamais un refus).
  if (limits.minIntervalMin > 1) cfg.screenshot.interval = Math.max(cfg.screenshot.interval, limits.minIntervalMin);
  // Adresse de la page de statut : un jeton aléatoire, propre à ce site (jamais deux sites avec le même).
  const st = cfg.statusPage;
  if (st.enabled && !st.token) st.token = randomBytes(18).toString('base64url');
  if (st.token && (await statusTokenInUse(st.token, existing?.id ?? null))) st.token = randomBytes(18).toString('base64url');
  const tags = Array.isArray(body.tags) ? [...new Set(body.tags.map((t) => String(t).trim()).filter(Boolean))].slice(0, 10) : existing?.tags || [];
  // Groupe : absent = inchangé ; null / '' = « Sans groupe » ; sinon il doit exister.
  let groupId = existing?.groupId ?? null;
  if (body.groupId !== undefined) {
    if (body.groupId === null || body.groupId === '') groupId = null;
    else if (await ctx.data.getGroup(Number(body.groupId))) groupId = Number(body.groupId);
    else throw new HttpError(400, 'Groupe inconnu');
  }
  return {
    cfg,
    data: {
      groupId,
      url,
      name: String(body.name ?? existing?.name ?? '').trim() || new URL(url).hostname.replace(/^www\./, ''),
      interval: clamp(body.interval ?? existing?.interval ?? s.defaultInterval, Math.max(1, limits.minIntervalMin ?? 1), 10080, Math.max(15, limits.minIntervalMin ?? 1)),
      tags,
      enabled: body.enabled !== undefined ? !!body.enabled : existing?.enabled ?? true,
      config: cfg,
    },
  };
}

/** Le site de l'adresse (:id) s'il est au compte de l'utilisateur, sinon 404. */
export const loadWatch = (ctx) => ctx.data.requireWatch(Number(ctx.params.id));
