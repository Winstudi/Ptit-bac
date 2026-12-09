"use strict";

/*
 * Lot C — e-mails du compte : vérification de l'adresse, mot de passe oublié,
 * changement de mot de passe, changement d'adresse.
 *
 * - Les jetons sont aléatoires (32 octets), à usage unique, à durée limitée ;
 *   seule leur empreinte SHA-256 est stockée (ptitbac_email_tokens).
 * - Sans envoi d'e-mails disponible (aucun fournisseur), les fonctions qui en
 *   ont besoin répondent « email_unavailable » : aucun faux « e-mail envoyé ».
 * - Les réponses ne révèlent pas si une adresse a un compte.
 * - Réinitialisation du mot de passe : toutes les sessions sont fermées.
 *   Changement du mot de passe : toutes les autres sessions sont fermées.
 */

const crypto = require("node:crypto");
const auth = require("../account-auth.js");
const mailer = require("./mailer.js");

const HOUR = 60 * 60_000;
const TOKEN_TTL_MS = Object.freeze({ verify: 48 * HOUR, reset: HOUR, email_change: 24 * HOUR });
const COOLDOWN_MS = 60_000;          // une demande par minute et par compte
const MAX_PER_HOUR = 3;              // trois demandes par heure et par compte
const ADDRESS_WINDOW_MS = 15 * 60_000;
const ADDRESS_MAX = 3;               // « mot de passe oublié » : 3 par adresse / 15 min

const UNAVAILABLE = Object.freeze({
  ok: false,
  code: "email_unavailable",
  error: "L’envoi d’e-mails n’est pas encore disponible sur P’tit Bac."
});
const FORGOT_NEUTRAL = "Si un compte utilise cette adresse, tu vas recevoir un lien pour choisir un nouveau mot de passe. Pense à vérifier tes spams.";
const CHANGE_NEUTRAL = "Si cette adresse est disponible, tu vas y recevoir un lien de confirmation.";
const INVALID_LINK = Object.freeze({ ok: false, code: "invalid_token", error: "Ce lien n’est plus valable. Fais une nouvelle demande." });

function newToken() {
  return crypto.randomBytes(32).toString("hex");
}

function tokenHash(raw) {
  return crypto.createHash("sha256").update(String(raw || "")).digest("hex");
}

function validToken(raw) {
  return /^[a-f0-9]{64}$/.test(String(raw || ""));
}

function createAccountEmailFlows({
  getPool,
  env = process.env,
  now = Date.now,
  invalidateWallet = () => {},
  send = mailer.sendMail
} = {}) {
  const pool = () => {
    const db = getPool?.();
    if (!db) throw new Error("Base de données indisponible.");
    return db;
  };
  const enabled = () => mailer.mailerStatus(env).enabled;
  const addressAttempts = new Map();

  function addressLimited(email) {
    const at = now();
    if (addressAttempts.size > 5000) {
      for (const [key, list] of addressAttempts) if (!list.some(t => at - t < ADDRESS_WINDOW_MS)) addressAttempts.delete(key);
    }
    const list = (addressAttempts.get(email) || []).filter(t => at - t < ADDRESS_WINDOW_MS);
    if (list.length >= ADDRESS_MAX) { addressAttempts.set(email, list); return true; }
    list.push(at);
    addressAttempts.set(email, list);
    return false;
  }

  async function security(db, userId, kind, details = {}) {
    try {
      await db.query(
        `INSERT INTO public.ptitbac_security_events(user_id, kind, details) VALUES($1, $2, $3::jsonb)`,
        [userId, kind, JSON.stringify(details)]
      );
    } catch {}
  }

  /** Limite par compte : 1 demande / minute, 3 / heure, pour un même usage. */
  async function accountLimited(db, userId, purpose) {
    const result = await db.query(
      `SELECT COUNT(*)::int AS hour,
              COUNT(*) FILTER (WHERE created_at > now() - make_interval(secs => $3::double precision / 1000))::int AS recent
         FROM public.ptitbac_email_tokens
        WHERE user_id=$1 AND purpose=$2 AND created_at > now() - interval '1 hour'`,
      [userId, purpose, COOLDOWN_MS]
    );
    const row = result.rows[0] || {};
    return Number(row.recent) > 0 || Number(row.hour) >= MAX_PER_HOUR;
  }

  async function issueToken(db, { userId, purpose, email }) {
    const raw = newToken();
    // Un seul lien actif par usage : les précédents ne fonctionnent plus.
    await db.query(
      `UPDATE public.ptitbac_email_tokens SET used_at=now()
        WHERE user_id=$1 AND purpose=$2 AND used_at IS NULL`,
      [userId, purpose]
    );
    await db.query(
      `INSERT INTO public.ptitbac_email_tokens(user_id, purpose, token_hash, email, expires_at)
       VALUES($1, $2, $3, $4, $5)`,
      [userId, purpose, tokenHash(raw), email, new Date(now() + TOKEN_TTL_MS[purpose])]
    );
    return raw;
  }

  async function accountOf(db, userId) {
    const result = await db.query(
      `SELECT a.id AS account_id, a.user_id, a.email_normalized, a.email_display, a.email_verified_at,
              a.password_hash, a.password_salt, u.username, u.wallet_token, u.admin_banned
         FROM public.ptitbac_accounts a JOIN public.users u ON u.id=a.user_id
        WHERE a.user_id=$1 LIMIT 1`,
      [String(userId || "")]
    );
    return result.rows[0] || null;
  }

  /** Envoie un e-mail sans bloquer la réponse ; l'échec est journalisé. */
  function dispatch(message) {
    Promise.resolve()
      .then(() => send(message, env))
      .then(result => { if (!result?.ok) console.error("E-mail non envoyé :", result?.code || "inconnu"); })
      .catch(error => console.error("E-mail non envoyé :", error?.message || error));
  }

  async function notify(row, template, to = row.email_display) {
    if (!enabled() || !to) return;
    dispatch({ to, template, data: { username: row.username } });
  }

  // --- Vérification de l'adresse -------------------------------------------

  async function requestVerification({ userId }) {
    const db = pool();
    const row = await accountOf(db, userId);
    if (!row) return { ok: false, code: "session_required", error: "Connecte-toi à ton compte." };
    if (row.email_verified_at) return { ok: true, alreadyVerified: true, message: "Ton adresse e-mail est déjà confirmée." };
    if (!enabled()) return UNAVAILABLE;
    if (await accountLimited(db, row.user_id, "verify")) {
      return { ok: false, code: "too_many_requests", error: "Un lien vient déjà d’être demandé. Réessaie dans quelques minutes." };
    }
    const raw = await issueToken(db, { userId: row.user_id, purpose: "verify", email: row.email_normalized });
    const sent = await send({ to: row.email_display, template: "verify", data: { username: row.username, link: mailer.actionLink("verifier", raw, env) } }, env);
    if (!sent?.ok) return UNAVAILABLE;
    await security(db, row.user_id, "email_verification_sent");
    return { ok: true, sent: true, message: `Lien envoyé à ${row.email_display}. Il est valable 48 heures.` };
  }

  async function verifyEmail({ token }) {
    if (!validToken(token)) return INVALID_LINK;
    const db = pool();
    const result = await db.query(
      `UPDATE public.ptitbac_email_tokens t SET used_at=now()
        WHERE t.token_hash=$1 AND t.purpose='verify' AND t.used_at IS NULL AND t.expires_at > now()
        RETURNING t.user_id, t.email`,
      [tokenHash(token)]
    );
    if (!result.rowCount) return INVALID_LINK;
    const { user_id: userId, email } = result.rows[0];
    // L'adresse doit être celle du compte au moment du clic.
    const updated = await db.query(
      `UPDATE public.ptitbac_accounts SET email_verified_at=COALESCE(email_verified_at, now()), updated_at=now()
        WHERE user_id=$1 AND email_normalized=$2`,
      [userId, email]
    );
    if (!updated.rowCount) return INVALID_LINK;
    await security(db, userId, "email_verified");
    return { ok: true, message: "Ton adresse e-mail est confirmée." };
  }

  // --- Mot de passe oublié ----------------------------------------------------

  async function forgotPassword({ email }) {
    if (!enabled()) return UNAVAILABLE;
    const normalized = auth.normalizeEmail(email);
    if (!auth.validEmail(normalized)) return { ok: false, error: "Adresse e-mail invalide." };
    // Même limite pour toutes les adresses : elle ne révèle rien.
    if (addressLimited(normalized)) {
      return { ok: false, code: "too_many_requests", error: "Trop de demandes pour cette adresse. Réessaie dans 15 minutes." };
    }
    const db = pool();
    const result = await db.query(
      `SELECT a.user_id, a.email_normalized, a.email_display, u.username, u.admin_banned
         FROM public.ptitbac_accounts a JOIN public.users u ON u.id=a.user_id
        WHERE a.email_normalized=$1 AND u.deleted_at IS NULL LIMIT 1`,
      [normalized]
    );
    const row = result.rows[0];
    if (row && !row.admin_banned && !(await accountLimited(db, row.user_id, "reset"))) {
      const raw = await issueToken(db, { userId: row.user_id, purpose: "reset", email: row.email_normalized });
      dispatch({ to: row.email_display, template: "reset", data: { username: row.username, link: mailer.actionLink("reinitialiser", raw, env) } });
      await security(db, row.user_id, "password_reset_requested");
    }
    return { ok: true, message: FORGOT_NEUTRAL };
  }

  async function resetPassword({ token, password }) {
    if (!validToken(token)) return INVALID_LINK;
    const problem = auth.validatePassword(password);
    if (problem) return { ok: false, error: problem };
    const credentials = await auth.hashPassword(password);
    const db = pool();
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const found = await client.query(
        `SELECT t.id, t.user_id, t.email FROM public.ptitbac_email_tokens t
          WHERE t.token_hash=$1 AND t.purpose='reset' AND t.used_at IS NULL AND t.expires_at > now()
          FOR UPDATE`,
        [tokenHash(token)]
      );
      if (!found.rowCount) { await client.query("ROLLBACK"); return INVALID_LINK; }
      const { id, user_id: userId, email } = found.rows[0];
      const updated = await client.query(
        `UPDATE public.ptitbac_accounts
            SET password_hash=$3, password_salt=$4, password_version=$5, updated_at=now(),
                email_verified_at=COALESCE(email_verified_at, now())
          WHERE user_id=$1 AND email_normalized=$2
        RETURNING email_display`,
        [userId, email, credentials.hash, credentials.salt, credentials.version]
      );
      if (!updated.rowCount) { await client.query("ROLLBACK"); return INVALID_LINK; }
      await client.query(`UPDATE public.ptitbac_email_tokens SET used_at=now() WHERE user_id=$1 AND purpose='reset' AND used_at IS NULL`, [userId]);
      void id;
      // Réinitialisation : toutes les sessions, sur tous les appareils.
      await client.query(`UPDATE public.ptitbac_auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL`, [userId]);
      await client.query(
        `INSERT INTO public.ptitbac_security_events(user_id, kind, details) VALUES($1, 'password_reset', '{}'::jsonb)`,
        [userId]
      );
      const user = await client.query(`SELECT username, wallet_token FROM public.users WHERE id=$1`, [userId]);
      await client.query("COMMIT");
      invalidateWallet(user.rows[0]?.wallet_token);
      await notify({ username: user.rows[0]?.username, email_display: updated.rows[0].email_display }, "password_changed");
      return { ok: true, message: "Mot de passe modifié. Connecte-toi avec ton nouveau mot de passe." };
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }

  // --- Changement de mot de passe (connecté) -----------------------------------

  async function changePassword({ userId, sessionToken, currentPassword, newPassword }) {
    const db = pool();
    const row = await accountOf(db, userId);
    if (!row || !auth.validSessionToken(sessionToken)) return { ok: false, code: "session_required", error: "Connecte-toi à ton compte." };
    if (!(await auth.verifyPassword(currentPassword, row.password_salt, row.password_hash))) {
      return { ok: false, code: "wrong_password", error: "Mot de passe actuel incorrect." };
    }
    const problem = auth.validatePassword(newPassword);
    if (problem) return { ok: false, error: problem };
    if (String(newPassword) === String(currentPassword)) return { ok: false, error: "Choisis un mot de passe différent de l’actuel." };
    const credentials = await auth.hashPassword(newPassword);
    const client = await db.connect();
    let closed = 0;
    try {
      await client.query("BEGIN");
      await client.query(
        `UPDATE public.ptitbac_accounts SET password_hash=$2, password_salt=$3, password_version=$4, updated_at=now() WHERE user_id=$1`,
        [row.user_id, credentials.hash, credentials.salt, credentials.version]
      );
      // Les autres appareils sont déconnectés ; celui-ci reste connecté.
      const revoked = await client.query(
        `UPDATE public.ptitbac_auth_sessions SET revoked_at=now()
          WHERE user_id=$1 AND revoked_at IS NULL AND token_hash<>$2`,
        [row.user_id, auth.hashSessionToken(sessionToken)]
      );
      closed = revoked.rowCount || 0;
      await client.query(`UPDATE public.ptitbac_email_tokens SET used_at=now() WHERE user_id=$1 AND purpose='reset' AND used_at IS NULL`, [row.user_id]);
      await client.query(
        `INSERT INTO public.ptitbac_security_events(user_id, kind, details) VALUES($1, 'password_changed', $2::jsonb)`,
        [row.user_id, JSON.stringify({ otherSessionsClosed: closed })]
      );
      await client.query("COMMIT");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
    invalidateWallet(row.wallet_token);
    await notify(row, "password_changed");
    return {
      ok: true,
      otherSessionsClosed: closed,
      message: closed ? "Mot de passe modifié. Tes autres appareils ont été déconnectés." : "Mot de passe modifié."
    };
  }

  // --- Changement d'adresse e-mail -----------------------------------------

  async function requestEmailChange({ userId, password, newEmail }) {
    if (!enabled()) return UNAVAILABLE;
    const db = pool();
    const row = await accountOf(db, userId);
    if (!row) return { ok: false, code: "session_required", error: "Connecte-toi à ton compte." };
    if (!(await auth.verifyPassword(password, row.password_salt, row.password_hash))) {
      return { ok: false, code: "wrong_password", error: "Mot de passe incorrect." };
    }
    const normalized = auth.normalizeEmail(newEmail);
    if (!auth.validEmail(normalized)) return { ok: false, error: "Adresse e-mail invalide." };
    if (normalized === row.email_normalized) return { ok: false, error: "C’est déjà l’adresse de ton compte." };
    if (await accountLimited(db, row.user_id, "email_change")) {
      return { ok: false, code: "too_many_requests", error: "Un lien vient déjà d’être demandé. Réessaie dans quelques minutes." };
    }
    const taken = await db.query(`SELECT 1 FROM public.ptitbac_accounts WHERE email_normalized=$1 LIMIT 1`, [normalized]);
    // Adresse déjà utilisée : même réponse, aucun envoi.
    if (!taken.rowCount) {
      const raw = await issueToken(db, { userId: row.user_id, purpose: "email_change", email: normalized });
      dispatch({ to: String(newEmail || "").trim().slice(0, 254), template: "email_change", data: { username: row.username, link: mailer.actionLink("email", raw, env) } });
      await security(db, row.user_id, "email_change_requested");
    }
    return { ok: true, message: CHANGE_NEUTRAL };
  }

  async function confirmEmailChange({ token }) {
    if (!validToken(token)) return INVALID_LINK;
    const db = pool();
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const found = await client.query(
        `SELECT t.user_id, t.email FROM public.ptitbac_email_tokens t
          WHERE t.token_hash=$1 AND t.purpose='email_change' AND t.used_at IS NULL AND t.expires_at > now()
          FOR UPDATE`,
        [tokenHash(token)]
      );
      if (!found.rowCount) { await client.query("ROLLBACK"); return INVALID_LINK; }
      const { user_id: userId, email } = found.rows[0];
      const before = await client.query(`SELECT email_display FROM public.ptitbac_accounts WHERE user_id=$1 FOR UPDATE`, [userId]);
      if (!before.rowCount) { await client.query("ROLLBACK"); return INVALID_LINK; }
      await client.query(
        `UPDATE public.ptitbac_accounts SET email_normalized=$2, email_display=$2, email_verified_at=now(), updated_at=now() WHERE user_id=$1`,
        [userId, email]
      );
      await client.query(`UPDATE public.ptitbac_email_tokens SET used_at=now() WHERE user_id=$1 AND used_at IS NULL`, [userId]);
      await client.query(`INSERT INTO public.ptitbac_security_events(user_id, kind, details) VALUES($1, 'email_changed', '{}'::jsonb)`, [userId]);
      const user = await client.query(`SELECT username FROM public.users WHERE id=$1`, [userId]);
      await client.query("COMMIT");
      // L'ancienne adresse est prévenue.
      await notify({ username: user.rows[0]?.username }, "email_changed", before.rows[0].email_display);
      return { ok: true, email, message: "Ta nouvelle adresse e-mail est enregistrée." };
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      if (error?.code === "23505") return { ok: false, code: "email_taken", error: "Cette adresse est déjà utilisée par un autre compte." };
      throw error;
    } finally {
      client.release();
    }
  }

  return {
    enabled,
    requestVerification,
    verifyEmail,
    forgotPassword,
    resetPassword,
    changePassword,
    requestEmailChange,
    confirmEmailChange
  };
}

module.exports = { createAccountEmailFlows, TOKEN_TTL_MS, tokenHash, FORGOT_NEUTRAL, CHANGE_NEUTRAL };
