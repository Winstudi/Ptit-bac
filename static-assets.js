"use strict";

/**
 * Fichiers publics : compression et cache navigateur.
 *
 * - CSS/JS/JSON/SVG/HTML compressés en Brotli ou gzip (zlib intégré à Node,
 *   sans dépendance). Le résultat est gardé en mémoire : les fichiers publics
 *   ne changent pas pendant que le serveur tourne.
 * - Les bundles de production portent un ?v=<version>-<empreinte> : ils
 *   peuvent être mis en cache un an sans risque (l'URL change avec le contenu).
 * - Images, sons et modèle 3D : cache 7 jours.
 *
 * Le middleware fonctionne avec Express comme avec http.createServer.
 */

const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
const crypto = require("node:crypto");

const TEXT_TYPES = Object.freeze({
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".html": "text/html; charset=utf-8"
});

const MEDIA_PATTERN = /\.(?:png|webp|jpe?g|gif|wav|mp3|glb)$/i;
const FINGERPRINT_PATTERN = /^\d+\.\d+\.\d+-[0-9a-f]{8,}$/i;
const MIN_COMPRESS_BYTES = 1024;

const ONE_YEAR = "public, max-age=31536000, immutable";
const ONE_WEEK = "public, max-age=604800";
const REVALIDATE = "public, max-age=0, must-revalidate";

/** Brotli si accepté, sinon gzip, sinon rien. */
function negotiateEncoding(acceptEncoding) {
  const header = String(acceptEncoding || "").toLowerCase();
  const accepts = name => header
    .split(",")
    .map(part => part.trim())
    .some(part => {
      const [token, ...params] = part.split(";").map(value => value.trim());
      if (token !== name) return false;
      const q = params.find(param => param.startsWith("q="));
      return !q || Number(q.slice(2)) > 0;
    });

  if (accepts("br")) return "br";
  if (accepts("gzip")) return "gzip";
  return "";
}

/** En-tête Cache-Control d'un fichier public. */
function cacheControlFor(pathname, version = "") {
  if (MEDIA_PATTERN.test(pathname)) return ONE_WEEK;
  if (/\.(?:css|js)$/i.test(pathname) && FINGERPRINT_PATTERN.test(String(version || ""))) {
    return ONE_YEAR;
  }
  return REVALIDATE;
}

function createStaticAssets({ root, publicFiles }) {
  const allowed = publicFiles instanceof Set ? publicFiles : new Set(publicFiles || []);
  const cache = new Map();

  function load(pathname) {
    const cached = cache.get(pathname);
    if (cached) return cached;

    const file = path.join(root, pathname.slice(1));
    const raw = fs.readFileSync(file);
    const etag = `"${crypto.createHash("sha1").update(raw).digest("base64url").slice(0, 22)}"`;
    const entry = { raw, etag, variants: new Map() };
    cache.set(pathname, entry);
    return entry;
  }

  function variant(entry, encoding) {
    if (!encoding || entry.raw.length < MIN_COMPRESS_BYTES) return null;
    if (!entry.variants.has(encoding)) {
      const body = encoding === "br"
        ? zlib.brotliCompressSync(entry.raw, {
          params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: 9,
            [zlib.constants.BROTLI_PARAM_SIZE_HINT]: entry.raw.length
          }
        })
        : zlib.gzipSync(entry.raw, { level: 9 });
      entry.variants.set(encoding, body.length < entry.raw.length ? body : null);
    }
    return entry.variants.get(encoding);
  }

  /** Sert les fichiers texte publics ; laisse passer tout le reste. */
  function middleware(req, res, next) {
    if (req.method !== "GET" && req.method !== "HEAD") return next();

    let url;
    let pathname;
    try {
      url = new URL(req.url, "http://local");
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return next();
    }

    const type = TEXT_TYPES[path.extname(pathname).toLowerCase()];
    if (!type || !allowed.has(pathname)) return next();

    let entry;
    try {
      entry = load(pathname);
    } catch {
      return next();
    }

    const encoding = negotiateEncoding(req.headers["accept-encoding"]);
    const body = variant(entry, encoding);
    const etag = body ? entry.etag.replace(/"$/, `-${encoding}"`) : entry.etag;

    res.setHeader("Content-Type", type);
    res.setHeader("Cache-Control", cacheControlFor(pathname, url.searchParams.get("v")));
    res.setHeader("Vary", "Accept-Encoding");
    res.setHeader("ETag", etag);

    if (String(req.headers["if-none-match"] || "") === etag) {
      res.statusCode = 304;
      return res.end();
    }

    if (body) res.setHeader("Content-Encoding", encoding);
    const payload = body || entry.raw;
    res.setHeader("Content-Length", payload.length);
    res.statusCode = 200;
    return res.end(req.method === "HEAD" ? undefined : payload);
  }

  return { middleware, cacheSize: () => cache.size };
}

module.exports = {
  TEXT_TYPES,
  negotiateEncoding,
  cacheControlFor,
  createStaticAssets
};
