"use strict";

/*
 * Lot D — appareils connectés, export des données, suppression du compte,
 * invités inactifs et conservation des données.
 *
 * Suppression : demandée par le joueur (mot de passe pour un compte), effective
 * après un délai de grâce (30 jours) pendant lequel il peut l'annuler. Elle
 * efface les données personnelles (e-mail, mot de passe, sessions, pseudo,
 * amis, messages privés, groupe) et garde, rattachées à un profil anonyme,
 * les données nécessaires à l'intégrité du jeu et à la modération
 * (historique économique, progression, signalements, sanctions).
 *
 * Les exécutions automatiques (suppressions échues, invités inactifs,
 * nettoyage) ne tournent que si PTITBAC_ACCOUNT_PURGE=1 : désactivées par
 * défaut, et jamais lancées par les tests sur une base autre que locale.
 */

const auth = require("../account-auth.js");

const DAY = 24 * 60 * 60_000;
const DELETION_GRACE_DAYS = 30;
const GUEST_INACTIVE_DAYS = 365;
const GUEST_GRACE_DAYS = 30;
const RETENTION = Object.freeze({
  closedSessionsDays: 90,      // sessions fermées ou expirées
  emailTokensDays: 30,         // liens e-mail utilisés ou expirés
  securityEventsDays: 365      // journal de sécurité (adresses IP tronquées)
});
const EXPORT_ROW_LIMIT = 5000;

function purgeEnabled(env = process.env) {
  return String(env.PTITBAC_ACCOUNT_PURGE || "") === "1";
}

function iso(value) {
  return value ? new Date(value).toISOString() : null;
}

function createAccountData({ getPool, env = process.env, invalidateWallet = () => {} } = {}) {
  const pool = () => {
    const db = getPool?.();
    if (!db) throw new Error("Base de données indisponible.");
    return db;
  };

  // --- Appareils --------------------------------------------------------------

  async function listDevices({ userId, sessionToken }) {
    const db = pool();
    const current = auth.validSessionToken(sessionToken) ? auth.hashSessionToken(sessionToken) : "";
    const result = await db.query(
      `SELECT id, kind, device_label, created_at, last_seen_at, expires_at, token_hash=$2 AS current
         FROM public.ptitbac_auth_sessions
        WHERE user_id=$1 AND revoked_at IS NULL AND expires_at > now()
        ORDER BY (token_hash=$2) DESC, last_seen_at DESC`,
      [String(userId || ""), current]
    );
    return {
      ok: true,
      devices: result.rows.map(row => ({
        id: String(row.id),
        label: row.device_label || "Appareil",
        createdAt: iso(row.created_at),
        lastSeenAt: iso(row.last_seen_at),
        expiresAt: iso(row.expires_at),
        current: !!row.current
      }))
    };
  }

  async function walletOf(db, userId) {
    const result = await db.query(`SELECT wallet_token FROM public.users WHERE id=$1`, [userId]);
    return result.rows[0]?.wallet_token || "";
  }

  async function revokeSession({ userId, sessionId, sessionToken }) {
    if (!/^[0-9a-f-]{36}$/i.test(String(sessionId || ""))) return { ok: false, error: "Appareil introuvable." };
    const db = pool();
    const current = auth.validSessionToken(sessionToken) ? auth.hashSessionToken(sessionToken) : "";
    // Uniquement une session de ce joueur, jamais celle de l'appareil utilisé.
    const result = await db.query(
      `UPDATE public.ptitbac_auth_sessions SET revoked_at=now()
        WHERE id=$2 AND user_id=$1 AND revoked_at IS NULL AND token_hash<>$3`,
      [String(userId || ""), String(sessionId), current]
    );
    if (!result.rowCount) return { ok: false, error: "Appareil introuvable." };
    await db.query(`INSERT INTO public.ptitbac_security_events(user_id, kind) VALUES($1, 'session_revoked')`, [userId]);
    invalidateWallet(await walletOf(db, userId));
    return { ok: true };
  }

  async function revokeOtherSessions({ userId, sessionToken }) {
    if (!auth.validSessionToken(sessionToken)) return { ok: false, code: "session_required", error: "Connecte-toi à ton compte." };
    const db = pool();
    const result = await db.query(
      `UPDATE public.ptitbac_auth_sessions SET revoked_at=now()
        WHERE user_id=$1 AND revoked_at IS NULL AND token_hash<>$2`,
      [String(userId || ""), auth.hashSessionToken(sessionToken)]
    );
    await db.query(
      `INSERT INTO public.ptitbac_security_events(user_id, kind, details) VALUES($1, 'other_sessions_revoked', $2::jsonb)`,
      [userId, JSON.stringify({ count: result.rowCount || 0 })]
    );
    invalidateWallet(await walletOf(db, userId));
    return { ok: true, closed: result.rowCount || 0 };
  }

  // --- Export -----------------------------------------------------------------

  async function exportData({ userId }) {
    const db = pool();
    const user = await db.query(
      `SELECT id, kind, username, avatar, friend_code, wallet_token, lives, created_at, last_seen, last_active_at,
              deletion_scheduled_for
         FROM public.users WHERE id=$1 AND deleted_at IS NULL`,
      [String(userId || "")]
    );
    const u = user.rows[0];
    if (!u) return { ok: false, error: "Profil introuvable." };
    const W = u.wallet_token, U = u.id;
    const rows = async (sql, params) => (await db.query(`${sql} LIMIT ${EXPORT_ROW_LIMIT}`, params)).rows;
    const account = await db.query(
      `SELECT email_display AS email, email_verified_at, created_at, last_login_at FROM public.ptitbac_accounts WHERE user_id=$1`, [U]);
    const data = {
      format: "ptitbac-export-v1",
      exportedAt: new Date().toISOString(),
      profile: { id: U, kind: u.kind, username: u.username, avatar: u.avatar, friendCode: u.friend_code, lives: u.lives,
        createdAt: iso(u.created_at), lastSeen: iso(u.last_seen), lastActiveAt: iso(u.last_active_at),
        deletionScheduledFor: iso(u.deletion_scheduled_for) },
      account: account.rows[0] || null,
      wallet: (await rows(`SELECT coins, gems, created_at, updated_at FROM public.ptitbac_wallets WHERE token=$1`, [W]))[0] || null,
      progression: (await rows(`SELECT total_xp, trophies, completed_games, wins FROM public.ptitbac_progression WHERE wallet_token=$1`, [W]))[0] || null,
      games: await rows(`SELECT room_code, xp_delta, trophy_delta, rank, valid_answers, rounds, created_at FROM public.ptitbac_progression_events WHERE wallet_token=$1 ORDER BY created_at DESC`, [W]),
      inventory: await rows(`SELECT item_type, item_id, source, acquired_at FROM public.ptitbac_inventory_items WHERE wallet_token=$1 ORDER BY acquired_at`, [W]),
      equipped: (await rows(`SELECT avatar_id, frame_id, tag_id FROM public.ptitbac_inventory_equipped WHERE wallet_token=$1`, [W]))[0] || null,
      purchases: await rows(`SELECT offer_id, item_key, currency, price_paid, purchased_at FROM public.ptitbac_shop_purchases WHERE wallet_token=$1 ORDER BY purchased_at`, [W]),
      economy: await rows(`SELECT kind, coins_delta, gems_delta, lives_delta, room_code, created_at FROM public.economy_transactions WHERE wallet_token=$1 OR user_id=$2 ORDER BY created_at DESC`, [W, U]),
      rewards: {
        levels: await rows(`SELECT level, reward_type, claimed_at FROM public.ptitbac_level_reward_claims WHERE wallet_token=$1`, [W]),
        quests: await rows(`SELECT rotation_key, quest_id, xp_reward, claimed_at FROM public.ptitbac_quest_claims WHERE wallet_token=$1`, [W]),
        questChests: await rows(`SELECT cycle_no, claimed_at FROM public.ptitbac_quest_chest_claims WHERE wallet_token=$1`, [W]),
        chests: await rows(`SELECT claim_key, chest_type, created_at FROM public.ptitbac_reward_claims WHERE wallet_token=$1`, [W]),
        shopDaily: await rows(`SELECT rotation_key, claimed_at FROM public.ptitbac_shop_daily_claims WHERE wallet_token=$1`, [W])
      },
      friends: await rows(
        `SELECT u.username, u.friend_code, f.created_at FROM public.friendships f JOIN public.users u ON u.id=f.friend_id
          WHERE f.user_id=$1 AND u.deleted_at IS NULL`, [U]).catch(() => rows(
        `SELECT u.username, u.friend_code FROM public.friendships f JOIN public.users u ON u.id=f.friend_id WHERE f.user_id=$1`, [U])),
      messages: await rows(
        `SELECT CASE WHEN m.sender_id=$1 THEN 'envoyé' ELSE 'reçu' END AS direction, o.username AS other, m.content, m.created_at
           FROM public.ptitbac_messages m
           JOIN public.users o ON o.id = CASE WHEN m.sender_id=$1 THEN m.receiver_id ELSE m.sender_id END
          WHERE m.sender_id=$1 OR m.receiver_id=$1 ORDER BY m.created_at DESC`, [U]),
      devices: (await listDevices({ userId: U, sessionToken: "" })).devices.map(({ id, ...device }) => device),
      securityEvents: await rows(`SELECT kind, ip_prefix, created_at FROM public.ptitbac_security_events WHERE user_id=$1 ORDER BY created_at DESC`, [U]),
      reportsMade: await rows(`SELECT reported_name, reason, status, created_at FROM public.ptitbac_player_reports WHERE reporter_wallet_token=$1`, [W]),
      warningsReceived: await rows(`SELECT message, created_at FROM public.ptitbac_player_warnings WHERE wallet_token=$1`, [W]),
      feedback: await rows(`SELECT report_type, message, category, answer, status, created_at FROM public.ptitbac_feedback_reports WHERE wallet_token=$1`, [W])
    };
    await db.query(`INSERT INTO public.ptitbac_security_events(user_id, kind) VALUES($1, 'data_exported')`, [U]);
    return { ok: true, data };
  }

  // --- Suppression ------------------------------------------------------------

  async function requestDeletion({ userId, sessionToken, password, kind }) {
    const db = pool();
    const safeUserId = String(userId || "");
    if (kind === "account") {
      const account = await db.query(`SELECT password_hash, password_salt FROM public.ptitbac_accounts WHERE user_id=$1`, [safeUserId]);
      const row = account.rows[0];
      if (!row || !(await auth.verifyPassword(password, row.password_salt, row.password_hash))) {
        return { ok: false, code: "wrong_password", error: "Mot de passe incorrect." };
      }
    }
    const scheduledFor = new Date(Date.now() + DELETION_GRACE_DAYS * DAY);
    const result = await db.query(
      `UPDATE public.users SET deletion_requested_at=now(), deletion_scheduled_for=$2, updated_at=now()
        WHERE id=$1 AND deleted_at IS NULL AND deletion_scheduled_for IS NULL
        RETURNING deletion_scheduled_for`,
      [safeUserId, scheduledFor]
    );
    if (!result.rowCount) {
      const existing = await db.query(`SELECT deletion_scheduled_for FROM public.users WHERE id=$1`, [safeUserId]);
      const at = existing.rows[0]?.deletion_scheduled_for;
      if (at) return { ok: true, scheduledFor: iso(at), already: true };
      return { ok: false, error: "Profil introuvable." };
    }
    // Les autres appareils sont déconnectés ; celui-ci peut encore annuler.
    if (auth.validSessionToken(sessionToken)) {
      await db.query(`UPDATE public.ptitbac_auth_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL AND token_hash<>$2`,
        [safeUserId, auth.hashSessionToken(sessionToken)]);
    }
    await db.query(`INSERT INTO public.ptitbac_security_events(user_id, kind) VALUES($1, 'deletion_requested')`, [safeUserId]);
    invalidateWallet(await walletOf(db, safeUserId));
    return { ok: true, scheduledFor: iso(result.rows[0].deletion_scheduled_for), graceDays: DELETION_GRACE_DAYS };
  }

  async function cancelDeletion({ userId }) {
    const db = pool();
    const result = await db.query(
      `UPDATE public.users SET deletion_requested_at=NULL, deletion_scheduled_for=NULL, updated_at=now()
        WHERE id=$1 AND deleted_at IS NULL AND deletion_scheduled_for IS NOT NULL`,
      [String(userId || "")]
    );
    if (result.rowCount) await db.query(`INSERT INTO public.ptitbac_security_events(user_id, kind) VALUES($1, 'deletion_cancelled')`, [userId]);
    return { ok: true, cancelled: result.rowCount > 0 };
  }

  /** Efface les données personnelles d'un joueur (transaction ouverte). */
  async function anonymize(client, userId, reason) {
    const user = await client.query(`SELECT id, wallet_token FROM public.users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, [userId]);
    if (!user.rowCount) return false;
    const W = user.rows[0].wallet_token;
    await client.query(`DELETE FROM public.ptitbac_auth_sessions WHERE user_id=$1`, [userId]);
    await client.query(`DELETE FROM public.ptitbac_email_tokens WHERE user_id=$1`, [userId]);
    await client.query(`DELETE FROM public.ptitbac_accounts WHERE user_id=$1`, [userId]);
    // Conversations privées : les messages des deux joueurs sont conservés pour
    // l'autre participant, qui garde la conversation (son lien d'ami vers le
    // profil supprimé reste). L'expéditeur supprimé n'apparaît plus que comme
    // « Joueur supprimé » ; on ne peut plus lui écrire (chat-hook).
    await client.query(`DELETE FROM public.friendships WHERE user_id=$1`, [userId]);
    await client.query(`DELETE FROM public.friend_requests WHERE sender_id=$1 OR receiver_id=$1`, [userId]);
    await client.query(`DELETE FROM public.ptitbac_chat_hidden WHERE user_id=$1`, [userId]);
    await client.query(`DELETE FROM public.ptitbac_party_invites WHERE user_id=$1`, [userId]);
    await client.query(`DELETE FROM public.ptitbac_party_members WHERE user_id=$1`, [userId]);
    await client.query(`UPDATE public.ptitbac_feedback_reports SET player_name='', friend_code='' WHERE wallet_token=$1`, [W]);
    await client.query(
      `UPDATE public.users
          SET username='Joueur supprimé', avatar='/a1.webp',
              friend_code='X' || replace(id::text, '-', ''),
              deleted_at=now(), deletion_scheduled_for=NULL, inactive_marked_at=NULL, updated_at=now()
        WHERE id=$1`,
      [userId]
    );
    await client.query(
      `INSERT INTO public.ptitbac_security_events(user_id, kind, details) VALUES($1, 'account_deleted', $2::jsonb)`,
      [userId, JSON.stringify({ reason })]
    );
    return W;
  }

  async function runInTransaction(action) {
    const db = pool();
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      const value = await action(client);
      await client.query("COMMIT");
      return value;
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }

  /** Suppressions arrivées à échéance. confirm:true obligatoire. */
  async function executeDueDeletions({ confirm = false, limit = 50 } = {}) {
    if (!confirm) return { ok: false, error: "Confirmation requise." };
    const db = pool();
    const due = await db.query(
      `SELECT id FROM public.users WHERE deleted_at IS NULL AND deletion_scheduled_for IS NOT NULL AND deletion_scheduled_for <= now()
        ORDER BY deletion_scheduled_for LIMIT $1`,
      [limit]
    );
    let deleted = 0;
    for (const row of due.rows) {
      const wallet = await runInTransaction(async client => {
        // Revérifié sous verrou : une annulation de dernière minute l'emporte.
        const still = await client.query(`SELECT 1 FROM public.users WHERE id=$1 AND deletion_scheduled_for <= now() AND deleted_at IS NULL FOR UPDATE`, [row.id]);
        return still.rowCount ? anonymize(client, row.id, "requested") : false;
      });
      if (wallet) { deleted += 1; invalidateWallet(wallet); }
    }
    return { ok: true, deleted };
  }

  // --- Invités inactifs -------------------------------------------------------

  /** Marque les invités inactifs : suppression après un délai de grâce. */
  async function markInactiveGuests({ inactiveDays = GUEST_INACTIVE_DAYS } = {}) {
    const db = pool();
    const result = await db.query(
      `UPDATE public.users SET inactive_marked_at=now()
        WHERE kind='guest' AND deleted_at IS NULL AND merged_into IS NULL AND inactive_marked_at IS NULL
          AND COALESCE(last_active_at, last_seen) < now() - make_interval(days => $1)`,
      [inactiveDays]
    );
    return { ok: true, marked: result.rowCount || 0 };
  }

  async function purgeInactiveGuests({ confirm = false, graceDays = GUEST_GRACE_DAYS, limit = 200 } = {}) {
    if (!confirm) return { ok: false, error: "Confirmation requise." };
    const db = pool();
    // Revenu pendant le délai de grâce : activité postérieure au marquage → conservé.
    const due = await db.query(
      `SELECT id FROM public.users
        WHERE kind='guest' AND deleted_at IS NULL AND inactive_marked_at IS NOT NULL
          AND inactive_marked_at < now() - make_interval(days => $1)
          AND COALESCE(last_active_at, last_seen) < inactive_marked_at
        LIMIT $2`,
      [graceDays, limit]
    );
    let deleted = 0;
    for (const row of due.rows) {
      const wallet = await runInTransaction(client => anonymize(client, row.id, "inactive_guest"));
      if (wallet) { deleted += 1; invalidateWallet(wallet); }
    }
    return { ok: true, deleted };
  }

  // --- Conservation -----------------------------------------------------------

  async function applyRetention() {
    const db = pool();
    const sessions = await db.query(
      `DELETE FROM public.ptitbac_auth_sessions
        WHERE COALESCE(revoked_at, expires_at) < now() - make_interval(days => $1)`,
      [RETENTION.closedSessionsDays]
    );
    const tokens = await db.query(
      `DELETE FROM public.ptitbac_email_tokens
        WHERE COALESCE(used_at, expires_at) < now() - make_interval(days => $1)`,
      [RETENTION.emailTokensDays]
    );
    const events = await db.query(
      `DELETE FROM public.ptitbac_security_events WHERE created_at < now() - make_interval(days => $1)`,
      [RETENTION.securityEventsDays]
    );
    return { ok: true, sessions: sessions.rowCount || 0, emailTokens: tokens.rowCount || 0, securityEvents: events.rowCount || 0 };
  }

  /** Tâche périodique complète, seulement si PTITBAC_ACCOUNT_PURGE=1. */
  async function runMaintenance() {
    if (!purgeEnabled(env)) return { ok: false, code: "disabled" };
    return {
      ok: true,
      deletions: await executeDueDeletions({ confirm: true }),
      marked: await markInactiveGuests(),
      guests: await purgeInactiveGuests({ confirm: true }),
      retention: await applyRetention()
    };
  }

  return {
    listDevices,
    revokeSession,
    revokeOtherSessions,
    exportData,
    requestDeletion,
    cancelDeletion,
    executeDueDeletions,
    markInactiveGuests,
    purgeInactiveGuests,
    applyRetention,
    runMaintenance
  };
}

module.exports = {
  createAccountData,
  purgeEnabled,
  DELETION_GRACE_DAYS,
  GUEST_INACTIVE_DAYS,
  GUEST_GRACE_DAYS,
  RETENTION
};
