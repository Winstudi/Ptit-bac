"use strict";

/*
 * Envoi d'e-mails du compte — interface unique, indépendante du fournisseur.
 *
 * Aucun fournisseur n'est branché : sans adaptateur enregistré, l'envoi est
 * DÉSACTIVÉ et les fonctions qui en dépendent répondent « indisponible »
 * (jamais un faux « e-mail envoyé »).
 *
 * Modes (variable PTITBAC_MAIL_MODE) :
 *   - "disabled" (défaut) : aucun envoi ;
 *   - "dev-outbox" : boîte d'envoi locale en mémoire, pour récupérer les liens
 *     pendant le développement et les tests. Refusé en production
 *     (NODE_ENV=production ou service Render) ;
 *   - "provider" : un adaptateur enregistré par registerMailProvider() avec le
 *     nom indiqué dans PTITBAC_MAIL_PROVIDER. Aucun n'existe encore.
 *
 * Brancher un fournisseur plus tard : écrire un adaptateur
 * { name, send({ to, subject, text, html }) → Promise<{ id }> }, l'enregistrer
 * au démarrage, puis définir PTITBAC_MAIL_MODE=provider et PTITBAC_MAIL_PROVIDER.
 * La clé d'API reste une variable d'environnement du fournisseur, jamais dans le code.
 */

const OUTBOX_LIMIT = 50;
const providers = new Map();
const outbox = [];

function isProduction(env = process.env) {
  return env.NODE_ENV === "production" || String(env.RENDER || "") === "true" || !!env.RENDER_SERVICE_ID;
}

function registerMailProvider(adapter) {
  if (!adapter || typeof adapter.send !== "function" || !adapter.name) throw new Error("Adaptateur d'e-mail invalide.");
  providers.set(String(adapter.name), adapter);
}

/** État de l'envoi : { enabled, mode, reason }. */
function mailerStatus(env = process.env) {
  const mode = String(env.PTITBAC_MAIL_MODE || "disabled").trim();
  if (mode === "dev-outbox") {
    if (isProduction(env)) return { enabled: false, mode: "disabled", reason: "dev_outbox_forbidden_in_production" };
    return { enabled: true, mode };
  }
  if (mode === "provider") {
    const adapter = providers.get(String(env.PTITBAC_MAIL_PROVIDER || ""));
    if (!adapter) return { enabled: false, mode: "disabled", reason: "no_provider" };
    return { enabled: true, mode, provider: adapter.name };
  }
  return { enabled: false, mode: "disabled", reason: "not_configured" };
}

/** Adresse publique du site pour construire les liens. */
function publicBaseUrl(env = process.env) {
  const configured = String(env.PTITBAC_PUBLIC_URL || "").trim().replace(/\/+$/, "");
  if (/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(configured)) return configured;
  if (!isProduction(env)) return `http://localhost:${Number(env.PORT) || 3000}`;
  return "";
}

/**
 * Lien d'action. Le jeton est placé après « # » : il n'est jamais envoyé au
 * serveur dans l'URL, ni transmis à un autre site par l'en-tête Referer.
 */
function actionLink(action, token, env = process.env) {
  const base = publicBaseUrl(env);
  if (!base) return "";
  return `${base}/#compte=${encodeURIComponent(action)}&jeton=${encodeURIComponent(token)}`;
}

const TEMPLATES = {
  verify: data => ({
    subject: "Confirme ton adresse e-mail — P’tit Bac",
    text: `Bonjour ${data.username || ""},\n\nConfirme ton adresse e-mail pour sécuriser ton compte P’tit Bac :\n${data.link}\n\nCe lien est valable 48 heures. Si tu n’as pas créé de compte, ignore ce message.`
  }),
  reset: data => ({
    subject: "Réinitialisation de ton mot de passe — P’tit Bac",
    text: `Bonjour ${data.username || ""},\n\nPour choisir un nouveau mot de passe, ouvre ce lien :\n${data.link}\n\nCe lien est valable 1 heure et ne fonctionne qu’une fois. Toutes tes sessions seront fermées. Si tu n’as rien demandé, ignore ce message : ton mot de passe ne change pas.`
  }),
  email_change: data => ({
    subject: "Confirme ta nouvelle adresse e-mail — P’tit Bac",
    text: `Bonjour ${data.username || ""},\n\nPour utiliser cette adresse avec ton compte P’tit Bac, ouvre ce lien :\n${data.link}\n\nCe lien est valable 24 heures. Si tu n’as rien demandé, ignore ce message.`
  }),
  email_changed: data => ({
    subject: "Ton adresse e-mail a été modifiée — P’tit Bac",
    text: `Bonjour ${data.username || ""},\n\nL’adresse e-mail de ton compte P’tit Bac vient d’être remplacée. Si ce n’est pas toi, contacte-nous depuis le jeu.`
  }),
  password_changed: data => ({
    subject: "Ton mot de passe a été modifié — P’tit Bac",
    text: `Bonjour ${data.username || ""},\n\nLe mot de passe de ton compte P’tit Bac vient d’être modifié. Si ce n’est pas toi, utilise « Mot de passe oublié » et contacte-nous depuis le jeu.`
  })
};

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
}

function render(template, data) {
  const build = TEMPLATES[template];
  if (!build) throw new Error(`Modèle d'e-mail inconnu : ${template}`);
  const { subject, text } = build(data || {});
  const html = text.split("\n").map(line => {
    const safe = escapeHtml(line);
    return /^https?:\/\//.test(line) ? `<p><a href="${safe}">${safe}</a></p>` : `<p>${safe}</p>`;
  }).join("");
  return { subject, text, html };
}

/**
 * Envoie un e-mail. { ok:true, delivered:true } seulement si un envoi a eu lieu
 * (boîte locale ou fournisseur) ; sinon { ok:false, code:"email_unavailable" }.
 */
async function sendMail({ to, template, data }, env = process.env) {
  const status = mailerStatus(env);
  if (!status.enabled) return { ok: false, code: "email_unavailable" };
  const message = { to: String(to || ""), ...render(template, data) };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(message.to)) return { ok: false, code: "invalid_recipient" };
  if (status.mode === "dev-outbox") {
    outbox.push({ ...message, template, link: data?.link || "", at: new Date().toISOString() });
    while (outbox.length > OUTBOX_LIMIT) outbox.shift();
    return { ok: true, delivered: true, mode: status.mode };
  }
  const adapter = providers.get(status.provider);
  const result = await adapter.send(message);
  return { ok: true, delivered: true, mode: status.mode, id: result?.id || "" };
}

/** Boîte locale (développement / tests uniquement). */
function devOutbox(env = process.env) {
  if (mailerStatus(env).mode !== "dev-outbox") return [];
  return outbox.slice();
}

function clearDevOutbox() {
  outbox.length = 0;
}

module.exports = {
  mailerStatus,
  sendMail,
  actionLink,
  publicBaseUrl,
  registerMailProvider,
  devOutbox,
  clearDevOutbox,
  render,
  isProduction
};
