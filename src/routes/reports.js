// Rapports mensuels clients (un site, ou un groupe entier) : HTML imprimable ou enregistrable en PDF.
import { HttpError, sendHtml } from '../http.js';
import { monthRange, siteReport, renderReport, serverTz } from '../report.js';
import { hook } from '../extension.js';
import { clamp } from '../util.js';
import { loadWatch, summarize, buildCtx } from './shared.js';
import { followupSections, renderFollowup } from '../followup.js';
import { isLang, currentLang, runWithLang, tr } from '../i18n.js';

/** `?lang=en` impose la langue du rapport (un client peut être d'une autre langue que le compte) ; sinon celle du compte. */
const reportLang = (ctx) => (isLang(ctx.query.get('lang')) ? ctx.query.get('lang') : currentLang());
const langQuery = (ctx) => (isLang(ctx.query.get('lang')) ? `?lang=${ctx.query.get('lang')}` : '');

/**
 * Identité de l'agence pour ce rapport (crochet facultatif `reportBrand(ctx)`, voir extension.js). Un crochet qui échoue ne doit jamais
 * empêcher de servir le rapport : on retombe sur le rapport SuricateWeb habituel.
 */
async function agencyBrand(ctx) {
  try { return await hook('reportBrand', null, ctx); } catch (e) { console.error('reportBrand :', e?.message || e); return null; }
}

export default function register({ route }) {
  function reportRange(ctx) {
    const tz = clamp(ctx.query.get('tz'), -840, 840, serverTz());
    const range = monthRange(ctx.query.get('month'), Math.round(tz));
    if (!range) throw new HttpError(400, tr('Mois invalide (format AAAA-MM, pas dans le futur)'));
    return range;
  }

  // Un site : /api/watches/12/report?month=2026-10&tz=60 — ouvert dans un onglet, imprimable ou enregistrable en PDF.
  route('GET', '/api/watches/:id/report', (ctx) => runWithLang(reportLang(ctx), async () => {
    const w = await loadWatch(ctx);
    const range = reportRange(ctx);
    return sendHtml(ctx.res, renderReport({ title: `${w.name} · ${new URL(w.url).hostname.replace(/^www\./, '')}`, sites: [await siteReport(w, range)], range, nav: { base: `/api/watches/${w.id}/report${langQuery(ctx)}` }, brand: await agencyBrand(ctx) }));
  }), { perm: 'report:read' });

  // Un groupe (un client) : tous ses sites dans un seul rapport.
  route('GET', '/api/groups/:id/report', (ctx) => runWithLang(reportLang(ctx), async () => {
    const g = await ctx.data.getGroup(Number(ctx.params.id));
    if (!g) throw new HttpError(404, tr('Groupe introuvable'));
    const members = (await ctx.data.listWatches()).filter((w) => w.groupId === g.id);
    if (!members.length) throw new HttpError(400, tr('Ce groupe ne contient aucun site'));
    const range = reportRange(ctx);
    return sendHtml(ctx.res, renderReport({ title: g.name, sites: await Promise.all(members.map((w) => siteReport(w, range))), range, nav: { base: `/api/groups/${g.id}/report${langQuery(ctx)}` }, brand: await agencyBrand(ctx) }));
  }), { perm: 'report:read' });

  // Rapport de suivi (pour soi, état du moment) : les sections proposées par l'application, selon le cœur et l'extension.
  route('GET', '/api/followup/options', () => ({ sections: followupSections() }), { perm: 'report:read' });

  // /api/followup?ids=1,2,3&sections=todo,expiry&tz=60 — sans `ids` : tous les sites du compte ; sans `sections` : toutes.
  // Un id qui n'est pas un site du compte est simplement ignoré (jamais une erreur qui révélerait qu'il existe).
  route('GET', '/api/followup', (ctx) => runWithLang(reportLang(ctx), async () => {
    const mine = await ctx.data.listWatches();
    const asked = (ctx.query.get('ids') || '').split(',').filter(Boolean).map(Number).filter(Number.isInteger);
    const watches = asked.length ? asked.map((id) => mine.find((w) => w.id === id)).filter(Boolean) : mine;
    if (!watches.length) throw new HttpError(400, tr('Aucun site sélectionné'));
    if (watches.length > 200) throw new HttpError(400, tr('Trop de sites sélectionnés (200 au plus)'));
    const known = followupSections().map((s) => s.id);
    const given = (ctx.query.get('sections') ?? '').split(',').filter(Boolean);
    const wanted = ctx.query.get('sections') === null ? known : given.filter((id) => known.includes(id));
    if (!wanted.length) throw new HttpError(400, tr('Aucune section sélectionnée'));
    const dash = await buildCtx(ctx);
    const sites = [];
    for (const w of watches) sites.push(await summarize(w, dash));
    const tz = Math.round(clamp(ctx.query.get('tz'), -840, 840, serverTz()));
    return sendHtml(ctx.res, renderFollowup({ sites, watches, wanted, tz }));
  }), { perm: 'report:read' });
}
