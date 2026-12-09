#!/usr/bin/env node
"use strict";

/*
 * Contrôle des données des joueurs avant / après une migration.
 * LECTURE SEULE : toutes les requêtes passent dans une transaction
 * « READ ONLY » ; le script ne peut rien modifier.
 *
 * Usage :
 *   CHECK_DATABASE_URL=… node scripts/account-data-check.cjs snapshot > avant.json
 *   CHECK_DATABASE_URL=… node scripts/account-data-check.cjs snapshot > apres.json
 *   node scripts/account-data-check.cjs compare avant.json apres.json
 *   (base en service, joueurs actifs : ajouter --en-service)
 *
 * Sur Render (onglet Shell du service), la base du service peut être lue avec
 * --use-service-database (DATABASE_URL du service), toujours en lecture seule.
 * Le script n'affiche jamais l'adresse de la base, ni e-mail, ni jeton :
 * seulement des nombres, des sommes et des empreintes.
 */

const fs = require("node:fs");
const path = require("node:path");

const METRICS = [
  // [nom, requête renvoyant une seule valeur]
  ["users", "SELECT COUNT(*) FROM public.users"],
  ["users_guest", "SELECT COUNT(*) FROM public.users WHERE kind='guest'"],
  ["users_account_kind", "SELECT COUNT(*) FROM public.users WHERE kind='account'"],
  ["users_merged", "SELECT COUNT(*) FROM public.users WHERE merged_into IS NOT NULL"],
  ["users_deleted", "SELECT COUNT(*) FROM public.users WHERE deleted_at IS NOT NULL"],
  ["users_deletion_scheduled", "SELECT COUNT(*) FROM public.users WHERE deletion_scheduled_for IS NOT NULL AND deleted_at IS NULL"],
  ["accounts", "SELECT COUNT(*) FROM public.ptitbac_accounts"],
  ["sessions_total", "SELECT COUNT(*) FROM public.ptitbac_auth_sessions"],
  ["sessions_active", "SELECT COUNT(*) FROM public.ptitbac_auth_sessions WHERE revoked_at IS NULL AND expires_at > now()"],
  ["wallets", "SELECT COUNT(*) FROM public.ptitbac_wallets"],
  ["coins_total", "SELECT COALESCE(SUM(coins),0) FROM public.ptitbac_wallets"],
  ["gems_total", "SELECT COALESCE(SUM(gems),0) FROM public.ptitbac_wallets"],
  ["lives_total", "SELECT COALESCE(SUM(lives),0) FROM public.users"],
  ["progression_rows", "SELECT COUNT(*) FROM public.ptitbac_progression"],
  ["xp_total", "SELECT COALESCE(SUM(total_xp),0) FROM public.ptitbac_progression"],
  ["games_total", "SELECT COALESCE(SUM(completed_games),0) FROM public.ptitbac_progression"],
  ["wins_total", "SELECT COALESCE(SUM(wins),0) FROM public.ptitbac_progression"],
  ["trophies_total", "SELECT COALESCE(SUM(trophies),0) FROM public.ptitbac_progression"],
  ["progression_events", "SELECT COUNT(*) FROM public.ptitbac_progression_events"],
  ["inventory_items", "SELECT COUNT(*) FROM public.ptitbac_inventory_items"],
  ["shop_purchases", "SELECT COUNT(*) FROM public.ptitbac_shop_purchases"],
  ["friendships", "SELECT COUNT(*) FROM public.friendships"],
  ["friend_requests", "SELECT COUNT(*) FROM public.friend_requests"],
  ["messages", "SELECT COUNT(*) FROM public.ptitbac_messages"],
  ["level_reward_claims", "SELECT COUNT(*) FROM public.ptitbac_level_reward_claims"],
  ["quest_claims", "SELECT COUNT(*) FROM public.ptitbac_quest_claims"],
  ["quest_chest_claims", "SELECT COUNT(*) FROM public.ptitbac_quest_chest_claims"],
  ["reward_claims", "SELECT COUNT(*) FROM public.ptitbac_reward_claims"],
  ["economy_transactions", "SELECT COUNT(*) FROM public.economy_transactions"],
  // Empreintes : changent si la moindre valeur d'un joueur change.
  ["hash_wallets", "SELECT md5(COALESCE(string_agg(token||':'||coins||':'||gems, ',' ORDER BY token),'')) FROM public.ptitbac_wallets"],
  ["hash_progression", "SELECT md5(COALESCE(string_agg(wallet_token||':'||total_xp||':'||trophies||':'||completed_games||':'||wins, ',' ORDER BY wallet_token),'')) FROM public.ptitbac_progression"],
  ["hash_users", "SELECT md5(COALESCE(string_agg(id::text||':'||COALESCE(wallet_token,'')||':'||friend_code||':'||username||':'||lives, ',' ORDER BY id),'')) FROM public.users"],
  ["hash_accounts", "SELECT md5(COALESCE(string_agg(user_id::text||':'||email_normalized||':'||password_hash, ',' ORDER BY user_id),'')) FROM public.ptitbac_accounts"],
  ["hash_inventory", "SELECT md5(COALESCE(string_agg(wallet_token||':'||item_type||':'||item_id, ',' ORDER BY wallet_token,item_type,item_id),'')) FROM public.ptitbac_inventory_items"],
  ["hash_purchases", "SELECT md5(COALESCE(string_agg(id||':'||wallet_token||':'||item_key, ',' ORDER BY id),'')) FROM public.ptitbac_shop_purchases"],
  ["hash_friendships", "SELECT md5(COALESCE(string_agg(user_id::text||':'||friend_id::text, ',' ORDER BY user_id,friend_id),'')) FROM public.friendships"],
  ["hash_sessions", "SELECT md5(COALESCE(string_agg(token_hash||':'||COALESCE(revoked_at::text,''), ',' ORDER BY token_hash),'')) FROM public.ptitbac_auth_sessions"]
];

// Contrôles de cohérence : chaque valeur doit être 0.
const INTEGRITY = [
  ["wallet_token_en_double", "SELECT COUNT(*) FROM (SELECT wallet_token FROM public.users WHERE wallet_token IS NOT NULL GROUP BY 1 HAVING COUNT(*)>1) d"],
  ["email_en_double", "SELECT COUNT(*) FROM (SELECT email_normalized FROM public.ptitbac_accounts GROUP BY 1 HAVING COUNT(*)>1) d"],
  ["compte_sans_joueur", "SELECT COUNT(*) FROM public.ptitbac_accounts a LEFT JOIN public.users u ON u.id=a.user_id WHERE u.id IS NULL"],
  ["compte_sans_portefeuille", "SELECT COUNT(*) FROM public.ptitbac_accounts a JOIN public.users u ON u.id=a.user_id LEFT JOIN public.ptitbac_wallets w ON w.token=u.wallet_token WHERE w.token IS NULL"],
  ["solde_negatif", "SELECT COUNT(*) FROM public.ptitbac_wallets WHERE coins<0 OR gems<0"],
  ["compte_marque_invite", "SELECT COUNT(*) FROM public.users u WHERE u.kind<>'account' AND EXISTS (SELECT 1 FROM public.ptitbac_accounts a WHERE a.user_id=u.id)"],
  ["session_sans_joueur", "SELECT COUNT(*) FROM public.ptitbac_auth_sessions WHERE user_id IS NULL"],
  ["session_active_profil_retire", "SELECT COUNT(*) FROM public.ptitbac_auth_sessions s JOIN public.users u ON u.id=s.user_id WHERE s.revoked_at IS NULL AND s.expires_at>now() AND (u.merged_into IS NOT NULL OR u.deleted_at IS NOT NULL)"],
  ["fusion_en_double", "SELECT COUNT(*) FROM (SELECT source_user_id FROM public.ptitbac_profile_merges GROUP BY 1 HAVING COUNT(*)>1) d"],
  ["ami_soi_meme", "SELECT COUNT(*) FROM public.friendships WHERE user_id=friend_id"]
];

async function scalar(client, sql) {
  await client.query("SAVEPOINT m");
  try {
    const result = await client.query(sql);
    await client.query("RELEASE SAVEPOINT m");
    const value = Object.values(result.rows[0] || {})[0];
    return value === null || value === undefined ? null : (/^\d+$/.test(String(value)) ? Number(value) : String(value));
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT m");
    // Table ou colonne absente (base pas encore migrée) : « absent ».
    if (["42P01", "42703"].includes(error.code)) return "absent";
    throw error;
  }
}

/** Relevé sur une connexion déjà dans une transaction (lecture seule). */
async function collect(client) {
  const metrics = {}, integrity = {};
  for (const [name, sql] of METRICS) metrics[name] = await scalar(client, sql);
  for (const [name, sql] of INTEGRITY) integrity[name] = await scalar(client, sql);
  return { takenAt: new Date().toISOString(), metrics, integrity };
}

async function snapshot() {
  const url = process.argv.includes("--use-service-database")
    ? String(process.env.DATABASE_URL || "")
    : String(process.env.CHECK_DATABASE_URL || "");
  if (!url) throw new Error("Indique la base à lire : CHECK_DATABASE_URL (ou --use-service-database sur Render).");
  process.env.DATABASE_URL = url;
  const db = require(path.join(__dirname, "..", "db.js"));
  const client = await db.getPool().connect();
  try {
    await client.query("BEGIN READ ONLY");
    const result = await collect(client);
    await client.query("ROLLBACK");
    return result;
  } finally {
    client.release();
    await db.getPool().end?.();
  }
}

/**
 * Compare deux relevés. Une migration pure ne doit changer AUCUNE valeur
 * (les colonnes ajoutées passent seulement de « absent » à une valeur).
 */
// En production, les joueurs continuent de jouer entre deux relevés : en mode
// « --en-service », seules comptent la cohérence et les tables qui ne doivent
// jamais diminuer.
const NEVER_SHRINK = new Set(["users", "accounts", "wallets", "progression_rows", "inventory_items", "shop_purchases",
  "level_reward_claims", "quest_claims", "quest_chest_claims", "reward_claims", "economy_transactions", "progression_events"]);

function compare(before, after, { live = false } = {}) {
  const problems = [], notes = [];
  for (const [name, value] of Object.entries(before.metrics || {})) {
    const next = after.metrics?.[name];
    if (value === "absent" && next !== "absent") { notes.push(`${name} : nouveau (${next})`); continue; }
    if (live) {
      if (NEVER_SHRINK.has(name) && typeof value === "number" && typeof next === "number" && next < value) {
        problems.push(`${name} a diminué : ${value} → ${next}`);
      } else if (value !== next) {
        notes.push(`${name} : ${value} → ${next} (activité des joueurs)`);
      }
      continue;
    }
    if (value !== next) problems.push(`${name} : ${value} → ${next}`);
  }
  for (const [name, value] of Object.entries(after.integrity || {})) {
    if (value !== 0 && value !== "absent") problems.push(`cohérence ${name} : ${value}`);
  }
  return { ok: problems.length === 0, problems, notes };
}

async function main() {
  const [command, a, b] = process.argv.slice(2).filter(arg => !arg.startsWith("--"));
  if (command === "snapshot") {
    process.stdout.write(JSON.stringify(await snapshot(), null, 2) + "\n");
  } else if (command === "compare") {
    const result = compare(JSON.parse(fs.readFileSync(a, "utf8")), JSON.parse(fs.readFileSync(b, "utf8")),
      { live: process.argv.includes("--en-service") });
    for (const note of result.notes) console.log("·", note);
    for (const problem of result.problems) console.log("✗", problem);
    console.log(result.ok ? "OK : aucune donnée de joueur modifiée, cohérence vérifiée." : "ÉCART : vérifier avant de continuer.");
    process.exitCode = result.ok ? 0 : 1;
  } else {
    console.log("Usage : snapshot | compare avant.json apres.json");
    process.exitCode = 2;
  }
}

if (require.main === module) main().catch(error => { console.error("Erreur :", error.message); process.exitCode = 1; });
module.exports = { snapshot, collect, compare, METRICS, INTEGRITY };
