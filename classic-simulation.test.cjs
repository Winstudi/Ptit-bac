"use strict";

/*
 * Simulation de parties Classiques sur le vrai serveur (audit bêta) :
 * salons privés 2 à 6 joueurs (humains, bots, mixte), parties publiques,
 * réponses rapides / tardives / absentes, doubles appuis, départs,
 * coupures et reconnexions, revanches successives.
 *
 * Invariants vérifiés : aucune partie bloquée, transitions d'écran valides,
 * réponses conservées, score = somme des manches, joueurs synchronisés,
 * aucune exception serveur ; sans base de données, une recherche publique
 * est fermée proprement au lieu de rester bloquée (régression).
 *
 * Le simulateur (classic-simulation-runner.cjs) remplace l'horloge et les
 * timers : il tourne dans un processus séparé, sur une copie temporaire du
 * serveur (le serveur écrit ses fichiers de cache à côté de son code).
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = __dirname;

function serverCopy() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ptitbac-sim-"));
  for (const name of fs.readdirSync(root)) {
    if (name === ".git" || name === "node_modules") continue;
    if (/^(wallets|rooms|validation-[\w-]+)\.json$/.test(name)) continue;
    fs.cpSync(path.join(root, name), path.join(dir, name), { recursive: true });
  }
  const modules = path.join(root, "node_modules");
  if (fs.existsSync(modules)) fs.symlinkSync(modules, path.join(dir, "node_modules"), "dir");
  return dir;
}

test("simulation Classique : parties privées et publiques sans blocage ni incohérence", () => {
  const dir = serverCopy();
  try {
    const totals = { games: 0, finished: 0, rounds: 0, newRooms: 0, cancelledQuick: 0 };
    const issues = [];
    for (const seed of [3, 11]) {
      const run = spawnSync(process.execPath, [path.join(root, "classic-simulation-runner.cjs"), dir, String(seed), "1"], {
        encoding: "utf8",
        timeout: 240_000
      });
      assert.equal(run.status, 0, run.stderr || run.stdout);
      const line = run.stdout.trim().split("\n").filter(Boolean).pop();
      const result = JSON.parse(line);
      totals.games += result.games;
      for (const key of ["finished", "rounds", "newRooms", "cancelledQuick"]) totals[key] += Number(result.stats[key]) || 0;
      // Pas de fuite : une fois les salons fermés, seuls les intervalles de fond restent.
      assert.ok(result.stats.leftoverTimeouts <= 10, `${result.stats.leftoverTimeouts} timeouts restants après les parties`);
      assert.ok(result.stats.leftoverIntervals <= 8, `${result.stats.leftoverIntervals} intervalles restants après les parties`);
      for (const item of result.issues) issues.push(`${item.issue} ×${item.count} (ex. ${item.example})`);
    }
    // Le simulateur joue vraiment : parties terminées, manches, revanches.
    assert.ok(totals.games >= 90, `${totals.games} scénarios`);
    assert.ok(totals.finished >= 30, `${totals.finished} parties terminées`);
    assert.ok(totals.rounds >= 60, `${totals.rounds} manches`);
    assert.ok(totals.newRooms >= 10, `${totals.newRooms} revanches / nouvelles salles`);
    assert.ok(totals.cancelledQuick >= 1, "recherches publiques fermées proprement sans base de données");
    assert.deepEqual(issues, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
