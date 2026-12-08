"use strict";

// Écran de saisie des réponses (mode Classique) : nouvelle présentation,
// mêmes mécaniques. Vérifie les points d'accroche utilisés par app.js, les
// événements serveur, l'absence de version parallèle et de styles forcés.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");
const partie = read("partie.js");
const screen = partie.slice(
  partie.indexOf("/* ==== answer-screen-v1.js ==== */"),
  partie.indexOf("/* ==== round-intro-v1.js ==== */")
);

function extractFunction(source, name) {
  const start = source.search(new RegExp(`\\bfunction\\s+${name}\\s*\\(`));
  assert.ok(start >= 0, `${name} introuvable`);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++;
    if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`${name} non terminée`);
}

test("la nouvelle présentation suit la maquette validée", () => {
  assert.match(screen, /<h1 class="as2-title">Tes réponses !<\/h1>/);
  assert.match(screen, /Trouve un mot pour chaque catégorie qui commence par la lettre :/);
  assert.match(screen, /class="as2-letter"[^>]*>\$\{esc\(letter\)\}</);
  assert.match(screen, /<span class="lw2-mode">CLASSIQUE<\/span>/);
  assert.match(screen, /src="\/ptitbac\.logo\.png"/);
  assert.match(screen, /class="as2-wallet"/);
  assert.match(screen, /placeholder="Ta réponse…"/);
  assert.match(screen, /Valider mes réponses/);
  // Pas de barre d'étapes sur cet écran.
  assert.doesNotMatch(screen, /lw2-steps|is-current/);
});

test("les données viennent de la partie, jamais de valeurs fixes", () => {
  assert.match(screen, /String\(state\.currentLetter \|\| "\?"\)/);
  assert.match(screen, /Array\.isArray\(state\.categories\)/);
  assert.match(screen, /window\.PtitBacAvatars\.markup\(player\?\.avatar/);
  assert.match(screen, /getCoins\(\)/);
});

test("les points d'accroche d'app.js et les événements serveur sont conservés", () => {
  // app.js : écran de partie, zone qui défile, champs (pas de re-rendu pendant la frappe).
  assert.match(screen, /<main class="asv1-screen as2">/);
  assert.match(screen, /<div class="asv1-list" id="answerList">/);
  assert.match(screen, /class="answer-input asv1-input"/);
  for (const id of ["leaveGameBtn", "timerRing", "timer", "submitRound", "answerList"]) {
    assert.match(screen, new RegExp(`id="${id}"`), `#${id} manquant`);
  }
  assert.match(screen, /socket\.emit\(\s*"answer:update"/);
  assert.match(screen, /socket\.emit\(\s*"round:submit"/);
  assert.match(screen, /gameExitModal\(\s*state,\s*me\(\),\s*"asv1-exit"\s*\)/);
  // Le chrono reste calé sur l'horloge du serveur et bloque la saisie à zéro.
  assert.match(screen, /state\.roundEndsAt/);
  assert.match(screen, /serverNowMs\(\)/);
  assert.match(screen, /"\.asv1-input,\.as2-clear,#submitRound"/);
  const app = read("app.js");
  assert.match(app, /document\.querySelector\("\.asv1-input"\)\) return;/);
  assert.match(app, /input\.closest\("\.asv1-list"\)/);
});

test("le chrono s'affiche en minutes et secondes", () => {
  const context = vm.createContext({});
  vm.runInContext(`${extractFunction(screen, "formatClock")}; this.fn = formatClock;`, context);
  assert.equal(context.fn(90_000), "1:30");
  assert.equal(context.fn(60_000), "1:00");
  assert.equal(context.fn(9_200), "0:10");
  assert.equal(context.fn(400), "0:01");
  assert.equal(context.fn(0), "0:00");
  assert.equal(context.fn(-500), "0:00");
});

test("aucune version parallèle : l'ancien écran et ses retouches ont disparu", () => {
  // Un seul endroit produit l'écran (renderAnswerScreen d'app ne fait qu'aiguiller).
  assert.equal((partie.match(/class="asv1-screen/g) || []).length, 1);
  assert.equal((partie.match(/Tes réponses !/g) || []).length, 1);
  assert.doesNotMatch(screen, /asv1-hero|asv1-letter-card|asv1-round-mini|asv1-header/);
  // Le module des en-têtes ne retouche plus cet écran, seulement sa fenêtre « quitter ».
  const headers = partie.slice(partie.indexOf("/* ==== en-têtes des écrans de partie ==== */"));
  const syncAnswers = extractFunction(headers, "syncAnswers");
  assert.doesNotMatch(syncAnswers, /createElement|appendChild|asv1-screen/);
  assert.match(syncAnswers, /patchExitModal\("\.asv1-exit-modal-backdrop"\)/);
  // Les anciennes règles de l'écran sont retirées.
  for (const sheet of ["partie.css", "bandeaux.css"]) {
    const css = read(sheet).replace(/:not\([^()]*\)/g, "");
    const leftovers = (css.match(/\.asv1-[\w-]+/g) || []).filter(name => !name.startsWith(".asv1-exit-modal"));
    assert.deepEqual(leftovers, [], `${sheet} garde des règles de l'ancien écran`);
  }
  // La fenêtre « quitter » a l'apparence commune des écrans de partie.
  assert.match(read("game-exit-modal.css"), /\.ptb-exit-backdrop \{/);
});

test("la feuille de l'écran est chargée, publiée et sans !important", () => {
  const css = read("answer-screen-v2.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(css, /!important/);
  assert.match(css, /main\.as2 \.asv1-list \{[\s\S]*?overflow-y: auto;/);
  assert.match(css, /font: 600 16px/, "16 px minimum dans les champs (pas de zoom iOS)");
  assert.match(css, /main\.as2\.is-keyboard-open/);
  assert.match(read("index.html"), /\/answer-screen-v2\.css\?v=/);
  assert.match(read("frontend-assets.cjs"), /"answer-screen-v2\.css"/);
  assert.match(read("public-files.json"), /"\/answer-screen-v2\.css"/);
});
