"use strict";

/*
 * Fusion d'un profil invité avec un compte existant (refonte du compte, lot B).
 *
 * Désactivée tant que PTITBAC_PROFILE_MERGE n'est pas à "1" (à n'activer
 * qu'après validation de la migration du lot B en production).
 *
 * Règles décidées (version MERGE_POLICY_VERSION) — le compte (cible) reçoit :
 *   - pièces, gemmes : le montant le plus élevé des deux profils ;
 *   - XP : le total le plus élevé (le niveau en découle) ;
 *   - vies : le nombre le plus élevé, dans la limite habituelle (5) ;
 *     vies illimitées : l'échéance la plus lointaine ;
 *   - objets, cosmétiques : réunis, sans doublon ;
 *   - achats : tous les achats d'objets différents, sans duplication ;
 *   - amis et demandes d'amis : réunis, sans doublon, jamais soi-même ;
 *   - statistiques (parties, victoires, trophées) : additionnées, en retirant
 *     les parties jouées par les deux profils (même salle, même partie) ;
 *   - quêtes : historique de parties et relances recopié (la progression ne
 *     repart pas de zéro), quêtes attribuées des rotations que le compte n'a pas ;
 *   - récompenses : toute récompense réclamée sur l'un des deux profils
 *     (niveau, quête, coffre, boutique, messages) l'est aussi sur le compte.
 *
 * Tout se fait dans une seule transaction : en cas d'échec d'une catégorie,
 * rien n'est modifié, la catégorie fautive est signalée. Rien n'est supprimé :
 * le profil invité reste en base, marqué « rattaché » (users.merged_into).
 * Une seule fusion par invité (ptitbac_profile_merges.source_user_id unique).
 */

const MERGE_POLICY_VERSION = "2026-12-v1";
const MAX_LIVES = 5;
const MERGE_POLICY = Object.freeze({
  version: MERGE_POLICY_VERSION,
  coins: "max", gems: "max", xp: "max", lives: "max_capped",
  inventory: "union", purchases: "union_distinct_items", friends: "union",
  stats: "sum_distinct_games", quests: "union_progress", rewards: "union_claims"
});
const MERGE_CATEGORIES = Object.freeze([
  "wallet", "progression", "lives", "inventory", "purchases", "friends", "quests", "rewards"
]);

function mergeEnabled(env = process.env) {
  return String(env.PTITBAC_PROFILE_MERGE || "") === "1";
}

async function profileSummary(db, userId) {
  const result = await db.query(
    `SELECT u.id, u.kind, u.username, u.avatar, u.friend_code, u.wallet_token, u.lives, u.merged_into,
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
  const { progressionFromTotalXp } = require("./progression-service.js");
  const xp = Number(row.xp) || 0;
  return {
    userId: String(row.id),
    kind: row.kind,
    username: row.username,
    avatar: row.avatar,
    friendCode: row.friend_code,
    coins: Number(row.coins) || 0,
    gems: Number(row.gems) || 0,
    xp,
    level: progressionFromTotalXp(xp).level,
    lives: Number(row.lives) || 0,
    games: Number(row.games) || 0,
    wins: Number(row.wins) || 0,
    items: Number(row.items) || 0,
    friends: Number(row.friends) || 0,
    merged: !!row.merged_into
  };
}

class MergeStepError extends Error {
  constructor(category, cause) {
    super(`Fusion impossible (${category}) : ${cause?.message || cause}`);
    this.category = category;
    this.cause = cause;
  }
}

async function step(category, action) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof MergeStepError) throw error;
    throw new MergeStepError(category, error);
  }
}

/** Fusion dans une transaction déjà ouverte, utilisateurs verrouillés. */
async function mergeData(client, { source, target, src, dst }) {
  const summary = {};
  const S = src.wallet_token, T = dst.wallet_token;

  await step("wallet", async () => {
    // Le portefeuille du compte existe toujours ; celui de l'invité aussi en pratique.
    const wallets = await client.query(
      `SELECT token, coins, gems FROM public.ptitbac_wallets
        WHERE token = ANY($1::text[]) ORDER BY token FOR UPDATE`,
      [[S, T]]
    );
    const w = Object.fromEntries(wallets.rows.map(row => [row.token, row]));
    const srcCoins = Number(w[S]?.coins) || 0, srcGems = Number(w[S]?.gems) || 0;
    const dstCoins = Number(w[T]?.coins) || 0, dstGems = Number(w[T]?.gems) || 0;
    const coins = Math.max(srcCoins, dstCoins), gems = Math.max(srcGems, dstGems);
    if (!w[T]) {
      await client.query(
        `INSERT INTO public.ptitbac_wallets(token,coins,gems,created_at,updated_at,history)
         VALUES($1,$2,$3,$4,$4,'[]'::jsonb)`,
        [T, coins, gems, Date.now()]
      );
    } else if (coins !== dstCoins || gems !== dstGems) {
      await client.query(
        `UPDATE public.ptitbac_wallets SET coins=$2, gems=$3, updated_at=$4 WHERE token=$1`,
        [T, coins, gems, Date.now()]
      );
    }
    await client.query(
      `INSERT INTO public.economy_transactions(user_id,wallet_token,kind,coins_delta,gems_delta,note,idempotency_key)
       VALUES($1,$2,'PROFILE_MERGE',$3,$4,$5,$6)
       ON CONFLICT(idempotency_key) DO NOTHING`,
      [target, T, coins - dstCoins, gems - dstGems, `fusion du profil ${source}`, `merge:wallet:${source}`]
    );
    summary.coins = { before: dstCoins, guest: srcCoins, after: coins };
    summary.gems = { before: dstGems, guest: srcGems, after: gems };
  });

  await step("progression", async () => {
    const rows = await client.query(
      `SELECT wallet_token, total_xp, trophies, completed_games, wins FROM public.ptitbac_progression
        WHERE wallet_token = ANY($1::text[]) ORDER BY wallet_token FOR UPDATE`,
      [[S, T]]
    );
    const p = Object.fromEntries(rows.rows.map(row => [row.wallet_token, row]));
    const num = (row, key) => Math.max(0, Number(row?.[key]) || 0);
    // Parties jouées par les deux profils : même salle et même partie.
    const overlap = await client.query(
      `SELECT COUNT(*)::int AS games,
              COUNT(*) FILTER (WHERE s.rank=1)::int AS wins,
              COALESCE(SUM(s.trophy_delta),0)::int AS trophies
         FROM public.ptitbac_progression_events s
        WHERE s.wallet_token=$1 AND s.event_key LIKE 'game-xp:%'
          AND EXISTS (
            SELECT 1 FROM public.ptitbac_progression_events d
             WHERE d.wallet_token=$2 AND (d.event_key LIKE 'game-xp:%' OR d.event_key LIKE 'merged-xp:%')
               AND split_part(d.event_key,':',2)=split_part(s.event_key,':',2)
               AND split_part(d.event_key,':',3)=split_part(s.event_key,':',3))`,
      [S, T]
    );
    const o = overlap.rows[0] || {};
    const xp = Math.max(num(p[S], "total_xp"), num(p[T], "total_xp"));
    const games = num(p[T], "completed_games") + Math.max(0, num(p[S], "completed_games") - (Number(o.games) || 0));
    const wins = num(p[T], "wins") + Math.max(0, num(p[S], "wins") - (Number(o.wins) || 0));
    const trophies = num(p[T], "trophies") + Math.max(0, num(p[S], "trophies") - (Number(o.trophies) || 0));
    await client.query(
      `INSERT INTO public.ptitbac_progression(wallet_token,total_xp,trophies,completed_games,wins,updated_at)
       VALUES($1,$2,$3,$4,$5,now())
       ON CONFLICT(wallet_token) DO UPDATE SET total_xp=EXCLUDED.total_xp, trophies=EXCLUDED.trophies,
         completed_games=EXCLUDED.completed_games, wins=EXCLUDED.wins, updated_at=now()`,
      [T, xp, trophies, games, wins]
    );
    // Historique des parties distinctes recopié sous « merged-xp: » : il sert à
    // reconnaître une partie déjà comptée lors d'une fusion ultérieure, sans
    // s'additionner à la progression des quêtes (reprise à part, au maximum).
    const copied = await client.query(
      `INSERT INTO public.ptitbac_progression_events
         (event_key,wallet_token,room_code,xp_delta,trophy_delta,before_total_xp,after_total_xp,
          before_trophies,after_trophies,before_level,after_level,rank,valid_answers,rounds,created_at)
       SELECT 'merged-xp:'||split_part(s.event_key,':',2)||':'||split_part(s.event_key,':',3)||':'||$3,
              $2, s.room_code, s.xp_delta, s.trophy_delta, s.before_total_xp, s.after_total_xp,
              s.before_trophies, s.after_trophies, s.before_level, s.after_level, s.rank, s.valid_answers, s.rounds, s.created_at
         FROM public.ptitbac_progression_events s
        WHERE s.wallet_token=$1 AND s.event_key LIKE 'game-xp:%'
          AND NOT EXISTS (
            SELECT 1 FROM public.ptitbac_progression_events d
             WHERE d.wallet_token=$2 AND (d.event_key LIKE 'game-xp:%' OR d.event_key LIKE 'merged-xp:%')
               AND split_part(d.event_key,':',2)=split_part(s.event_key,':',2)
               AND split_part(d.event_key,':',3)=split_part(s.event_key,':',3))
       ON CONFLICT(event_key) DO NOTHING`,
      [S, T, source]
    );
    const { progressionFromTotalXp } = require("./progression-service.js");
    summary.xp = { before: num(p[T], "total_xp"), guest: num(p[S], "total_xp"), after: xp, level: progressionFromTotalXp(xp).level };
    summary.stats = { games, wins, trophies, sharedGames: Number(o.games) || 0, gamesCopied: copied.rowCount || 0 };
  });

  await step("lives", async () => {
    const lives = Math.min(MAX_LIVES, Math.max(Number(src.lives) || 0, Number(dst.lives) || 0));
    await client.query(`UPDATE public.users SET lives=$2, updated_at=now() WHERE id=$1 AND lives<$2`, [target, lives]);
    await client.query(
      `INSERT INTO public.ptitbac_level_unlimited_lives(wallet_token,expires_at,updated_at)
       SELECT $2, expires_at, now() FROM public.ptitbac_level_unlimited_lives WHERE wallet_token=$1
       ON CONFLICT(wallet_token) DO UPDATE
         SET expires_at=GREATEST(public.ptitbac_level_unlimited_lives.expires_at, EXCLUDED.expires_at), updated_at=now()`,
      [S, T]
    );
    summary.lives = { before: Number(dst.lives) || 0, guest: Number(src.lives) || 0, after: Math.max(lives, Number(dst.lives) || 0) };
  });

  await step("inventory", async () => {
    const items = await client.query(
      `INSERT INTO public.ptitbac_inventory_items(wallet_token,item_type,item_id,source,acquired_at)
       SELECT $2, item_type, item_id, 'merge', acquired_at
         FROM public.ptitbac_inventory_items WHERE wallet_token=$1
       ON CONFLICT(wallet_token,item_type,item_id) DO NOTHING`,
      [S, T]
    );
    summary.itemsAdded = items.rowCount || 0;
  });

  await step("purchases", async () => {
    // Un achat par objet : un objet acheté des deux côtés ne compte qu'une fois.
    const purchases = await client.query(
      `INSERT INTO public.ptitbac_shop_purchases
         (id,wallet_token,offer_id,item_key,selected_item_key,purchased_item_keys,currency,price_paid,request_id,purchased_at)
       SELECT 'merge:'||s.id, $2, s.offer_id, s.item_key, s.selected_item_key, s.purchased_item_keys,
              s.currency, s.price_paid, 'merge:'||s.request_id, s.purchased_at
         FROM public.ptitbac_shop_purchases s
        WHERE s.wallet_token=$1
          AND NOT EXISTS (SELECT 1 FROM public.ptitbac_shop_purchases d
                           WHERE d.wallet_token=$2 AND d.item_key=s.item_key)
       ON CONFLICT DO NOTHING`,
      [S, T]
    );
    summary.purchasesAdded = purchases.rowCount || 0;
  });

  await step("friends", async () => {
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
    summary.friendsAdded = friends.rowCount || 0;
  });

  await step("quests", async () => {
    // Les quêtes du jour sont les mêmes pour tous : on réunit les jours.
    const assigned = await client.query(
      `INSERT INTO public.ptitbac_player_quests(wallet_token,rotation_key,quest_id,starts_at_ms,slot,created_at)
       SELECT $2, s.rotation_key, s.quest_id, s.starts_at_ms, s.slot, s.created_at
         FROM public.ptitbac_player_quests s WHERE s.wallet_token=$1
       ON CONFLICT DO NOTHING`,
      [S, T]
    );
    // Progression de l'invité figée au moment de la fusion, par début de quête
    // (mêmes règles que quests-service : parties gagnées, réponses, relances).
    const floors = await client.query(
      `INSERT INTO public.ptitbac_quest_progress_floors(wallet_token,starts_at_ms,source_user_id,wins,answers,rerolls)
       SELECT $2, q.start_ms, $3,
              (SELECT COUNT(*) FROM public.ptitbac_progression_events e
                WHERE e.wallet_token=$1 AND e.event_key LIKE 'game-xp:%' AND e.rank=1
                  AND e.created_at>=to_timestamp(q.start_ms::double precision/1000.0))::int,
              (SELECT COALESCE(SUM(e.valid_answers),0) FROM public.ptitbac_progression_events e
                WHERE e.wallet_token=$1 AND e.event_key LIKE 'game-xp:%'
                  AND e.created_at>=to_timestamp(q.start_ms::double precision/1000.0))::int,
              (SELECT COUNT(*) FROM public.economy_transactions x
                WHERE x.wallet_token=$1 AND x.kind IN ('CATEGORY_REROLL','LETTER_REROLL')
                  AND x.created_at>=to_timestamp(q.start_ms::double precision/1000.0))::int
         FROM (SELECT DISTINCT starts_at_ms AS start_ms FROM public.ptitbac_player_quests WHERE wallet_token=$1) q
       ON CONFLICT DO NOTHING`,
      [S, T, source]
    );
    summary.quests = { daysAdded: assigned.rowCount || 0, progressKept: floors.rowCount || 0 };
  });

  await step("rewards", async () => {
    // Une récompense réclamée d'un côté est réclamée pour le compte : jamais deux fois.
    const counts = {};
    const level = await client.query(
      `INSERT INTO public.ptitbac_level_reward_claims(wallet_token,level,reward_type,reward_result,claimed_at)
       SELECT $2, level, reward_type, reward_result, claimed_at FROM public.ptitbac_level_reward_claims WHERE wallet_token=$1
       ON CONFLICT DO NOTHING`, [S, T]);
    counts.level = level.rowCount || 0;
    const quest = await client.query(
      `INSERT INTO public.ptitbac_quest_claims(wallet_token,rotation_key,quest_id,xp_reward,claimed_at)
       SELECT $2, rotation_key, quest_id, xp_reward, claimed_at FROM public.ptitbac_quest_claims WHERE wallet_token=$1
       ON CONFLICT DO NOTHING`, [S, T]);
    counts.quests = quest.rowCount || 0;
    // Coffres de quêtes : chaque coffre reçu reste compté (numéros à la suite),
    // sinon les quêtes réunies débloqueraient un coffre déjà reçu par l'invité.
    const chest = await client.query(
      `INSERT INTO public.ptitbac_quest_chest_claims(wallet_token,cycle_no,reward_result,claimed_at)
       SELECT $2,
              (SELECT COALESCE(MAX(cycle_no),0) FROM public.ptitbac_quest_chest_claims WHERE wallet_token=$2)
                + ROW_NUMBER() OVER (ORDER BY s.cycle_no),
              s.reward_result || jsonb_build_object('mergedFrom', $3::text), s.claimed_at
         FROM public.ptitbac_quest_chest_claims s WHERE s.wallet_token=$1
       ON CONFLICT DO NOTHING`, [S, T, source]);
    counts.questChests = chest.rowCount || 0;
    const chests = await client.query(
      `INSERT INTO public.ptitbac_reward_claims(wallet_token,claim_key,chest_type,star_state,result,created_at)
       SELECT $2, claim_key, chest_type, star_state, result, created_at FROM public.ptitbac_reward_claims WHERE wallet_token=$1
       ON CONFLICT DO NOTHING`, [S, T]);
    counts.chests = chests.rowCount || 0;
    const daily = await client.query(
      `INSERT INTO public.ptitbac_shop_daily_claims(wallet_token,rotation_key,result,claimed_at)
       SELECT $2, rotation_key, result, claimed_at FROM public.ptitbac_shop_daily_claims WHERE wallet_token=$1
       ON CONFLICT DO NOTHING`, [S, T]);
    counts.shopDaily = daily.rowCount || 0;
    const inbox = await client.query(
      `INSERT INTO public.ptitbac_inbox_receipts(message_id,wallet_token,read_at,claimed_at)
       SELECT message_id, $2, read_at, claimed_at FROM public.ptitbac_inbox_receipts WHERE wallet_token=$1
       ON CONFLICT(message_id,wallet_token) DO UPDATE
         SET read_at=COALESCE(public.ptitbac_inbox_receipts.read_at, EXCLUDED.read_at),
             claimed_at=COALESCE(public.ptitbac_inbox_receipts.claimed_at, EXCLUDED.claimed_at)`, [S, T]);
    counts.inbox = inbox.rowCount || 0;
    summary.rewardClaimsCopied = counts;
  });

  return summary;
}

function createProfileMerge({ getPool, env = process.env, invalidate = () => {} } = {}) {
  async function preview({ sourceUserId, targetUserId }) {
    const db = getPool();
    if (!db) return { ok: false, error: "Base de données indisponible." };
    const [source, target] = await Promise.all([profileSummary(db, sourceUserId), profileSummary(db, targetUserId)]);
    if (!source || !target) return { ok: false, error: "Profil introuvable." };
    const xp = Math.max(source.xp, target.xp);
    const { progressionFromTotalXp } = require("./progression-service.js");
    return {
      ok: true,
      enabled: mergeEnabled(env),
      source,
      target,
      result: {
        coins: Math.max(source.coins, target.coins),
        gems: Math.max(source.gems, target.gems),
        xp,
        level: progressionFromTotalXp(xp).level,
        lives: Math.min(MAX_LIVES, Math.max(source.lives, target.lives))
      }
    };
  }

  async function merge({ sourceUserId, targetUserId }) {
    if (!mergeEnabled(env)) return { ok: false, code: "merge_disabled", error: "La fusion de profils n’est pas encore disponible." };
    const source = String(sourceUserId || ""), target = String(targetUserId || "");
    if (!/^[0-9a-f-]{36}$/i.test(source) || !/^[0-9a-f-]{36}$/i.test(target) || source === target) {
      return { ok: false, error: "Profils invalides." };
    }

    const db = getPool();
    if (!db) return { ok: false, error: "Base de données indisponible." };
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      // Verrous dans un ordre fixe : deux fusions croisées ne s'interbloquent pas.
      const locked = await client.query(
        `SELECT id, kind, wallet_token, lives, merged_into, admin_banned, deleted_at FROM public.users
          WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
        [[source, target]]
      );
      const src = locked.rows.find(row => String(row.id) === source);
      const dst = locked.rows.find(row => String(row.id) === target);
      const refuse = async (code, error) => { await client.query("ROLLBACK"); return { ok: false, code, error }; };
      if (!src || !dst) return refuse("not_found", "Profil introuvable.");
      if (src.kind !== "guest") return refuse("source_not_guest", "Seul un profil invité peut être rattaché.");
      if (dst.kind !== "account") return refuse("target_not_account", "Le profil de destination doit être un compte.");
      if (src.merged_into || dst.merged_into) return refuse("already_merged", "Ce profil a déjà été rattaché.");
      if (src.deleted_at || dst.deleted_at) return refuse("not_found", "Profil introuvable.");
      if (src.admin_banned || dst.admin_banned) return refuse("account_suspended", "Ce compte est actuellement suspendu.");
      if (!src.wallet_token || !dst.wallet_token || src.wallet_token === dst.wallet_token) return refuse("invalid_wallet", "Profils invalides.");

      const summary = await mergeData(client, { source, target, src, dst });

      await client.query(`UPDATE public.users SET merged_into=$2, updated_at=now() WHERE id=$1`, [source, target]);
      await client.query(
        `UPDATE public.ptitbac_auth_sessions SET revoked_at=COALESCE(revoked_at, now()) WHERE user_id=$1`,
        [source]
      );
      await client.query(
        `INSERT INTO public.ptitbac_profile_merges(source_user_id, target_user_id, policy, summary)
         VALUES($1, $2, $3::jsonb, $4::jsonb)`,
        [source, target, JSON.stringify(MERGE_POLICY), JSON.stringify(summary)]
      );
      await client.query(
        `INSERT INTO public.ptitbac_security_events(user_id, kind, details) VALUES($1, 'profile_merged', $2::jsonb)`,
        [target, JSON.stringify({ source, policy: MERGE_POLICY_VERSION })]
      );
      await client.query("COMMIT");
      invalidate(src.wallet_token);
      invalidate(dst.wallet_token);
      return { ok: true, summary };
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      if (error?.code === "23505" && /merges/.test(String(error.constraint || error.detail || ""))) {
        return { ok: false, code: "already_merged", error: "Ce profil a déjà été rattaché." };
      }
      if (error instanceof MergeStepError) {
        // Rien n'a été modifié : on garde la trace de la catégorie en échec.
        console.error("Fusion de profil :", error.message);
        try {
          await db.query(
            `INSERT INTO public.ptitbac_security_events(user_id, kind, details) VALUES($1, 'profile_merge_failed', $2::jsonb)`,
            [target, JSON.stringify({ source, category: error.category })]
          );
        } catch {}
        return {
          ok: false,
          code: "merge_failed",
          category: error.category,
          error: "La fusion n’a pas pu se faire. Aucune donnée n’a été modifiée."
        };
      }
      throw error;
    } finally {
      client.release();
    }
  }

  return { preview, merge };
}

module.exports = {
  MERGE_POLICY,
  MERGE_POLICY_VERSION,
  MERGE_CATEGORIES,
  mergeEnabled,
  createProfileMerge
};
