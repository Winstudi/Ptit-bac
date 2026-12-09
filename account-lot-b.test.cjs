"use strict";

// Refonte du compte, lot B : contrôles sans base (les tests sur base réelle sont
// dans account-lot-b-postgres.test.cjs).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");

test("fusion : désactivée sans le drapeau, règles économiques exigées", async () => {
  const { createProfileMerge, policyProblems, ECONOMIC_CATEGORIES, mergeEnabled } = require("./identity-merge.js");
  assert.equal(mergeEnabled({}), false);
  assert.equal(mergeEnabled({ PTITBAC_PROFILE_MERGE: "1" }), true);
  assert.deepEqual(policyProblems({}).length, ECONOMIC_CATEGORIES.length);
  const merge = createProfileMerge({ getPool: () => { throw new Error("pas de base"); }, env: {} });
  assert.equal((await merge.merge({ sourceUserId: "a", targetUserId: "b", policy: {} })).code, "merge_disabled");
});

test("fusion : aucun événement socket exposé tant que les règles ne sont pas décidées", () => {
  for (const file of ["server.js", "auth-hook.js"]) {
    assert.doesNotMatch(read(file), /auth:merge|profile:merge/);
  }
});

test("événements invité limités en débit", () => {
  const source = read("socket-security.js");
  for (const event of ["auth:guest", "auth:legacyGuest", "auth:upgrade"]) {
    assert.match(source, new RegExp(`"${event}"`), event);
  }
});

test("conversion réservée à une session invité, ancien jeton refusé si déjà lié", () => {
  const source = read("auth-hook.js");
  assert.match(source, /auth:upgrade[\s\S]{0,600}sessionKind/);
  assert.match(source, /auth:legacyGuest/);
});

test("client : nouvel invité via session serveur, ancien invité échangé sans effacer son jeton", () => {
  const source = read("account-v1.js");
  assert.match(source, /emitAck\("auth:guest"/);
  assert.match(source, /emitAck\("auth:legacyGuest"/);
  assert.match(source, /emitAck\("auth:upgrade"/);
  assert.match(source, /Me connecter quand même/);
  assert.match(source, /Revenir à mon profil invité/);
  const exchange = source.slice(source.indexOf("async function exchangeLegacyGuest"), source.indexOf("async function handleBackToGuest"));
  assert.doesNotMatch(exchange, /removeItem\("petitbac_walletToken"\)/);
});

test("diagnostic temporaire d'adresse IP retiré", () => {
  assert.doesNotMatch(read("server.js"), /ip-check/);
});

test("migrations d'identité appelées au démarrage et réversibles", () => {
  assert.match(read("db-migrations.js"), /runIdentityMigrations/);
  const { runIdentityMigrations, rollbackIdentityMigrations } = require("./identity-migrations.js");
  assert.equal(typeof runIdentityMigrations, "function");
  assert.equal(typeof rollbackIdentityMigrations, "function");
});
