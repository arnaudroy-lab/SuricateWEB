// Fichiers de l'interface (dossier public/), servis avec des en-têtes de sécurité stricts.
import { readFile, stat } from 'node:fs/promises';
import { join, extname, normalize, sep } from 'node:path';
import { send } from '../http.js';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };

/** Adresse de l'application : « /app » et tout ce qui est dessous (/app/alertes, /app/sites/3…) servent la même page que « / » (index.html), dont le routeur
 *  (public/app.js) choisit l'écran d'après le chemin. C'est l'adresse stable à donner (liens d'alerte, manifeste, « Se connecter ») : « / » peut, dans une
 *  installation qui a une page de présentation (option `home`), servir autre chose aux visiteurs. */
export const APP_PATH = '/app';
export const isAppPath = (pathname) => pathname === APP_PATH || pathname.startsWith(`${APP_PATH}/`);

/**
 * @param fallback  facultatif : `async ({ req, res, path }) → booléen`, appelé pour un GET ou HEAD dont AUCUN fichier de public/ ne correspond, avant le 404.
 *                  Renvoie true s'il a répondu (ex. une page de contenu créée en base par la version hébergée). Une erreur est journalisée et donne le 404.
 */
export function createStaticHandler(publicDir, { fallback = null } = {}) {
  return async function serveStatic(req, res, pathname) {
    const asked = pathname;
    if (isAppPath(pathname)) pathname = '/';
    let rel = normalize(decodeURIComponent(pathname)).replace(/^([/\\])+/, '');
    if (!rel || rel.endsWith('/')) rel += 'index.html';
    const file = join(publicDir, rel);
    // Séparateur final obligatoire : « …/public-x » commence par « …/public » sans être dedans.
    if (file !== publicDir && !file.startsWith(publicDir.endsWith(sep) ? publicDir : publicDir + sep)) return send(res, 403, { error: 'Interdit' });
    try {
      const st = await stat(file);
      if (!st.isFile()) throw new Error();
      const buf = await readFile(file);
      res.writeHead(200, {
        'content-type': MIME[extname(file)] || 'application/octet-stream',
        'cache-control': 'no-cache',
        'x-content-type-options': 'nosniff',
        'x-frame-options': 'DENY',
        'referrer-policy': 'no-referrer',
        // L'application est derrière une connexion : rien à indexer (la page de présentation, elle, est servie par `home`).
        ...(rel === 'index.html' ? { 'x-robots-tag': 'noindex' } : {}),
        // Les polices du thème sont auto-hébergées (public/fonts) : font-src retombe sur default-src 'self', rien d'externe.
        'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'",
      });
      res.end(buf);
    } catch {
      if (fallback && (req.method === 'GET' || req.method === 'HEAD')) {
        let answered = false;
        try { answered = !!(await fallback({ req, res, path: asked })); } catch (e) { console.error('[fallback]', e.message); }
        if (answered || res.headersSent) return;
      }
      send(res, 404, { error: 'Introuvable' });
    }
  };
}
