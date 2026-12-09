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
const fullPolicy = { coins: "keep_target", gems: "keep_target", xp: "keep_target", lives: "keep_target", stats: "keep_target", quests: "keep_target", rewards: "keep_target" };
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

  await t.test("fusion : désactivée par défaut, règles obligatoires", async () => {
    const off = require("./identity-merge.js").createProfileMerge({ getPool: db.getPool, env: {} });
    assert.equal((await off.merge({ sourceUserId: "x", targetUserId: "y", policy: fullPolicy })).code, "merge_disabled");
    assert.equal((await merge.merge({ sourceUserId: "x", targetUserId: "y", policy: { coins: "keep_target" } })).code, "policy_required");
    assert.equal((await merge.merge({ sourceUserId: "x", targetUserId: "y", policy: { ...fullPolicy, coins: "sum" } })).code, "policy_required");
  });

  await t.test("fusion keep_target : pas de duplication, une seule fois, sessions fermées", async () => {
    const g = await auth.createGuest({});
    const a = await auth.register({ email: `cible-${uid()}@example.com`, password: PW, username: "Cible" });
    await q("UPDATE public.ptitbac_wallets SET coins=500, gems=40 WHERE token=$1", [g.account.walletToken]);
    await q("UPDATE public.ptitbac_wallets SET coins=100, gems=5 WHERE token=$1", [a.account.walletToken]);
    const item = ["avatar", "a7"];
    await q("INSERT INTO public.ptitbac_inventory_items(wallet_token,item_type,item_id,source) VALUES($1,$2,$3,'test'),($4,$2,$3,'test'),($1,$2,'a8','test')",
      [g.account.walletToken, ...item, a.account.walletToken]);

    const runs = await Promise.all([1, 2, 3].map(() => merge.merge({ sourceUserId: g.account.userId, targetUserId: a.account.userId, policy: fullPolicy })));
    assert.equal(runs.filter(r => r.ok).length, 1, JSON.stringify(runs.map(r => r.code || "ok")));
    const done = runs.find(r => r.ok);
    assert.equal(done.summary.itemsAdded, 1, "objet déjà possédé non dupliqué");

    const wallets = await q("SELECT token, coins, gems FROM public.ptitbac_wallets WHERE token = ANY($1::text[])", [[g.account.walletToken, a.account.walletToken]]);
    const byToken = Object.fromEntries(wallets.rows.map(r => [r.token, r]));
    assert.equal(Number(byToken[a.account.walletToken].coins), 100, "pièces du compte inchangées");
    assert.equal(Number(byToken[a.account.walletToken].gems), 5);
    assert.equal(Number(byToken[g.account.walletToken].coins), 500, "pièces invité archivées, pas supprimées");

    const items = await q("SELECT count(*)::int n FROM public.ptitbac_inventory_items WHERE wallet_token=$1", [a.account.walletToken]);
    assert.equal(items.rows[0].n, 2);
    assert.equal((await auth.resume({ sessionToken: g.account.sessionToken })).ok, false, "session invité fermée");
    assert.equal((await auth.legacyGuest({ walletToken: g.account.walletToken })).ok, false, "ancien jeton invité refusé");
    const again = await merge.merge({ sourceUserId: g.account.userId, targetUserId: a.account.userId, policy: fullPolicy });
    assert.equal(again.code, "already_merged");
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
