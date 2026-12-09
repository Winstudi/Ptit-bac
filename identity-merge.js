"use strict";

/*
 * Fusion d'un profil invité avec un compte existant (refonte du compte, lot B).
 *
 * Désactivée tant que PTITBAC_PROFILE_MERGE n'est pas à "1" : les règles
 * économiques (pièces, gemmes, XP, vies, statistiques, récompenses) ne sont
 * pas encore décidées. Pour chaque catégorie économique, une règle explicite
 * doit être fournie ; seule « keep_target » (le compte garde ses valeurs, celles
 * de l'invité restent archivées sur son portefeuille) est implémentée.
 *
 * Toujours réalisé, sans risque de duplication :
 *   - amis et demandes d'amis réunis (sans doublon, jamais soi-même) ;
 *   - cosmétiques réunis (un objet déjà possédé ne compte qu'une fois) ;
 *   - profil invité marqué « rattaché » (users.merged_into), sessions fermées.
 * Rien n'est supprimé : les données de l'invité restent en base.
 * Une seule fusion par invité (ptitbac_profile_merges.source_user_id unique).
 */

const ECONOMIC_CATEGORIES = Object.freeze(["coins", "gems", "xp", "lives", "stats", "quests", "rewards"]);
const IMPLEMENTED_RULES = Object.freeze(["keep_target"]);

function mergeEnabled(env = process.env) {
  return String(env.PTITBAC_PROFILE_MERGE || "") === "1";
}

/** Règles manquantes ou non implémentées ; [] si la politique est complète. */
function policyProblems(policy = {}) {
  const problems = [];
  for (const category of ECONOMIC_CATEGORIES) {
    const rule = policy?.[category];
    if (!rule) problems.push(`${category}: règle non décidée`);
    else if (!IMPLEMENTED_RULES.includes(rule)) problems.push(`${category}: règle « ${rule} » non implémentée`);
  }
  return problems;
}

async function profileSummary(db, userId) {
  const result = await db.query(
    `SELECT u.id, u.kind, u.username, u.friend_code, u.wallet_token, u.lives, u.merged_into,
            COALESCE(w.coins, 0) AS coins, COALESCE(w.gems, 0) AS gems,
            COALESCE(p.total_xp, 0) AS xp, COALESCE(p.completed_games, 0) AS games, COALESCE(p.wins, 0) AS wins,
            (SELECT COUNT(*)::int FROM public.ptitbac_inventory_items i WHERE i.wallet_token=u.wallet_token) AS items,
            (SELECT COUNT(*)::int FROM public.friendships f WHERE f.user_id=u.id) AS friends
       FROM public.users u
  LEFT JOIN public.ptitbac_wallets w ON w.token=u.wallet_token
  LEFT JOIN public.ptitbac_progression p ON p.wallet_token=u.wallet_token
      WHERE u.id=$1`,
    [userId]
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    userId: String(row.id),
    kind: row.kind,
    username: row.username,
    friendCode: row.friend_code,
    coins: Number(row.coins) || 0,
    gems: Number(row.gems) || 0,
    xp: Number(row.xp) || 0,
    lives: Number(row.lives) || 0,
    games: Number(row.games) || 0,
    wins: Number(row.wins) || 0,
    items: Number(row.items) || 0,
    friends: Number(row.friends) || 0,
    merged: !!row.merged_into
  };
}

function createProfileMerge({ getPool, env = process.env, invalidate = () => {} } = {}) {
  async function preview({ sourceUserId, targetUserId }) {
    const db = getPool();
    if (!db) return { ok: false, error: "Base de données indisponible." };
    const [source, target] = await Promise.all([profileSummary(db, sourceUserId), profileSummary(db, targetUserId)]);
    if (!source || !target) return { ok: false, error: "Profil introuvable." };
    return { ok: true, enabled: mergeEnabled(env), source, target, decisionsRequired: [...ECONOMIC_CATEGORIES] };
  }

  async function merge({ sourceUserId, targetUserId, policy }) {
    if (!mergeEnabled(env)) return { ok: false, code: "merge_disabled", error: "La fusion de profils n’est pas encore disponible." };
    const problems = policyProblems(policy);
    if (problems.length) return { ok: false, code: "policy_required", error: "Règles de fusion à décider.", problems };
    const source = String(sourceUserId || ""), target = String(targetUserId || "");
    if (!source || !target || source === target) return { ok: false, error: "Profils invalides." };

    const db = getPool();
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      // Verrous dans un ordre fixe : deux fusions croisées ne s'interbloquent pas.
      const locked = await client.query(
        `SELECT id, kind, wallet_token, merged_into, admin_banned FROM public.users
          WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
        [[source, target]]
      );
      const src = locked.rows.find(row => String(row.id) === source);
      const dst = locked.rows.find(row => String(row.id) === target);
      if (!src || !dst) { await client.query("ROLLBACK"); return { ok: false, error: "Profil introuvable." }; }
      if (src.kind !== "guest") { await client.query("ROLLBACK"); return { ok: false, code: "source_not_guest", error: "Seul un profil invité peut être rattaché." }; }
      if (dst.kind !== "account") { await client.query("ROLLBACK"); return { ok: false, code: "target_not_account", error: "Le profil de destination doit être un compte." }; }
      if (src.merged_into || dst.merged_into) { await client.query("ROLLBACK"); return { ok: false, code: "already_merged", error: "Ce profil a déjà été rattaché." }; }
      if (src.admin_banned || dst.admin_banned) { await client.query("ROLLBACK"); return { ok: false, code: "account_suspended", error: "Ce compte est actuellement suspendu." }; }

      const items = await client.query(
        `INSERT INTO public.ptitbac_inventory_items(wallet_token,item_type,item_id,source,acquired_at)
         SELECT $2, item_type, item_id, 'merge', acquired_at
           FROM public.ptitbac_inventory_items WHERE wallet_token=$1
         ON CONFLICT(wallet_token,item_type,item_id) DO NOTHING`,
        [src.wallet_token, dst.wallet_token]
      );
      const friends = await client.query(
        `INSERT INTO public.friendships(user_id, friend_id)
         SELECT $2, f.friend_id FROM public.friendships f
          WHERE f.user_id=$1 AND f.friend_id <> $2
         ON CONFLICT(user_id, friend_id) DO NOTHING`,
        [source, target]
      );
      await client.query(
        `INSERT INTO public.friendships(user_id, friend_id)
         SELECT f.user_id, $2 FROM public.friendships f
          WHERE f.friend_id=$1 AND f.user_id <> $2
         ON CONFLICT(user_id, friend_id) DO NOTHING`,
        [source, target]
      );
      await client.query(
        `INSERT INTO public.friend_requests(sender_id, receiver_id, status)
         SELECT $2, r.receiver_id, 'pending' FROM public.friend_requests r
          WHERE r.sender_id=$1 AND r.status='pending' AND r.receiver_id <> $2
            AND NOT EXISTS (SELECT 1 FROM public.friendships f WHERE f.user_id=$2 AND f.friend_id=r.receiver_id)
         ON CONFLICT(sender_id, receiver_id) DO NOTHING`,
        [source, target]
      );
      await client.query(
        `INSERT INTO public.friend_requests(sender_id, receiver_id, status)
         SELECT r.sender_id, $2, 'pending' FROM public.friend_requests r
          WHERE r.receiver_id=$1 AND r.status='pending' AND r.sender_id <> $2
            AND NOT EXISTS (SELECT 1 FROM public.friendships f WHERE f.user_id=$2 AND f.friend_id=r.sender_id)
         ON CONFLICT(sender_id, receiver_id) DO NOTHING`,
        [source, target]
      );
      await client.query(`UPDATE public.users SET merged_into=$2, updated_at=now() WHERE id=$1`, [source, target]);
      await client.query(
        `UPDATE public.ptitbac_auth_sessions SET revoked_at=COALESCE(revoked_at, now()) WHERE user_id=$1`,
        [source]
      );
      const summary = { itemsAdded: items.rowCount || 0, friendsAdded: friends.rowCount || 0 };
      await client.query(
        `INSERT INTO public.ptitbac_profile_merges(source_user_id, target_user_id, policy, summary)
         VALUES($1, $2, $3::jsonb, $4::jsonb)`,
        [source, target, JSON.stringify(policy), JSON.stringify(summary)]
      );
      await client.query(
        `INSERT INTO public.ptitbac_security_events(user_id, kind, details) VALUES($1, 'profile_merged', $2::jsonb)`,
        [target, JSON.stringify({ source, ...summary })]
      );
      await client.query("COMMIT");
      invalidate(src.wallet_token);
      return { ok: true, summary };
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      if (error?.code === "23505") return { ok: false, code: "already_merged", error: "Ce profil a déjà été rattaché." };
      throw error;
    } finally {
      client.release();
    }
  }

  return { preview, merge };
}

module.exports = { ECONOMIC_CATEGORIES, IMPLEMENTED_RULES, mergeEnabled, policyProblems, createProfileMerge };
