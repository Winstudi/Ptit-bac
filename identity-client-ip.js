"use strict";

/*
 * Adresse IP réelle du joueur, pour les limites anti-abus.
 *
 * Derrière Render, toutes les connexions arrivent par le proxy : l'adresse de
 * la socket est celle du proxy, partagée par tous les joueurs. La source fiable
 * est choisie par PTITBAC_CLIENT_IP_SOURCE :
 *   - "socket"           adresse de la connexion (développement local) ;
 *   - "xff-first"        première adresse de X-Forwarded-For ;
 *   - "xff-last"         dernière adresse de X-Forwarded-For ;
 *   - "cf-connecting-ip" en-tête CF-Connecting-IP ;
 *   - "true-client-ip"   en-tête True-Client-IP.
 * Sans réglage : l'ancien comportement (PTITBAC_TRUST_PROXY_HOPS) est conservé,
 * puis la source par défaut sur Render (DEFAULT_RENDER_SOURCE), fixée après mesure.
 */

const SOURCES = new Set(["socket", "xff-first", "xff-last", "cf-connecting-ip", "true-client-ip"]);
// Mesuré sur le service Render le 9 déc. 2026 (/api/ip-check) : la connexion
// vient d'un proxy interne (10.x, identique pour tous les joueurs) ; Render est
// derrière Cloudflare, qui écrit lui-même CF-Connecting-IP (adresse du visiteur)
// et AJOUTE à X-Forwarded-For (dont la première valeur peut donc être inventée
// par le client). Cloudflare recommande CF-Connecting-IP.
const DEFAULT_RENDER_SOURCE = "cf-connecting-ip";

function safe(value, max = 80) {
  return String(value || "").trim().slice(0, max);
}

function headerOf(headers, name) {
  const value = headers?.[name];
  return safe(Array.isArray(value) ? value[0] : value);
}

function ipOnly(value) {
  return require("node:net").isIP(value) ? value : "";
}

function forwardedList(headers) {
  return String(headerOf(headers, "x-forwarded-for") || "")
    .split(",").map(value => safe(value)).filter(Boolean);
}

/** Toutes les adresses candidates d'une poignée de main ou d'une requête HTTP. */
function candidates({ headers = {}, address = "" } = {}) {
  const xff = forwardedList(headers);
  return {
    socket: safe(address),
    xff,
    "xff-first": xff[0] || "",
    "xff-last": xff.at(-1) || "",
    // Posés par Cloudflare : seule une adresse IP valide est retenue.
    "cf-connecting-ip": ipOnly(headerOf(headers, "cf-connecting-ip")),
    "true-client-ip": ipOnly(headerOf(headers, "true-client-ip"))
  };
}

function configuredSource(env = process.env) {
  const value = safe(env.PTITBAC_CLIENT_IP_SOURCE, 40).toLowerCase();
  if (SOURCES.has(value)) return value;
  if (env.RENDER && SOURCES.has(DEFAULT_RENDER_SOURCE)) return DEFAULT_RENDER_SOURCE;
  return "";
}

/** Adresse retenue pour ces en-têtes, selon la configuration. */
function clientIp({ headers = {}, address = "" } = {}, env = process.env) {
  const all = candidates({ headers, address });
  const source = configuredSource(env);
  if (source) return all[source] || all.socket;
  // Ancien comportement : nombre de proxys de confiance comptés depuis la fin.
  const hops = Math.max(0, Math.min(5, Number(env.PTITBAC_TRUST_PROXY_HOPS) || 0));
  const trusted = hops && all.xff.length >= hops ? all.xff[all.xff.length - hops] : "";
  return trusted || all.socket;
}

/** Garde le début d'une adresse (journaux) : 82.64.1.x, 2001:db8:85a3::. */
function truncateIp(ip) {
  const value = safe(ip);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(value)) return value.replace(/\.\d+$/, ".x");
  if (value.includes(":")) return value.split(":").slice(0, 3).join(":") + "::";
  return value ? "?" : "";
}

module.exports = { SOURCES, DEFAULT_RENDER_SOURCE, candidates, configuredSource, clientIp, truncateIp };
