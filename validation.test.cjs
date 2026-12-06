"use strict";

/*
 * Correction automatique des réponses : moteur (validation-engine-v26.cjs),
 * cache (validation-cache-v25.cjs) et réglages réellement présents dans
 * server.js. Remplace les anciens tests des scripts apply-validation-v23 à v27
 * (déjà appliqués puis supprimés du dépôt).
 */

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const engine = require("./validation-engine-v26.cjs");
const cache = require("./validation-cache-v25.cjs");

const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");

test("le budget Structured Output est renforcé", () => {
  assert.equal(engine.outputTokenBudget(1, false), 900);
  assert.ok(engine.outputTokenBudget(12, false) >= 1700);
  assert.ok(engine.outputTokenBudget(12, true) > engine.outputTokenBudget(12, false));
  assert.ok(engine.outputTokenBudget(100, true) <= 5200);
});

test("le fallback ne touche que les réponses encore pending", () => {
  const items = [
    { id:"a", category:"Animal", status:"valid", aiConfidence:96 },
    { id:"b", category:"Animal", status:"pending", aiConfidence:62 },
    { id:"c", category:"Animal", status:"invalid", aiConfidence:94 }
  ];

  const changed = engine.markPendingUnverified(items, {
    code:"validation_timeout",
    source:"fallback",
    resetConfidence:true
  });

  assert.equal(changed, 1);
  assert.equal(items[0].status, "valid");
  assert.equal(items[0].aiConfidence, 96);
  assert.equal(items[1].status, "unverified");
  assert.equal(items[1].reason, "validation_timeout");
  assert.equal(items[1].aiConfidence, 0);
  assert.equal(items[2].status, "invalid");
});

test("une ambiguïté finale conserve la confiance obtenue", () => {
  const items = [{ status:"pending", aiConfidence:74, primaryDecision:{ verdict:"uncertain" } }];
  engine.markPendingUnverified(items, {
    code:"review_unresolved",
    source:"ai_review",
    resetConfidence:false
  });
  assert.equal(items[0].status, "unverified");
  assert.equal(items[0].aiConfidence, 74);
  assert.equal("primaryDecision" in items[0], false);
});

test("seuils stricts par type", () => {
  assert.deepEqual(engine.decisionThresholds("subjective"), { valid:76, invalid:78 });
  assert.deepEqual(engine.decisionThresholds("factual"), { valid:82, invalid:80 });
  assert.deepEqual(engine.decisionThresholds("lexical"), { valid:88, invalid:82 });
});

test("schéma compact sans explication libre", () => {
  const item = engine.validationSchema("x").schema.properties.results.items;
  assert.equal("explanation" in item.properties, false);
  assert.deepEqual(item.required, ["id","verdict","confidence","reason_code","canonical_answer","correction"]);
});

test("concurrence bornée à trois", async () => {
  let active = 0;
  let maxActive = 0;
  const values = await engine.mapWithConcurrency([1,2,3,4,5,6], 3, async value => {
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setTimeout(resolve, 15));
    active--;
    return value * 2;
  });
  assert.deepEqual(values, [2,4,6,8,10,12]);
  assert.equal(maxActive, 3);
});

function payload(version, status = "valid", updatedAt = Date.now()) {
  return {
    engineVersion: version,
    status,
    reason: "recognized",
    correction: "",
    canonicalAnswer: "",
    confidence: 96,
    explanation: "",
    updatedAt
  };
}

test("le cache RAM se comporte comme un LRU borné", () => {
  const map = new Map();
  // Le helper impose un minimum de 100 entrées : on remplit donc 101 clés.
  for (let i = 0; i < 100; i++) {
    cache.put(map, `k${i}`, payload("v2.5.0", "valid", i + 1), 100);
  }
  assert.equal(map.size, 100);
  assert.ok(cache.touch(map, "k0"));
  cache.put(map, "k100", payload("v2.5.0", "valid", 101), 100);
  assert.equal(map.size, 100);
  assert.equal(map.has("k0"), true);
  assert.equal(map.has("k1"), false);
});

test("le trim mémoire borne aussi les écritures directes du serveur", () => {
  const map = new Map();
  for (let i = 0; i < 130; i++) map.set(`d${i}`, payload("v2.5.0", "valid", i + 1));
  cache.trim(map, 100);
  assert.equal(map.size, 100);
  assert.equal(map.has("d0"), false);
  assert.equal(map.has("d129"), true);
});

test("une ligne PostgreSQL d'une autre version n'est jamais réutilisée", () => {
  const row = {
    cache_key: "x",
    engine_version: "v2.4.0",
    payload: payload("v2.4.0"),
    updated_at: 1
  };
  assert.equal(cache.fromDatabaseRow(row, "v2.5.0"), null);
  assert.equal(cache.fromDatabaseRow(row, "v2.4.0")?.status, "valid");
});

test("l'upsert PostgreSQL reste paramétré et ne concatène pas les réponses", () => {
  const query = cache.buildUpsertQuery([
    ["v2.5.0|mot|bonjour", payload("v2.5.0")],
    ["v2.5.0|animal|chat", payload("v2.5.0", "invalid")]
  ]);
  assert.equal(query.count, 2);
  assert.equal(query.values.length, 8);
  assert.match(query.text, /ON CONFLICT\(cache_key\)/);
  assert.doesNotMatch(query.text, /bonjour|animal|chat/);
});

test("la migration du cache de validation est centralisée et idempotente", () => {
  const migrations = read("db-migrations.js");
  assert.match(migrations, /CREATE TABLE IF NOT EXISTS public\.ptitbac_validation_cache/);
  assert.match(migrations, /CREATE INDEX IF NOT EXISTS ptitbac_validation_cache_engine_updated_idx/);
});

test("le serveur utilise le moteur v3 (verdict tranché, correction souple)", () => {
  const server = read("server.js");
  assert.match(server, /require\("\.\/validation-engine-v26\.cjs"\)/);
  assert.match(server, /require\("\.\/validation-cache-v25\.cjs"\)/);
  assert.match(server, /VALIDATION_ENGINE_VERSION = "v3\.0\.0"/);
  assert.match(server, /DEFAULT_VALIDATION_MODEL = "gpt-5\.6-luna"/);
  assert.match(server, /Tu dois TRANCHER/);
  assert.match(server, /En cas de doute réel sur une réponse plausible, accepte-la/);
  assert.match(server, /AUTO_VALIDATION_HARD_LIMIT_MS\) \|\| 30000/);
  assert.doesNotMatch(server, /neutralCategories\.has\(category\)/);
});

test("sans avis de l'IA : bénéfice du doute pour un vrai mot, refus du charabia", () => {
  const items = [
    { status:"pending", answer:"Lion" },
    { status:"pending", answer:"Schtroumpf" },
    { status:"pending", answer:"qsdfgh" },
    { status:"pending", answer:"zzzz" },
    { status:"valid", answer:"Chat", reason:"recognized" }
  ];
  assert.equal(engine.resolvePendingWithoutAi(items), 4);
  assert.deepEqual(items.map(item => item.status), ["valid", "valid", "invalid", "invalid", "valid"]);
  assert.equal(items[0].reason, "benefit_of_doubt");
  assert.equal(items[4].reason, "recognized");
  assert.ok(items.every(item => item.status !== "unverified" && item.status !== "pending"));
});

test("deux avis concordants suffisent à valider une réponse évidente", () => {
  const combine = engine.combineDecisions;
  // Avant 1.49.1 : 78 % puis 75 % finissait « non vérifiée ».
  assert.equal(combine({ type:"factual", primary:{ verdict:"valid", confidence:78 }, review:{ verdict:"valid", confidence:75 } }), "valid");
  assert.equal(combine({ type:"factual", primary:{ verdict:"invalid", confidence:70 }, review:{ verdict:"invalid", confidence:65 } }), "invalid");
  assert.equal(combine({ type:"factual", review:{ verdict:"valid", confidence:82 } }), "valid");
});

test("un refus très net de la première passe bloque une validation isolée", () => {
  const combine = engine.combineDecisions;
  assert.equal(combine({ type:"factual", primary:{ verdict:"invalid", confidence:92 }, review:{ verdict:"valid", confidence:84 } }), "uncertain");
  assert.equal(combine({ type:"subjective", primary:{ verdict:"invalid", confidence:92 }, review:{ verdict:"valid", confidence:84 } }), "valid");
});

test("si la seconde passe échoue, une première passe nette tranche", () => {
  const combine = engine.combineDecisions;
  assert.equal(combine({ type:"factual", primary:{ verdict:"valid", confidence:76 } }), "valid");
  assert.equal(combine({ type:"factual", primary:{ verdict:"valid", confidence:60 } }), "uncertain");
  assert.equal(combine({ type:"lexical", primary:{ verdict:"valid", confidence:76 } }), "uncertain");
  assert.equal(combine({}), "uncertain");
  assert.equal(combine({ type:"factual", primary:{ verdict:"uncertain", confidence:99 }, review:{ verdict:"uncertain", confidence:99 } }), "uncertain");
});

test("le lexique valide instantanément les réponses courantes, jamais les inventées", () => {
  const { lexiconDecision } = require("./answer-lexicon.cjs");
  for (const [category, answer] of [
    ["Animal", "Éléphants"], ["Animal", "chevaux"], ["Lieu", "Côte d’Ivoire"], ["Couleur", "bleu-marine"],
    ["Prénom", "KILLIAN"], ["Mythes", "zeus"], ["Métier", "boulangère"], ["Animal marin", "Dauphin"]
  ]) {
    assert.equal(lexiconDecision(category, answer)?.status, "valid", `${category} / ${answer}`);
  }
  for (const [category, answer] of [
    ["Animal", "Atest"], ["Couleur", "Lion"], ["Prénom", "Table"], ["Objet", "Lion"], ["Animal", ""]
  ]) {
    assert.equal(lexiconDecision(category, answer), null, `${category} / ${answer}`);
  }
});

test("le serveur consulte le lexique avant l'IA et tolère l'échec d'un lot", () => {
  const server = read("server.js");
  assert.match(server, /require\("\.\/answer-lexicon\.cjs"\)/);
  const automatic = server.slice(server.indexOf("async function runAutomaticValidation"));
  assert.ok(automatic.indexOf("lexiconDecision(") < automatic.indexOf("validateInBatches("));
  assert.match(server, /return \{ results, failedIds \};/);
});
