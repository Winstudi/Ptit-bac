"use strict";

// Écran « Vérification des réponses » : nouvelle présentation, même logique.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");
const partie = read("partie.js");
const screen = partie.slice(
  partie.indexOf("/* ==== validation-screen-v1.js ==== */"),
  partie.indexOf("/* ==== scoreboard-screen-v1.js ==== */")
);
const css = read("validation-screen-v2.css");

function extract(name) {
  const start = screen.search(new RegExp(`\\bfunction\\s+${name}\\s*\\(`));
  let depth = 0;
  for (let i = screen.indexOf("{", start); i < screen.length; i++) {
    if (screen[i] === "{") depth++;
    if (screen[i] === "}" && --depth === 0) return screen.slice(start, i + 1);
  }
  throw new Error(name);
}
const content = vm.runInNewContext(`${extract("content")}; content`);

test("textes de la maquette, sans aucune mention de l'IA", () => {
  assert.equal(content({ validation: { status: "checking" } }).title, "Vérification des réponses…");
  assert.equal(content({ validation: { status: "checking" } }).text, "Les réponses de tous les joueurs sont en cours de vérification.");
  assert.doesNotMatch(screen, /\bIA\b|intelligence|OpenAI|\bAI\b/);
  assert.match(screen, /<span class="lw2-mode">CLASSIQUE<\/span>/);
});

test("progression réelle du serveur, sinon barre indéterminée (jamais de faux pourcentage)", () => {
  assert.equal(content({ validation: { status: "checking", total: 24, checked: 0 } }).percent, null);
  assert.equal(content({ validation: { status: "checking" } }).percent, null);
  assert.equal(content({ validation: { status: "checking", total: 24, checked: 17 } }).percent, 70);
  assert.equal(content({ validation: { status: "checking", total: 10, checked: 99 } }).percent, 100);
  assert.equal(content({ validation: { status: "complete", total: 10, checked: 3 } }).percent, 100);
  assert.equal(content({ validation: { status: "unavailable", total: 10, checked: 4 } }).status, "paused");
  assert.match(css, /\.vs2-bar\.is-indeterminate \.vs2-fill \{/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
});

test("mécanismes conservés : phase serveur, relance de l'hôte, pas de bouton retour", () => {
  assert.match(screen, /if \(!state \|\| state\.phase !== "validation"\) return;/);
  assert.match(screen, /socket\.emit\("validation:retry", \{ code:state\.code, playerId:session\.playerId \}\);/);
  assert.match(screen, /c\.status === "paused" && !!user\?\.isHost/);
  assert.doesNotMatch(screen, /vsv1Exit|gameExitModal|lobby-exit\.png/);
  assert.match(screen, /window\.renderValidation = renderValidationV2;/);
  assert.match(screen, /<main class="vsv1-screen vs2"/, "classe attendue par app.js");
});

test("mise à jour sur place pendant la progression, pas de styles forcés", () => {
  assert.match(screen, /if \(view\.key === key && document\.querySelector\("main\.vs2"\)\) return update\(state\);/);
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ""), /!important/);
  assert.doesNotMatch(read("partie.css"), /vsv1/);
  assert.match(read("index.html"), /validation-screen-v2\.css/);
  assert.ok(JSON.parse(read("public-files.json")).includes("/validation-screen-v2.css"));
});
