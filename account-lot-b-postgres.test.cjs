"use strict";

/*
 * Refonte du compte, lot B — tests d'intégration sur une VRAIE base PostgreSQL
 * locale et jetable. Ignorés sans base de test dédiée.
 *
 *   PTITBAC_TEST_DATABASE_URL=postgres://…/base_jetable   (module « pg » installé)
 *   ou PTITBAC_TEST_PG_SOCKET=/tmp/…/.s.PGSQL.5432 PTITBAC_TEST_PG_DB=base_jetable
 *
 * Jamais la base de production : refus si l'URL est celle de DATABASE_URL ou sur Render.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const url = String(process.env.PTITBAC_TEST_DATABASE_URL || "").trim();
const socketPath = String(process.env.PTITBAC_TEST_PG_SOCKET || "").trim();
const enabled = (url || socketPath) && process.env.RENDER !== "true";
const skip = enabled ? false : "base PostgreSQL de test non fournie";

let db, auth, merge, identity, sessionAccess;

function setup() {
  if (url && url === String(process.env.DATABASE_URL || "").trim()) throw new Error("Base de production refusée.");
  if (!url) {
    // Module « pg » absent : client de test minimal sur socket local.
    const wire = require("./pg-wire-test-client.cjs");
    const load = Module._load;
    Module._load = function (request, ...rest) { return request === "pg" ? wire : load.call(this, request, ...rest); };
  }
  process.env.DATABASE_URL = url || "postgres://test@localhost/test-local";
  db = require("./db.js");
  auth = require("./account-auth.js").createAccountAuthService({});
  identity = require("./identity-migrations.js");
  const { createProfileMerge } = require("./identity-merge.js");
  merge = createProfileMerge({ getPool: db.getPool, env: { PTITBAC_PROFILE_MERGE: "1" } });
  sessionAccess = require("./session-access.js").createSessionAccess({ getPool: db.getPool });
}

const PW = "MotDePasse-Test-123";
const q = (sql, params) => db.getPool().query(sql, params);
const uid = () => Math.random().toString(36).slice(2, 10);

test("lot B — PostgreSQL", { skip }, async t => {
  setup();
  await db.ensureDatabaseSchema();

  await t.test("migrations : rollback puis réapplication sans perte", async () => {
    const before = await q("SELECT count(*)::int n FROM public.users");
    await identity.rollbackIdentityMigrations(db.getPool());
    const col = await q("SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='kind'");
    assert.equal(col.rowCount, 0, "colonne kind retirée par le rollback");
    await identity.runIdentityMigrations(db.getPool());
    await identity.runIdentityMigrations(db.getPool()); // idempotent
    const after = await q("SELECT count(*)::int n FROM public.users");
    assert.equal(after.rows[0].n, before.rows[0].n, "aucun joueur perdu");
  });

  await t.test("invité : joueur permanent + session d'appareil", async () => {
    const g = await auth.createGuest({ deviceLabel: "Android" });
    assert.ok(g.ok);
    assert.equal(g.account.kind, "guest");
    assert.match(g.account.walletToken, /^[a-f0-9]{48}$/);
    const r = await auth.resume({ sessionToken: g.account.sessionToken });
    assert.ok(r.ok);
    assert.equal(r.account.userId, g.account.userId);
    assert.equal(r.account.kind, "guest");
    const access = await sessionAccess.sessionIdentity?.(g.account.sessionToken);
    if (access) assert.equal(access.session_kind || access.kind, "guest");
  });

  await t.test("ancien invité : jeton échangé sans perte, une seule ligne même en parallèle", async () => {
    const wallet = "c".repeat(40) + uid().padEnd(8, "0").replace(/[^a-f0-9]/g, "a");
    await q("INSERT INTO public.ptitbac_wallets(token, coins, created_at, updated_at) VALUES($1, 777, 0, 0) ON CONFLICT DO NOTHING", [wallet]);
    const runs = await Promise.all(Array.from({ length: 5 }, () => auth.legacyGuest({ walletToken: wallet, username: "Ancien", avatar: "/a2.webp" })));
    assert.ok(runs.every(r => r.ok), JSON.stringify(runs.find(r => !r.ok)));
    assert.equal(new Set(runs.map(r => r.account.userId)).size, 1, "un seul joueur");
    assert.ok(runs.every(r => r.account.walletToken === wallet), "même portefeuille");
    const users = await q("SELECT count(*)::int n FROM public.users WHERE wallet_token=$1", [wallet]);
    assert.equal(users.rows[0].n, 1);
    const coins = await q("SELECT coins FROM public.ptitbac_wallets WHERE token=$1", [wallet]);
    assert.equal(Number(coins.rows[0].coins), 777, "pièces intactes");
  });

  await t.test("ancien jeton d'un compte : refusé (account_wallet)", async () => {
    const a = await auth.register({ email: `compte-${uid()}@example.com`, password: PW, username: "Compte" });
    const r = await auth.legacyGuest({ walletToken: a.account.walletToken });
    assert.equal(r.code, "account_wallet");
  });

  await t.test("conversion invité → compte : données intactes, double clic sans doublon", async () => {
    const g = await auth.createGuest({});
    await q("UPDATE public.ptitbac_wallets SET coins=321 WHERE token=$1", [g.account.walletToken]);
    const email = `conv-${uid()}@example.com`;
    const runs = await Promise.all([1, 2, 3].map(() => auth.upgradeGuest({ userId: g.account.userId, sessionToken: g.account.sessionToken, email, password: PW })));
    assert.equal(runs.filter(r => r.ok).length, 1, JSON.stringify(runs.map(r => r.code || "ok")));
    assert.ok(runs.filter(r => !r.ok).every(r => ["already_account", "email_taken"].includes(r.code)));
    const ok = runs.find(r => r.ok);
    assert.equal(ok.account.userId, g.account.userId, "même joueur");
    assert.equal(ok.account.walletToken, g.account.walletToken, "même portefeuille");
    assert.equal(ok.account.kind, "account");
    const coins = await q("SELECT coins FROM public.ptitbac_wallets WHERE token=$1", [g.account.walletToken]);
    assert.equal(Number(coins.rows[0].coins), 321);
    const accounts = await q("SELECT count(*)::int n FROM public.ptitbac_accounts WHERE user_id=$1", [g.account.userId]);
    assert.equal(accounts.rows[0].n, 1);
    const login = await auth.login({ email, password: PW });
    assert.ok(login.ok);
    assert.equal(login.account.userId, g.account.userId);
    assert.ok((await auth.resume({ sessionToken: g.account.sessionToken })).ok, "la session de l'appareil reste ouverte");
  });

  await t.test("conversion : e-mail déjà pris refusé, invité inchangé", async () => {
    const email = `pris-${uid()}@example.com`;
    await auth.register({ email, password: PW, username: "Premier" });
    const g = await auth.createGuest({});
    const r = await auth.upgradeGuest({ userId: g.account.userId, sessionToken: g.account.sessionToken, email, password: PW });
    assert.equal(r.code, "email_taken");
    const kind = await q("SELECT kind FROM public.users WHERE id=$1", [g.account.userId]);
    assert.equal(kind.rows[0].kind, "guest");
  });

  await t.test("conversion : session d'un autre joueur refusée", async () => {
    const g1 = await auth.createGuest({});
    const g2 = await auth.createGuest({});
    const r = await auth.upgradeGuest({ userId: g1.account.userId, sessionToken: g2.account.sessionToken, email: `x-${uid()}@example.com`, password: PW });
    assert.equal(r.code, "session_required");
  });

  await t.test("fusion : désactivée par défaut", async () => {
    const off = require("./identity-merge.js").createProfileMerge({ getPool: db.getPool, env: {} });
    assert.equal((await off.merge({ sourceUserId: "x", targetUserId: "y" })).code, "merge_disabled");
  });

  // Invité et compte avec des données des deux côtés.
  async function pair(label) {
    const g = await auth.createGuest({});
    const email = `${label}-${uid()}@example.com`;
    const a = await auth.register({ email, password: PW, username: "Cible" });
    return { g, a, email, S: g.account.walletToken, T: a.account.walletToken };
  }
  const ev = (key, wallet, rank, trophies = 0) => q(
    `INSERT INTO public.ptitbac_progression_events(event_key,wallet_token,room_code,xp_delta,trophy_delta,before_total_xp,after_total_xp,before_level,after_level,rank,valid_answers,rounds)
     VALUES($1,$2,'ROOM',10,$4,0,10,1,1,$3,3,3)`, [key, wallet, rank, trophies]);

  await t.test("fusion : maximum pièces/gemmes/XP/vies, stats sans parties en double", async () => {
    const { g, a, S, T } = await pair("max");
    await q("UPDATE public.ptitbac_wallets SET coins=500, gems=5 WHERE token=$1", [S]);
    await q("UPDATE public.ptitbac_wallets SET coins=100, gems=40 WHERE token=$1", [T]);
    await q("INSERT INTO public.ptitbac_progression(wallet_token,total_xp,trophies,completed_games,wins) VALUES($1,900,7,3,2),($2,300,4,5,1) ON CONFLICT(wallet_token) DO UPDATE SET total_xp=EXCLUDED.total_xp,trophies=EXCLUDED.trophies,completed_games=EXCLUDED.completed_games,wins=EXCLUDED.wins", [S, T]);
    await q("UPDATE public.users SET lives=CASE WHEN id=$1 THEN 5 ELSE 2 END WHERE id IN ($1,$2)", [g.account.userId, a.account.userId]);
    // Une partie jouée par les deux profils (même salle, même partie), deux par l'invité seul.
    await ev(`game-xp:AAAA:s1:p1`, S, 1, 3);
    await ev(`game-xp:AAAA:s1:p2`, T, 2, 0);
    await ev(`game-xp:BBBB:s2:p1`, S, 1, 2);
    await ev(`game-xp:CCCC:s3:p1`, S, 2, 2);

    const r = await merge.merge({ sourceUserId: g.account.userId, targetUserId: a.account.userId });
    assert.ok(r.ok, JSON.stringify(r));
    const w = await q("SELECT coins, gems FROM public.ptitbac_wallets WHERE token=$1", [T]);
    assert.equal(Number(w.rows[0].coins), 500);
    assert.equal(Number(w.rows[0].gems), 40);
    const p = (await q("SELECT * FROM public.ptitbac_progression WHERE wallet_token=$1", [T])).rows[0];
    assert.equal(Number(p.total_xp), 900, "XP la plus élevée");
    assert.equal(r.summary.xp.level, require("./progression-service.js").progressionFromTotalXp(900).level, "niveau recalculé");
    assert.equal(Number(p.completed_games), 5 + (3 - 1), "partie commune comptée une fois");
    assert.equal(Number(p.wins), 1 + (2 - 1));
    assert.equal(Number(p.trophies), 4 + (7 - 3));
    const lives = await q("SELECT lives FROM public.users WHERE id=$1", [a.account.userId]);
    assert.equal(Number(lives.rows[0].lives), 5, "vies : maximum, plafonné à 5");
    const events = await q("SELECT count(*)::int n FROM public.ptitbac_progression_events WHERE wallet_token=$1 AND event_key LIKE 'merged-xp:%'", [T]);
    assert.equal(events.rows[0].n, 2, "parties distinctes de l'invité gardées en historique");
    const own = await q("SELECT count(*)::int n FROM public.ptitbac_progression_events WHERE wallet_token=$1 AND event_key LIKE 'game-xp:%'", [T]);
    assert.equal(own.rows[0].n, 1, "l'historique recopié ne compte pas comme parties du compte pour les quêtes");
    const guestWallet = await q("SELECT coins FROM public.ptitbac_wallets WHERE token=$1", [S]);
    assert.equal(Number(guestWallet.rows[0].coins), 500, "données invité conservées");
  });

  await t.test("fusion : récompenses réclamées une seule fois, achats sans doublon", async () => {
    const { g, a, S, T } = await pair("claims");
    await q("INSERT INTO public.ptitbac_level_reward_claims(wallet_token,level,reward_type) VALUES($1,2,'coins'),($1,3,'coins'),($2,2,'coins')", [S, T]);
    await q("INSERT INTO public.ptitbac_quest_claims(wallet_token,rotation_key,quest_id,xp_reward) VALUES($1,'R1','q1',10)", [S]);
    await q("INSERT INTO public.ptitbac_quest_chest_claims(wallet_token,cycle_no) VALUES($1,1)", [S]);
    await q("INSERT INTO public.ptitbac_reward_claims(wallet_token,claim_key,chest_type,result) VALUES($1,'k1','bronze','{}'),($2,'k1','bronze','{}')", [S, T]);
    await q("INSERT INTO public.ptitbac_shop_daily_claims(wallet_token,rotation_key,result) VALUES($1,'d1','{}')", [S]);
    const p = (id, w, item) => q(`INSERT INTO public.ptitbac_shop_purchases(id,wallet_token,offer_id,item_key,currency,price_paid,request_id) VALUES($1,$2,'o',$3,'coins',10,$1)`, [id, w, item]);
    await p(`ps1-${uid()}`, S, "frame:or"); await p(`ps2-${uid()}`, S, "tag:roi"); await p(`pt1-${uid()}`, T, "frame:or");
    await q("INSERT INTO public.ptitbac_player_quests(wallet_token,rotation_key,quest_id,starts_at_ms,slot) VALUES($1,'R1','q1',1,0),($1,'R2','q2',2,0),($2,'R2','q9',2,0)", [S, T]);

    const r = await merge.merge({ sourceUserId: g.account.userId, targetUserId: a.account.userId });
    assert.ok(r.ok, JSON.stringify(r));
    const levels = await q("SELECT level FROM public.ptitbac_level_reward_claims WHERE wallet_token=$1 ORDER BY level", [T]);
    assert.deepEqual(levels.rows.map(x => Number(x.level)), [2, 3], "niveau 3 réclamé côté invité : plus réclamable");
    // Une seconde réclamation est refusée par la clé primaire, comme en jeu.
    await assert.rejects(q("INSERT INTO public.ptitbac_level_reward_claims(wallet_token,level,reward_type) VALUES($1,3,'coins')", [T]));
    for (const [table, n] of [["ptitbac_quest_claims", 1], ["ptitbac_quest_chest_claims", 1], ["ptitbac_reward_claims", 1], ["ptitbac_shop_daily_claims", 1]]) {
      const c = await q(`SELECT count(*)::int n FROM public.${table} WHERE wallet_token=$1`, [T]);
      assert.equal(c.rows[0].n, n, table);
    }
    const items = await q("SELECT item_key FROM public.ptitbac_shop_purchases WHERE wallet_token=$1 ORDER BY item_key", [T]);
    assert.deepEqual(items.rows.map(x => x.item_key), ["frame:or", "tag:roi"], "objet acheté des deux côtés : un seul achat");
    const quests = await q("SELECT rotation_key, quest_id FROM public.ptitbac_player_quests WHERE wallet_token=$1 ORDER BY rotation_key, quest_id", [T]);
    assert.deepEqual(quests.rows.map(x => x.rotation_key + ":" + x.quest_id), ["R1:q1", "R2:q2", "R2:q9"], "quêtes des deux profils réunies");
  });

  const questsService = () => require("./quests-service.js").createQuestsService({ getPool: db.getPool, ensureSchema: async () => {} });
  const reroll = (wallet, n) => q(
    `INSERT INTO public.economy_transactions(wallet_token,kind) SELECT $1,'LETTER_REROLL' FROM generate_series(1,$2::int)`, [wallet, n]);

  await t.test("quêtes : meilleure progression, quêtes terminées gardées, aucune XP en double", async () => {
    const { g, a, S, T } = await pair("quetes");
    const qs = questsService();
    await qs.status(S); await qs.status(T); // quêtes du jour attribuées aux deux profils
    // L'invité termine toutes ses quêtes et les réclame ; le compte a peu joué.
    for (let i = 0; i < 10; i++) await ev(`game-xp:Q${i}:s${uid()}:p1`, S, 1);
    await q("UPDATE public.ptitbac_progression_events SET valid_answers=20 WHERE wallet_token=$1", [S]);
    await reroll(S, 10);
    await ev(`game-xp:QT:s${uid()}:p1`, T, 1);
    const claimed = await qs.claimCompletedQuests(S);
    assert.ok(claimed.claimedQuestIds.length >= 1, "l'invité a réclamé ses quêtes");
    const before = await qs.status(T);
    const xpBefore = Number((await q("SELECT total_xp FROM public.ptitbac_progression WHERE wallet_token=$1", [S])).rows[0]?.total_xp || 0);

    assert.ok((await merge.merge({ sourceUserId: g.account.userId, targetUserId: a.account.userId })).ok);
    const after = await qs.status(T);
    const today = after.quests.filter(x => x.rotationKey === after.rotationKey);
    assert.ok(today.length >= 3);
    for (const quest of today) {
      const old = before.quests.find(x => x.id === quest.id);
      assert.ok(quest.progress >= (old?.progress || 0), `${quest.questId} jamais remise à zéro`);
      assert.equal(quest.completed, true, `${quest.questId} terminée chez l'invité, terminée sur le compte`);
      assert.equal(quest.claimed, true, `${quest.questId} réclamée chez l'invité`);
    }
    const again = await qs.claimCompletedQuests(T);
    assert.equal(again.gainedXp, 0, "aucune XP en double");
    for (const quest of today) {
      const r = await qs.claimQuest(T, quest.id);
      assert.equal(r.gainedXp, 0);
      assert.equal(r.duplicate, true);
    }
    const xpAfter = Number((await q("SELECT total_xp FROM public.ptitbac_progression WHERE wallet_token=$1", [T])).rows[0].total_xp);
    assert.equal(xpAfter, Math.max(xpBefore, 10), "XP = maximum des deux profils, rien de plus");
  });

  await t.test("quêtes : progressions non additionnées (maximum par quête)", async () => {
    const { g, a, S, T } = await pair("max-quete");
    const qs = questsService();
    await qs.status(S); await qs.status(T);
    // 1 victoire de chaque côté, dans des parties différentes.
    await ev(`game-xp:M1:s${uid()}:p1`, S, 1);
    await ev(`game-xp:M2:s${uid()}:p1`, T, 1);
    const sBefore = await qs.status(S);
    assert.ok((await merge.merge({ sourceUserId: g.account.userId, targetUserId: a.account.userId })).ok);
    const after = await qs.status(T);
    for (const quest of after.quests.filter(x => x.kind === "wins" && x.rotationKey === after.rotationKey)) {
      const src = sBefore.quests.find(x => x.id === quest.id);
      assert.equal(quest.progress, Math.max(1, src.progress), "meilleure progression, pas la somme");
    }
  });

  await t.test("coffres de quêtes : un coffre reçu par l'invité n'est pas rendu à nouveau", async () => {
    const { g, a, S, T } = await pair("coffre");
    const claim = (w, rot) => q("INSERT INTO public.ptitbac_quest_claims(wallet_token,rotation_key,quest_id,xp_reward) VALUES($1,$2,'q',10)", [w, rot]);
    for (const r of ["a1", "a2", "a3", "a4"]) await claim(S, r);
    for (const r of ["b1", "b2", "b3", "b4"]) await claim(T, r);
    await q("INSERT INTO public.ptitbac_quest_chest_claims(wallet_token,cycle_no) VALUES($1,1),($2,1)", [S, T]);
    const qs = questsService();
    assert.ok((await merge.merge({ sourceUserId: g.account.userId, targetUserId: a.account.userId })).ok);
    const chest = (await qs.status(T)).chest;
    assert.equal(chest.totalValidated, 8);
    assert.equal(chest.claimedChests, 2, "les deux coffres reçus sont comptés");
    assert.equal(chest.claimable, false, "aucun coffre de plus");
  });

  await t.test("fusion : simultanée → une seule, sessions invité fermées, jamais deux fois", async () => {
    const { g, a, S, T } = await pair("conc");
    await q("INSERT INTO public.ptitbac_inventory_items(wallet_token,item_type,item_id,source) VALUES($1,'avatar','a7','t'),($2,'avatar','a7','t'),($1,'avatar','a8','t')", [S, T]);
    const runs = await Promise.all([1, 2, 3, 4].map(() => merge.merge({ sourceUserId: g.account.userId, targetUserId: a.account.userId })));
    assert.equal(runs.filter(r => r.ok).length, 1, JSON.stringify(runs.map(r => r.code || "ok")));
    assert.ok(runs.filter(r => !r.ok).every(r => r.code === "already_merged"));
    const items = await q("SELECT count(*)::int n FROM public.ptitbac_inventory_items WHERE wallet_token=$1", [T]);
    assert.equal(items.rows[0].n, 2);
    const tx = await q("SELECT count(*)::int n FROM public.economy_transactions WHERE wallet_token=$1 AND kind='PROFILE_MERGE'", [T]);
    assert.equal(tx.rows[0].n, 1);
    assert.equal((await auth.resume({ sessionToken: g.account.sessionToken })).ok, false, "session invité fermée");
    assert.equal((await auth.legacyGuest({ walletToken: S })).ok, false, "ancien jeton invité refusé");
    assert.equal((await merge.merge({ sourceUserId: g.account.userId, targetUserId: a.account.userId })).code, "already_merged");
    // Ancien accès par jeton de portefeuille (clients non migrés) : refusé aussi.
    const access = require("./session-access.js").createSessionAccess({ getPool: db.getPool });
    const oldSocket = { data: {} };
    assert.equal(await access.authorize(oldSocket, "wallet:init", { token: S }), false, "pièces archivées de l'invité non dépensables");
    void T;
  });

  await t.test("fusion : refus compte → compte, invité → invité, profil suspendu", async () => {
    const { g, a } = await pair("refus");
    const b = await auth.register({ email: `b-${uid()}@example.com`, password: PW, username: "Autre" });
    const g2 = await auth.createGuest({});
    assert.equal((await merge.merge({ sourceUserId: b.account.userId, targetUserId: a.account.userId })).code, "source_not_guest");
    assert.equal((await merge.merge({ sourceUserId: g.account.userId, targetUserId: g2.account.userId })).code, "target_not_account");
    await q("UPDATE public.users SET admin_banned=true WHERE id=$1", [a.account.userId]);
    assert.equal((await merge.merge({ sourceUserId: g.account.userId, targetUserId: a.account.userId })).code, "account_suspended");
  });

  await t.test("fusion : échec d'une catégorie → rien n'est modifié, catégorie signalée", async () => {
    const { g, a, S, T } = await pair("echec");
    await q("UPDATE public.ptitbac_wallets SET coins=900 WHERE token=$1", [S]);
    await q("UPDATE public.ptitbac_wallets SET coins=10 WHERE token=$1", [T]);
    // Panne simulée sur les récompenses (table renommée le temps du test).
    await q("ALTER TABLE public.ptitbac_shop_daily_claims RENAME TO ptitbac_shop_daily_claims_tmp");
    let r;
    try { r = await merge.merge({ sourceUserId: g.account.userId, targetUserId: a.account.userId }); }
    finally { await q("ALTER TABLE public.ptitbac_shop_daily_claims_tmp RENAME TO ptitbac_shop_daily_claims"); }
    assert.equal(r.code, "merge_failed");
    assert.equal(r.category, "rewards");
    const w = await q("SELECT coins FROM public.ptitbac_wallets WHERE token=$1", [T]);
    assert.equal(Number(w.rows[0].coins), 10, "pièces du compte inchangées");
    const u = await q("SELECT merged_into FROM public.users WHERE id=$1", [g.account.userId]);
    assert.equal(u.rows[0].merged_into, null);
    assert.ok((await auth.resume({ sessionToken: g.account.sessionToken })).ok, "invité toujours utilisable");
    // Après réparation, la fusion fonctionne.
    assert.ok((await merge.merge({ sourceUserId: g.account.userId, targetUserId: a.account.userId })).ok);
  });

  await t.test("fusion via le socket : deux authentifications, confirmation, ticket unique", async () => {
    const installAccountAuth = require("./auth-hook.js");
    const io = { handlers: {}, on(e, h) { this.handlers[e] = h; } };
    installAccountAuth(io, { getPool: db.getPool, env: { PTITBAC_PROFILE_MERGE: "1" } });
    const socket = { id: "sock1", data: {}, handshake: { headers: {} }, handlers: {}, on(e, h) { this.handlers[e] = h; }, emit() {} };
    io.handlers.connection(socket);
    const call = (e, p) => new Promise(res => socket.handlers[e](p, res));
    const { a, email, S, T } = await pair("socket");
    const g = await call("auth:guest", {});
    assert.ok(g.ok, JSON.stringify(g));
    await q("UPDATE public.ptitbac_wallets SET gems=77 WHERE token=$1", [g.account.walletToken]);
    assert.equal((await call("auth:mergeConfirm", { ticket: "x", confirm: true })).code, "confirmation_required");
    assert.equal((await call("auth:mergePreview", { email, password: "mauvais-mdp" })).ok, false, "mot de passe du compte exigé");
    const preview = await call("auth:mergePreview", { email, password: PW });
    assert.ok(preview.ok, JSON.stringify(preview));
    assert.equal(preview.result.gems, 77);
    assert.equal((await call("auth:mergeConfirm", { ticket: preview.ticket })).code, "confirmation_required", "confirmation explicite exigée");
    const [first, second] = await Promise.all([
      call("auth:mergeConfirm", { ticket: preview.ticket, confirm: true }),
      call("auth:mergeConfirm", { ticket: preview.ticket, confirm: true })
    ]);
    assert.equal([first, second].filter(r => r.ok).length, 1, "double clic : une seule fusion");
    const ok = first.ok ? first : second;
    assert.equal(ok.account.userId, a.account.userId, "appareil connecté au compte");
    assert.equal(ok.account.kind, "account");
    const gems = await q("SELECT gems FROM public.ptitbac_wallets WHERE token=$1", [T]);
    assert.equal(Number(gems.rows[0].gems), 77);
    void S;
  });

  await t.test("sessions : au plus 10 actives par joueur", async () => {
    const email = `multi-${uid()}@example.com`;
    const a = await auth.register({ email, password: PW, username: "Multi" });
    for (let i = 0; i < 12; i++) await auth.login({ email, password: PW });
    const n = await q("SELECT count(*)::int n FROM public.ptitbac_auth_sessions WHERE user_id=$1 AND revoked_at IS NULL", [a.account.userId]);
    assert.ok(n.rows[0].n <= 10, String(n.rows[0].n));
  });

  await db.getPool().end?.();
});
