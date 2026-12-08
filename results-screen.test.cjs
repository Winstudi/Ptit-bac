"use strict";

// Écran « Résultats de la manche » (mode Classique) : nouvelle présentation,
// mêmes règles de score, de signalement et de passage à la manche suivante.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");
const partie = read("partie.js");
const screen = partie.slice(
  partie.indexOf("/* ==== scoreboard-screen-v1.js ==== */"),
  partie.indexOf("/* ==== final-screen-v1.js ==== */")
);
const css = read("results-screen-v2.css");

function extract(source, name) {
  const start = source.search(new RegExp(`\\bfunction\\s+${name}\\s*\\(`));
  assert.ok(start >= 0, `${name} introuvable`);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++;
    if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`${name} non terminée`);
}
const helpers = vm.runInNewContext(
  `${extract(screen, "statusOf")}\n${extract(screen, "winnerNames")}\n({ statusOf, winnerNames })`
);

test("la présentation suit la maquette validée", () => {
  assert.ok(screen.length > 2000, "section introuvable");
  assert.match(screen, /Résultats de la manche/);
  assert.match(screen, /Correction des réponses/);
  assert.match(screen, /Lettre de la manche/);
  assert.match(screen, /Signaler une correction/);
  assert.match(screen, /<span class="lw2-mode">CLASSIQUE<\/span>/);
  for (const id of ["resExit", "resPosition", "resSwipe", "resPrev", "resNext", "resReport"]) {
    assert.match(screen, new RegExp(`id="${id}"`), `#${id} manquant`);
  }
});

test("les cinq statuts gardent leur barème : seule une réponse valide rapporte un point", () => {
  for (const [status, points] of [["valid", "+1 pt"], ["empty", "0 pt"], ["unverified", "0 pt"], ["invalid", "0 pt"], ["duplicate", "0 pt"]]) {
    assert.match(screen, new RegExp(`${status}:\\s*\\{[^}]*points:"${points.replace("+", "\\+")}"`), status);
  }
  const { statusOf } = helpers;
  assert.equal(statusOf({ answer: "  ", status: "valid" }), "empty");
  assert.equal(statusOf({ answer: "Brioche", status: "valid" }), "valid");
  assert.equal(statusOf({ answer: "Brioche", status: "duplicate" }), "duplicate");
  assert.equal(statusOf({ answer: "Brioche", status: "unverified" }), "unverified");
  assert.equal(statusOf({ answer: "Brioche", status: "autre" }), "invalid");
});

test("égalités : noms des gagnants", () => {
  const { winnerNames } = helpers;
  assert.equal(winnerNames([{ name: "Ju" }]), "Ju");
  assert.equal(winnerNames([{ name: "Ju" }, { name: "Chloé" }]), "Ju & Chloé");
  assert.equal(winnerNames([{ name: "Ju" }, { name: "Chloé" }, { name: "A" }, { name: "B" }]), "Ju, Chloé +2");
  assert.equal(winnerNames([{ name: "Jean-Christophe-du-91" }]), "Jean-Christop…");
  assert.match(screen, /Personne n’a marqué/);
});

test("plus de classement intermédiaire sur cet écran", () => {
  assert.doesNotMatch(screen, /rankingOpen|resRanking|Afficher le classement|Revenir aux réponses|standings/);
  assert.doesNotMatch(css, /rs2-ranking|rs2-rank/);
  // Le classement de fin de partie reste en place.
  assert.match(partie, /\/\* ==== final-screen-v1\.js ==== \*\//);
});

test("aucun défilement vertical : écran à hauteur fixe, lignes adaptées à la place", () => {
  assert.doesNotMatch(screen, /flow-content/, "la zone qui défile des écrans de partie n'est plus utilisée");
  assert.match(css, /container:\s*rs2screen\s*\/\s*size/);
  assert.match(css, /container:\s*rs2rows\s*\/\s*size/);
  assert.match(css, /container:\s*rs2row\s*\/\s*size/);
  for (let n = 2; n <= 8; n++) assert.match(css, new RegExp(`\\.rs2-rows\\.n-${n} \\{ --cols: 2;`), `deux colonnes pour ${n} joueurs`);
  assert.match(screen, /rs2-rows n-'\+Math\.min\(players\.length,8\)/);
});

test("passage à la manche suivante et signalement inchangés", () => {
  assert.match(screen, /canAdvance=!!\(user\?\.isHost\|\|state\.mode==="quick"\)/);
  assert.match(screen, /"game:nextRound"/);
  assert.match(screen, /next\.isConnected/);
  assert.match(screen, /Résultats finaux/);
  assert.match(screen, /En attente de l’hôte pour continuer/);
  // Un seul bouton de progression, pleine largeur.
  assert.match(screen, /<div class="rs2-actions"><button type="button" id="resContinue" class="rs2-continue">'\+\(last\?'Résultats finaux':'Prochaine manche'\)\+' →<\/button><\/div>/);
  assert.match(screen, /socket\.emit\("answer:report",\{code:state\.code,playerId,roundIndex:round,category\}/);
  assert.match(screen, /gameExitModal\(state,user,"asv1-exit"\)/);
});

test("pas de version parallèle ni de styles forcés", () => {
  assert.equal((partie.match(/\/\* ==== scoreboard-screen-v1\.js ==== \*\//g) || []).length, 1);
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ""), /!important/);
  const index = read("index.html");
  assert.match(index, /results-screen-v2\.css/);
  assert.match(read("frontend-assets.cjs"), /results-screen-v2\.css/);
  assert.ok(JSON.parse(read("public-files.json")).some(f => String(f).includes("results-screen-v2.css")));
  for (const file of ["partie.css", "bandeaux.css", "design-v2.css", "avatar-system-v2.css"]) {
    assert.doesNotMatch(read(file), /\.res-(row|winner|avatar)\b/, `${file} contient encore l'ancien écran`);
  }
});
