"use strict";

// Outils de mise en production des lots B, C, D (sans base de données).
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { compare } = require("./scripts/account-data-check.cjs");

test("contrôle des données : une migration pure ne change aucune valeur", () => {
  const before = { metrics: { users: 3, coins_total: 90, hash_wallets: "a", users_guest: "absent" }, integrity: {} };
  const same = { metrics: { users: 3, coins_total: 90, hash_wallets: "a", users_guest: 2 }, integrity: { solde_negatif: 0 } };
  assert.equal(compare(before, same).ok, true);
  assert.equal(compare(before, { ...same, metrics: { ...same.metrics, hash_wallets: "b" } }).ok, false, "un solde modifié est détecté");
  assert.equal(compare(before, { ...same, integrity: { compte_marque_invite: 1 } }).ok, false, "incohérence détectée");
});

test("contrôle en service : l'activité est tolérée, une perte de joueurs non", () => {
  const before = { metrics: { users: 3, coins_total: 90 }, integrity: {} };
  assert.equal(compare(before, { metrics: { users: 4, coins_total: 70 }, integrity: {} }, { live: true }).ok, true);
  assert.equal(compare(before, { metrics: { users: 2, coins_total: 90 }, integrity: {} }, { live: true }).ok, false);
});

test("répétition des migrations : refusée sans copie confirmée ou sur la base du service", () => {
  const script = path.join(__dirname, "scripts", "migration-rehearsal.cjs");
  const run = env => spawnSync(process.execPath, [script], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });
  assert.equal(run({}).status, 2);
  assert.equal(run({ REHEARSAL_DATABASE_URL: "postgres://copie" }).status, 2, "copie non confirmée");
  assert.equal(run({ REHEARSAL_DATABASE_URL: "postgres://prod", DATABASE_URL: "postgres://prod", REHEARSAL_COPY_CONFIRMED: "oui" }).status, 2, "base du service refusée");
});

test("fonctions C et D fermées par défaut", () => {
  const mailer = require("./identity/mailer.js");
  const { purgeEnabled } = require("./identity/account-data.js");
  const { mergeEnabled } = require("./identity-merge.js");
  assert.equal(mailer.mailerStatus({}).enabled, false);
  assert.equal(mailer.mailerStatus({ PTITBAC_MAIL_MODE: "dev-outbox", RENDER: "true" }).enabled, false);
  assert.equal(mailer.mailerStatus({ PTITBAC_MAIL_MODE: "provider", PTITBAC_MAIL_PROVIDER: "brevo" }).enabled, false);
  assert.equal(purgeEnabled({}), false);
  assert.equal(mergeEnabled({}), false);
});

test("répétition Render : lecture seule sur la source, jamais de DATABASE_URL", () => {
  const { READ_ONLY_SQL } = require("./scripts/render-rehearsal.cjs");
  for (const sql of ["SELECT 1", "  show transaction_read_only", "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY", "ROLLBACK TO SAVEPOINT m"]) {
    assert.ok(READ_ONLY_SQL.test(sql), sql);
  }
  for (const sql of ["UPDATE users SET x=1", "INSERT INTO t VALUES(1)", "DELETE FROM t", "ALTER TABLE t ADD c int", "WITH x AS (DELETE FROM t) SELECT 1", "CREATE TABLE t()", "SET default_transaction_read_only=off"]) {
    assert.equal(READ_ONLY_SQL.test(sql), false, sql);
  }
  const script = path.join(__dirname, "scripts", "render-rehearsal.cjs");
  const run = env => spawnSync(process.execPath, [script], { env: { PATH: process.env.PATH, ...env }, encoding: "utf8" });
  const withDb = run({ REHEARSAL_SOURCE_URL: "postgres://source", REHEARSAL_COPY_CONFIRMED: "oui", DATABASE_URL: "postgres://prod" });
  assert.match(withDb.stdout, /DATABASE_URL/);
  assert.notEqual(withDb.status, 0);
  assert.notEqual(run({ REHEARSAL_SOURCE_URL: "postgres://source" }).status, 0, "confirmation exigée");
});
