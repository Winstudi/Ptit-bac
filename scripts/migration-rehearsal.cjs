#!/usr/bin/env node
"use strict";

/*
 * Répétition des migrations des lots B, C et D sur une COPIE de la base.
 *
 *   REHEARSAL_DATABASE_URL=… REHEARSAL_COPY_CONFIRMED=oui node scripts/migration-rehearsal.cjs
 *
 * Étapes : relevé avant → migrations → relevé → migrations une 2e fois →
 * relevé → comparaisons. Aucune donnée de joueur ne doit changer ; la 2e
 * exécution ne doit rien changer du tout (pas de doublon).
 *
 * Garde-fous : refuse de tourner si l'adresse est celle du service
 * (DATABASE_URL) ou si la copie n'est pas confirmée explicitement.
 */

const { execFileSync } = require("node:child_process");
const path = require("node:path");

const url = String(process.env.REHEARSAL_DATABASE_URL || "").trim();
if (!url) {
  console.error("REHEARSAL_DATABASE_URL manquant (adresse de la COPIE de la base).");
  process.exit(2);
}
if (process.env.REHEARSAL_COPY_CONFIRMED !== "oui") {
  console.error("Confirme que c'est une copie : REHEARSAL_COPY_CONFIRMED=oui.");
  process.exit(2);
}
if (url === String(process.env.DATABASE_URL || "").trim()) {
  console.error("Refusé : c'est l'adresse de la base du service (production ?).");
  process.exit(2);
}

const check = path.join(__dirname, "account-data-check.cjs");
const env = { ...process.env, CHECK_DATABASE_URL: url };
const snap = () => JSON.parse(execFileSync(process.execPath, [check, "snapshot"], { env, encoding: "utf8" }));

async function migrate() {
  // Processus séparé : db.js lit DATABASE_URL au chargement.
  execFileSync(process.execPath, ["-e", `
    const db = require(${JSON.stringify(path.join(__dirname, "..", "db.js"))});
    db.ensureDatabaseSchema().then(() => db.getPool().end()).then(() => process.exit(0), e => { console.error(e.message); process.exit(1); });
  `], { env: { ...process.env, DATABASE_URL: url }, stdio: ["ignore", "ignore", "inherit"] });
}

(async () => {
  const { compare } = require(check);
  const before = snap();
  let t = Date.now();
  await migrate();
  const first = Date.now() - t;
  const after = snap();
  t = Date.now();
  await migrate();
  const second = Date.now() - t;
  const again = snap();

  const migration = compare(before, after);
  const repeat = compare(after, again);
  console.log(`Migrations : ${first} ms, puis ${second} ms (2e exécution).`);
  for (const note of migration.notes) console.log("·", note);
  for (const problem of migration.problems) console.log("✗ migration —", problem);
  for (const problem of repeat.problems) console.log("✗ 2e exécution —", problem);
  for (const [name, value] of Object.entries(after.integrity)) console.log(`  ${name} : ${value}`);
  const ok = migration.ok && repeat.ok;
  console.log(ok
    ? "RÉPÉTITION OK : données des joueurs identiques, migrations rejouables sans doublon."
    : "RÉPÉTITION EN ÉCHEC : ne pas migrer la production.");
  process.exitCode = ok ? 0 : 1;
})().catch(error => { console.error("Erreur :", error.message); process.exitCode = 1; });
