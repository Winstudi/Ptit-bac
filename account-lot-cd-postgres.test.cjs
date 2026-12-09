"use strict";

/*
 * Lots C et D — tests d'intégration sur une base PostgreSQL LOCALE et jetable
 * (mêmes variables que account-lot-b-postgres.test.cjs). Ignorés sans base de test.
 * Les suppressions ne sont testées que sur cette base.
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");

const url = String(process.env.PTITBAC_TEST_DATABASE_URL || "").trim();
const socketPath = String(process.env.PTITBAC_TEST_PG_SOCKET || "").trim();
const enabled = (url || socketPath) && process.env.RENDER !== "true";
const skip = enabled ? false : "base PostgreSQL de test non fournie";

const PW = "MotDePasse-Test-123";
const NEW_PW = "Nouveau-Mdp-456";
const DEV_ENV = Object.freeze({ PTITBAC_MAIL_MODE: "dev-outbox", NODE_ENV: "test", PTITBAC_PUBLIC_URL: "https://exemple.test" });
const uid = () => Math.random().toString(36).slice(2, 10);

let db, auth, mailer, flows, flowsOff, data;

function setup() {
  if (url && url === String(process.env.DATABASE_URL || "").trim()) throw new Error("Base de production refusée.");
  if (!url) {
    const wire = require("./pg-wire-test-client.cjs");
    const load = Module._load;
    Module._load = function (request, ...rest) { return request === "pg" ? wire : load.call(this, request, ...rest); };
  }
  process.env.DATABASE_URL = url || "postgres://test@localhost/test-local";
  db = require("./db.js");
  auth = require("./account-auth.js").createAccountAuthService({});
  mailer = require("./identity/mailer.js");
  const { createAccountEmailFlows } = require("./identity/email-flows.js");
  // Envoi synchrone en test pour lire la boîte locale juste après.
  const send = message => mailer.sendMail(message, DEV_ENV);
  flows = createAccountEmailFlows({ getPool: db.getPool, env: DEV_ENV, send });
  flowsOff = createAccountEmailFlows({ getPool: db.getPool, env: {} });
  data = require("./identity/account-data.js").createAccountData({ getPool: db.getPool, env: {} });
}

const q = (sql, params) => db.getPool().query(sql, params);
const tokenFrom = mail => decodeURIComponent(/jeton=([a-f0-9]+)/.exec(mail.link)[1]);
const outboxFor = to => mailer.devOutbox(DEV_ENV).filter(m => m.to === to);
const settle = () => new Promise(resolve => setTimeout(resolve, 60));

async function account(label) {
  const email = `${label}-${uid()}@example.com`;
  const r = await auth.register({ email, password: PW, username: "Testeur" });
  assert.ok(r.ok, JSON.stringify(r));
  return { email, ...r.account };
}

test("lots C et D — PostgreSQL", { skip }, async t => {
  setup();
  await db.ensureDatabaseSchema();

  await t.test("C · sans fournisseur : fonctions d'envoi indisponibles, jamais « envoyé »", async () => {
    const a = await account("off");
    for (const result of [
      await flowsOff.requestVerification({ userId: a.userId }),
      await flowsOff.forgotPassword({ email: a.email }),
      await flowsOff.requestEmailChange({ userId: a.userId, password: PW, newEmail: "x@example.com" })
    ]) {
      assert.equal(result.code, "email_unavailable");
      assert.doesNotMatch(JSON.stringify(result), /envoy/i);
    }
    assert.equal(mailer.mailerStatus({ PTITBAC_MAIL_MODE: "dev-outbox", RENDER: "true" }).enabled, false, "boîte locale refusée sur Render");
    assert.equal(mailer.mailerStatus({ PTITBAC_MAIL_MODE: "dev-outbox", NODE_ENV: "production" }).enabled, false);
    assert.equal(mailer.mailerStatus({ PTITBAC_MAIL_MODE: "provider", PTITBAC_MAIL_PROVIDER: "brevo" }).enabled, false, "aucun fournisseur branché");
  });

  await t.test("C · vérification : lien unique, délai entre deux demandes", async () => {
    const a = await account("verif");
    const sent = await flows.requestVerification({ userId: a.userId });
    assert.ok(sent.ok && sent.sent, JSON.stringify(sent));
    const mail = outboxFor(a.email).pop();
    assert.match(mail.link, /^https:\/\/exemple\.test\/#compte=verifier&jeton=[a-f0-9]{64}$/, "jeton après # (jamais envoyé au serveur)");
    assert.equal((await flows.requestVerification({ userId: a.userId })).code, "too_many_requests");
    const token = tokenFrom(mail);
    const stored = await q("SELECT count(*)::int n FROM public.ptitbac_email_tokens WHERE token_hash=$1", [token]);
    assert.equal(stored.rows[0].n, 0, "jeton en clair jamais stocké");
    const [v1, v2] = await Promise.all([flows.verifyEmail({ token }), flows.verifyEmail({ token })]);
    assert.equal([v1, v2].filter(r => r.ok).length, 1, "lien utilisable une seule fois");
    const row = await q("SELECT email_verified_at FROM public.ptitbac_accounts WHERE user_id=$1", [a.userId]);
    assert.ok(row.rows[0].email_verified_at);
    assert.equal((await flows.verifyEmail({ token: "z".repeat(64) })).code, "invalid_token");
  });

  await t.test("C · mot de passe oublié : même réponse avec ou sans compte, limite par adresse", async () => {
    const a = await account("oubli");
    mailer.clearDevOutbox();
    const known = await flows.forgotPassword({ email: a.email.toUpperCase() });
    const unknown = await flows.forgotPassword({ email: `personne-${uid()}@example.com` });
    assert.deepEqual(known, unknown, "aucune différence visible");
    await settle();
    assert.equal(mailer.devOutbox(DEV_ENV).length, 1, "un seul e-mail : celui du compte existant");
    const other = `limite-${uid()}@example.com`;
    for (let i = 0; i < 3; i++) assert.ok((await flows.forgotPassword({ email: other })).ok);
    assert.equal((await flows.forgotPassword({ email: other })).code, "too_many_requests", "même limite pour toute adresse");
  });

  await t.test("C · réinitialisation : toutes les sessions fermées, lien à usage unique", async () => {
    const a = await account("reset");
    const second = await auth.login({ email: a.email, password: PW });
    mailer.clearDevOutbox();
    await flows.forgotPassword({ email: a.email });
    await settle();
    const token = tokenFrom(outboxFor(a.email).pop());
    assert.match((await flows.resetPassword({ token, password: "court" })).error, /caract/);
    const [r1, r2] = await Promise.all([
      flows.resetPassword({ token, password: NEW_PW }),
      flows.resetPassword({ token, password: "Autre-Mdp-789" })
    ]);
    assert.equal([r1, r2].filter(r => r.ok).length, 1, "une seule réinitialisation");
    assert.equal((await auth.resume({ sessionToken: a.sessionToken })).ok, false, "session 1 fermée");
    assert.equal((await auth.resume({ sessionToken: second.account.sessionToken })).ok, false, "session 2 fermée");
    assert.equal((await auth.login({ email: a.email, password: PW })).ok, false, "ancien mot de passe refusé");
    const winner = r1.ok ? NEW_PW : "Autre-Mdp-789";
    assert.ok((await auth.login({ email: a.email, password: winner })).ok);
    // Lien expiré.
    await flows.forgotPassword({ email: a.email }).catch(() => {});
    await q("UPDATE public.ptitbac_email_tokens SET created_at=now()-interval '2 hours' WHERE user_id=$1", [a.userId]);
    mailer.clearDevOutbox();
    await flows.forgotPassword({ email: a.email });
    await settle();
    const late = outboxFor(a.email).pop();
    if (late) {
      await q("UPDATE public.ptitbac_email_tokens SET expires_at=now()-interval '1 second' WHERE user_id=$1 AND used_at IS NULL", [a.userId]);
      assert.equal((await flows.resetPassword({ token: tokenFrom(late), password: NEW_PW })).code, "invalid_token", "lien expiré refusé");
    }
  });

  await t.test("C · changement de mot de passe : autres appareils déconnectés, celui-ci gardé", async () => {
    const a = await account("chg");
    const other = await auth.login({ email: a.email, password: PW });
    assert.equal((await flowsOff.changePassword({ userId: a.userId, sessionToken: a.sessionToken, currentPassword: "faux-mdp-123", newPassword: NEW_PW })).code, "wrong_password");
    const r = await flowsOff.changePassword({ userId: a.userId, sessionToken: a.sessionToken, currentPassword: PW, newPassword: NEW_PW });
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(r.otherSessionsClosed, 1);
    assert.ok((await auth.resume({ sessionToken: a.sessionToken })).ok, "appareil courant connecté");
    assert.equal((await auth.resume({ sessionToken: other.account.sessionToken })).ok, false);
    assert.ok((await auth.login({ email: a.email, password: NEW_PW })).ok);
  });

  await t.test("C · changement d'adresse : adresse prise → même réponse sans envoi ; sinon confirmation", async () => {
    const a = await account("mail");
    const b = await account("prise");
    mailer.clearDevOutbox();
    assert.equal((await flows.requestEmailChange({ userId: a.userId, password: "faux-mdp-123", newEmail: "x@example.com" })).code, "wrong_password");
    const taken = await flows.requestEmailChange({ userId: a.userId, password: PW, newEmail: b.email });
    await settle();
    assert.equal(mailer.devOutbox(DEV_ENV).length, 0, "aucun e-mail vers une adresse déjà utilisée");
    await q("UPDATE public.ptitbac_email_tokens SET created_at=now()-interval '2 minutes' WHERE user_id=$1", [a.userId]);
    const fresh = `nouvelle-${uid()}@example.com`;
    const free = await flows.requestEmailChange({ userId: a.userId, password: PW, newEmail: fresh });
    assert.equal(taken.message, free.message, "réponses identiques");
    await settle();
    const token = tokenFrom(outboxFor(fresh).pop());
    const done = await flows.confirmEmailChange({ token });
    assert.ok(done.ok, JSON.stringify(done));
    await settle();
    assert.equal(outboxFor(a.email).filter(m => m.template === "email_changed").length, 1, "ancienne adresse prévenue");
    assert.ok((await auth.login({ email: fresh, password: PW })).ok);
    assert.equal((await auth.login({ email: a.email, password: PW })).ok, false);
    assert.equal((await flows.confirmEmailChange({ token })).code, "invalid_token");
  });

  await t.test("D · appareils : liste, révocation d'un appareil, des autres, jamais d'un autre joueur", async () => {
    const a = await account("dev");
    const b2 = await auth.login({ email: a.email, password: PW, deviceLabel: "iPhone · Safari" });
    await auth.login({ email: a.email, password: PW, deviceLabel: "Android · Chrome" });
    const list = await data.listDevices({ userId: a.userId, sessionToken: a.sessionToken });
    assert.equal(list.devices.length, 3);
    assert.equal(list.devices[0].current, true);
    assert.ok(list.devices.every(d => d.lastSeenAt));
    assert.doesNotMatch(JSON.stringify(list), /token_hash|[a-f0-9]{64}/);
    const intruder = await account("intrus");
    const target = list.devices.find(d => !d.current);
    assert.equal((await data.revokeSession({ userId: intruder.userId, sessionId: target.id, sessionToken: intruder.sessionToken })).ok, false, "session d'un autre joueur");
    assert.equal((await data.revokeSession({ userId: a.userId, sessionId: list.devices[0].id, sessionToken: a.sessionToken })).ok, false, "pas l'appareil courant");
    assert.ok((await data.revokeSession({ userId: a.userId, sessionId: target.id, sessionToken: a.sessionToken })).ok);
    const others = await data.revokeOtherSessions({ userId: a.userId, sessionToken: a.sessionToken });
    assert.equal(others.closed, 1);
    assert.ok((await auth.resume({ sessionToken: a.sessionToken })).ok);
    assert.equal((await auth.resume({ sessionToken: b2.account.sessionToken })).ok, false);
  });

  await t.test("D · export : données du joueur, aucun secret", async () => {
    const a = await account("export");
    const r = await data.exportData({ userId: a.userId });
    assert.ok(r.ok);
    assert.equal(r.data.account.email, a.email);
    assert.equal(r.data.profile.friendCode, a.friendCode);
    const json = JSON.stringify(r.data);
    assert.doesNotMatch(json, /password|token_hash|session_token|wallet_token/i);
    assert.ok(!json.includes(a.sessionToken) && !json.includes(a.walletToken));
  });

  await t.test("D · suppression : délai de grâce, annulation, puis effacement anonymisé", async () => {
    const a = await account("suppr");
    const friend = await account("ami");
    await q("INSERT INTO public.friendships(user_id,friend_id) VALUES($1,$2),($2,$1)", [a.userId, friend.userId]);
    await q("INSERT INTO public.ptitbac_messages(sender_id,receiver_id,content) VALUES($1,$2,'salut'),($2,$1,'coucou')", [a.userId, friend.userId]);
    await q("INSERT INTO public.economy_transactions(user_id,wallet_token,kind,coins_delta) VALUES($1,$2,'TEST',5)", [a.userId, a.walletToken]);
    const other = await auth.login({ email: a.email, password: PW });
    assert.equal((await data.requestDeletion({ userId: a.userId, sessionToken: a.sessionToken, password: "faux-mdp-123", kind: "account" })).code, "wrong_password");
    const req = await data.requestDeletion({ userId: a.userId, sessionToken: a.sessionToken, password: PW, kind: "account" });
    assert.ok(req.ok);
    const days = (new Date(req.scheduledFor) - Date.now()) / 86400000;
    assert.ok(days > 29.9 && days <= 30, String(days));
    assert.equal((await auth.resume({ sessionToken: other.account.sessionToken })).ok, false, "autres appareils déconnectés");
    const resumed = await auth.resume({ sessionToken: a.sessionToken });
    assert.ok(resumed.ok && resumed.account.deletionScheduledFor, "le joueur voit la suppression programmée");
    assert.equal((await data.executeDueDeletions({})).ok, false, "confirmation obligatoire");
    assert.equal((await data.executeDueDeletions({ confirm: true })).deleted, 0, "rien avant l'échéance");
    assert.ok((await data.cancelDeletion({ userId: a.userId })).cancelled);
    await data.requestDeletion({ userId: a.userId, sessionToken: a.sessionToken, password: PW, kind: "account" });
    await q("UPDATE public.users SET deletion_scheduled_for=now()-interval '1 minute' WHERE id=$1", [a.userId]);
    const run = await data.executeDueDeletions({ confirm: true });
    assert.ok(run.deleted >= 1);
    const u = (await q("SELECT username, friend_code, deleted_at FROM public.users WHERE id=$1", [a.userId])).rows[0];
    assert.equal(u.username, "Joueur supprimé");
    assert.ok(u.deleted_at);
    assert.notEqual(u.friend_code, a.friendCode);
    for (const [sql, label] of [
      ["SELECT count(*)::int n FROM public.ptitbac_accounts WHERE user_id=$1", "compte (e-mail, mot de passe)"],
      ["SELECT count(*)::int n FROM public.ptitbac_auth_sessions WHERE user_id=$1", "sessions"],
      ["SELECT count(*)::int n FROM public.friendships WHERE user_id=$1", "sa liste d'amis"]
    ]) assert.equal((await q(sql, [a.userId])).rows[0].n, 0, label);
    // La conversation reste pour l'autre joueur, l'expéditeur est anonyme.
    const conv = await q(
      `SELECT m.content, u.username FROM public.ptitbac_messages m JOIN public.users u ON u.id=m.sender_id
        WHERE m.sender_id=$1 AND m.receiver_id=$2`, [a.userId, friend.userId]);
    assert.equal(conv.rowCount, 1, "message conservé pour l'autre joueur");
    assert.equal(conv.rows[0].username, "Joueur supprimé");
    const kept2 = await q("SELECT count(*)::int n FROM public.friendships WHERE user_id=$1 AND friend_id=$2", [friend.userId, a.userId]);
    assert.equal(kept2.rows[0].n, 1, "l'autre joueur garde la conversation dans sa liste");
    const exported = await data.exportData({ userId: a.userId });
    assert.equal(exported.ok, false, "plus aucune donnée exportable pour le profil supprimé");
    const kept = await q("SELECT count(*)::int n FROM public.economy_transactions WHERE user_id=$1", [a.userId]);
    assert.equal(kept.rows[0].n, 1, "historique économique conservé (anonyme)");
    assert.equal((await auth.login({ email: a.email, password: PW })).ok, false);
    assert.equal((await auth.resume({ sessionToken: a.sessionToken })).ok, false);
    assert.equal((await auth.legacyGuest({ walletToken: a.walletToken })).ok, false, "ancien jeton refusé");
    assert.equal((await auth.register({ email: a.email, password: PW, username: "Retour" })).ok, true, "l'adresse est libérée");
  });

  await t.test("D · invités inactifs : avertissement, retour pendant la grâce = conservé", async () => {
    const back = await auth.createGuest({});
    const gone = await auth.createGuest({});
    await q("UPDATE public.users SET last_active_at=now()-interval '400 days', last_seen=now()-interval '400 days' WHERE id IN ($1,$2)", [back.account.userId, gone.account.userId]);
    const marked = await data.markInactiveGuests();
    assert.ok(marked.marked >= 2);
    const resumed = await auth.resume({ sessionToken: back.account.sessionToken });
    assert.ok(resumed.ok && resumed.account.keptAfterInactivity, "le joueur est prévenu que son profil est conservé");
    await q("UPDATE public.users SET inactive_marked_at=now()-interval '31 days' WHERE id=$1", [gone.account.userId]);
    await q("UPDATE public.users SET last_active_at=now()-interval '400 days' WHERE id=$1", [gone.account.userId]);
    assert.equal((await data.purgeInactiveGuests({})).ok, false, "confirmation obligatoire");
    await data.purgeInactiveGuests({ confirm: true });
    const rows = await q("SELECT id, deleted_at FROM public.users WHERE id IN ($1,$2)", [back.account.userId, gone.account.userId]);
    const byId = Object.fromEntries(rows.rows.map(r => [String(r.id), r.deleted_at]));
    assert.equal(byId[back.account.userId], null, "revenu : conservé");
    assert.ok(byId[gone.account.userId], "toujours inactif après la grâce : supprimé");
  });

  await t.test("D · conservation : vieilles sessions et liens nettoyés, maintenance désactivée par défaut", async () => {
    const a = await account("retention");
    await q("UPDATE public.ptitbac_auth_sessions SET revoked_at=now()-interval '100 days' WHERE user_id=$1", [a.userId]);
    const r = await data.applyRetention();
    assert.ok(r.sessions >= 1);
    assert.equal((await data.runMaintenance()).code, "disabled");
  });

  await t.test("C/D · via le socket : sessions exigées, invité sans e-mail", async () => {
    const installAccountAuth = require("./auth-hook.js");
    const io = { handlers: {}, on(e, h) { this.handlers[e] = h; } };
    installAccountAuth(io, { getPool: db.getPool, env: {} });
    const io2 = { handlers: {}, on(e, h) { this.handlers[e] = h; } };
    installAccountAuth(io2, { getPool: db.getPool, env: { PTITBAC_ACCOUNT_PURGE: "1" } });
    const socket = { id: "s-cd", data: {}, handshake: { headers: {} }, handlers: {}, on(e, h) { this.handlers[e] = h; }, emit() {} };
    io.handlers.connection(socket);
    const call = (e, p) => new Promise(res => socket.handlers[e](p, res));
    assert.equal((await call("auth:devices", {})).code, "session_required");
    assert.equal((await call("auth:passwordChange", {})).code, "session_required");
    const g = await call("auth:guest", {});
    assert.ok(g.ok);
    assert.equal((await call("auth:passwordChange", { currentPassword: "a", newPassword: "b" })).code, "session_required", "invité : pas de mot de passe");
    assert.equal((await call("auth:devices", {})).devices.length, 1, "invité : ses appareils");
    assert.equal((await call("auth:deleteRequest", { confirm: true })).code, "deletion_unavailable", "suppression fermée tant que la tâche n'est pas active");
    // Même joueur, serveur avec la tâche de suppression active.
    const socket2 = { id: "s-cd2", data: { ...socket.data }, handshake: { headers: {} }, handlers: {}, on(e, h) { this.handlers[e] = h; }, emit() {} };
    io2.handlers.connection(socket2);
    const call2 = (e, p) => new Promise(res => socket2.handlers[e](p, res));
    assert.equal((await call2("auth:deleteRequest", {})).code, "confirmation_required");
    assert.ok((await call2("auth:deleteRequest", { confirm: true })).ok, "invité : suppression sans mot de passe");
    assert.ok((await call2("auth:deleteCancel", {})).ok);
    assert.equal((await call2("auth:features", {})).deletion, true);
    const exported = await call("auth:exportData", {});
    assert.ok(exported.ok && exported.data.profile.kind === "guest");
    const features = await call("auth:features", {});
    assert.deepEqual([features.merge, features.email, features.deletion], [false, false, false]);
  });

  await db.getPool().end?.();
});
