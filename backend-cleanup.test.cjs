"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { section } = require("./source-sections.cjs");

// Lit un fichier, ou la section d’un ancien module regroupé (salons.js, partie.js…).
const source = name => section(name);

test("l’ancien admin pièces a complètement disparu", () => {
  for (const name of ["server.js","app.js"]) {
    const text = source(name);
    assert.doesNotMatch(text, /wallet:adminAdjust/);
    assert.doesNotMatch(text, /openAdminCoinAccess/);
  }
});

test("l’administration utilise l’inventaire cosmétique officiel", () => {
  const admin = source("admin-hook.js");
  assert.match(admin, /ptitbac_inventory_items/);
  assert.match(admin, /createInventoryService/);
  assert.doesNotMatch(admin, /ptitbac_player_items/);
  assert.doesNotMatch(admin, /epic_chest|mystery_box|avatar_token|future_badge/);
});

test("les anciens générateurs de codes amis ont disparu", () => {
  assert.doesNotMatch(source("friends-hook.js"), /uniqueFriendCode|codeStem|PLAYER#/);
  assert.doesNotMatch(source("server.js"), /economyFriendCode|PLAYER#/);
  assert.doesNotMatch(source("admin-hook.js"), /PLAYER#/);
});

test("les chemins d’avatar ne sont plus tronqués à 16 caractères", () => {
  // Le module amis n'accepte plus qu'un avatar de la liste officielle (aucune troncature possible).
  assert.match(source("friends-hook.js"), /PROFILE_AVATARS\.includes/);
  assert.match(source("server.js"), /avatar \|\| "🐼"\)\.slice\(0,120\)/);
});

test("la liste des conversations n’utilise plus une boucle SQL par ami", () => {
  const chat = source("chat-hook.js");
  const block = chat.match(
    /async function conversationList\(userId\) \{([\s\S]*?)\n\}\n\nasync function history/
  )?.[1] || "";
  assert.match(block, /JOIN LATERAL/);
  assert.doesNotMatch(block, /for \(const friend of friends\)/);
  assert.equal((block.match(/pool\.query\(/g) || []).length, 1);
});

test("les salons configurables utilisent uniquement 6, 8 ou 10 catégories et jusqu’à 120 secondes", () => {
  const server = source("server.js");

  // Le moteur de tirage garde sa protection générale 6–10.
  assert.match(
    server,
    /Math\.max\(6,\s*Math\.min\(10,\s*Number\(count\)\s*\|\|\s*6\)\)/
  );

  // Mais les paramètres de salon exposés/acceptés sont volontairement limités.
  assert.equal(
    (server.match(/\[6,\s*8,\s*10\]\.includes\(Number\(categoryCount\)\)/g) || []).length,
    2
  );
  assert.equal(
    (server.match(/\[30,\s*60,\s*90,\s*120\]\.includes\(Number\(duration\)\)/g) || []).length,
    2
  );
  assert.doesNotMatch(
    server,
    /\[6,\s*7,\s*8,\s*9,\s*10\]\.includes\(Number\(categoryCount\)\)/
  );
});

test("v3 : une panne IA ne laisse jamais de réponse « non vérifiée »", () => {
  const server = source("server.js");
  const fallback = server.match(
    /function completeValidationFallback\([\s\S]*?\n\}\n\nasync function runAutomaticValidation/
  )?.[0] || "";
  assert.match(fallback, /validationEngine\.resolvePendingWithoutAi\(validation\.items/);
  assert.doesNotMatch(fallback, /markPendingUnverified/);

  const automatic = server.match(
    /async function runAutomaticValidation\([\s\S]*?\n\}\n/
  )?.[0] || "";
  assert.match(automatic, /while \(pending\.length && Date\.now\(\) < deadline/);
  assert.match(automatic, /isPermanentAiFailure\(\)/);
  assert.match(automatic, /validationEngine\.resolvePendingWithoutAi\(validation\.items/);
  assert.doesNotMatch(automatic, /markPendingUnverified/);
  assert.match(automatic, /if \(validation\.status === "complete"\) return;/);

  const finalize = server.match(
    /function finalizeRound\(room\) \{([\s\S]*?)\n\}\n\nfunction endRound/
  )?.[1] || "";
  assert.match(finalize, /item\?\.status === "valid"/);
});

test("v3 : l'IA doit trancher, sans verdict « incertain »", () => {
  const engine = require("./validation-engine-v26.cjs");
  const verdict = engine.validationSchema("x").schema.properties.results.items.properties.verdict;
  assert.deepEqual(verdict.enum, ["valid", "invalid"]);
});

test("une nouvelle partie libère automatiquement l’ancien salon du même profil", () => {
  const server = source("server.js");
  const cleanup = server.match(
    /async function ptitBacReleaseRoomsBeforeNewSession\([\s\S]*?\n\}\n\nfunction hasActiveRoom/
  )?.[0] || "";

  assert.match(cleanup, /room\.phase !== "finished"/);
  assert.match(cleanup, /io\.sockets\.sockets\.get\(player\.socketId\)/);
  assert.match(cleanup, /player\.socketId = socket\.id/);
  assert.match(cleanup, /ptitBacHandleExplicitLeave/);
  assert.match(cleanup, /queueRoomPersist\(room, 0\)/);

  const quick = server.match(
    /async eligible\(socket, profile\) \{([\s\S]*?)\n  \},\n  admit/
  )?.[1] || "";
  assert.match(quick, /ptitBacReleaseRoomsBeforeNewSession/);
  assert.match(quick, /if \(!release\.ok\) throw new Error\(release\.error\)/);

  const create = server.match(
    /socket\.on\("room:create", async \(payload = \{\}, cb = \(\) => \{\}\) => \{([\s\S]*?)\n  \}\);/
  )?.[1] || "";
  assert.match(create, /ptitBacReleaseRoomsBeforeNewSession/);
  // Le pseudo et le code ami officiels remplacent ceux envoyés par le client.
  assert.match(create, /createGameRoom\(socket, await withOfficialProfile\(socket, payload\), cb\)/);

  const join = server.match(
    /socket\.on\("room:join", async \(payload = \{\}, cb = \(\) => \{\}\) => \{([\s\S]*?)\n  \}\);/
  )?.[1] || "";
  assert.match(join, /ptitBacReleaseRoomsBeforeNewSession/);
  assert.match(join, /joinGameRoom\(socket, await withOfficialProfile\(socket, payload\), cb\)/);
});


test("la source démarre directement sans patcher runtime", () => {
  const pkg = JSON.parse(source("package.json"));
  const server = source("server.js");

  assert.match(server, new RegExp(`SOURCE_RELEASE = "${pkg.version.replace(/\./g, "\\.")}-stable"`));
  assert.equal(pkg.scripts.start, "node server.js");
  assert.equal(pkg.scripts.prestart, undefined);
  assert.equal(pkg.scripts.pretest, undefined);
  assert.equal(pkg.scripts.predev, undefined);
  assert.match(server, /VALIDATION_ENGINE_VERSION = "v3\.0\.0"/);
  assert.match(server, /OPENAI_BOT_MODEL = configuredBotModel/);
});
