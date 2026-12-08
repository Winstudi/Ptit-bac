"use strict";

// Écran « En attente des autres joueurs » + fenêtre « Quitter la partie ? ».
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");
const partie = read("partie.js");
const app = read("app.js");
const css = read("waiting-screen-v2.css");
const start = partie.indexOf("/* ==== waiting-screen-v1.js ==== */");
const waiting = partie.slice(start, partie.indexOf("/* ==== validation-screen-v1.js ==== */"));

test("attente : maquette (logo, titre, illustration, liste, message du bas)", () => {
  assert.match(waiting, /<main class="wsv1-screen ws2">/);
  assert.match(waiting, /ptitbac\.logo\.png/);
  assert.match(waiting, /En attente des autres joueurs/);
  assert.match(waiting, /Tous les joueurs doivent avoir validé leurs réponses…/);
  assert.match(waiting, /Réponses envoyées/);
  assert.match(waiting, /En cours…/);
  assert.match(waiting, /La partie continue automatiquement dès que tout le monde est prêt\./);
  assert.match(waiting, /class="ws2-group"/);
});

test("attente : statuts tirés de l'état serveur, mis à jour sur place", () => {
  assert.match(waiting, /const ready = !!p\.submitted;/);
  assert.match(waiting, /PtitBacAvatars\?\.markup/);
  assert.match(waiting, /esc\(p\.name/, "pseudos échappés");
  assert.match(waiting, /view\.key === key && document\.querySelector\("main\.ws2"\)/);
  assert.match(waiting, /window\.renderRoundWaiting = renderWaitingV2;/);
});

test("attente : le compte à rebours de la manche est conservé (heure serveur)", () => {
  assert.match(waiting, /roundEndsAt/);
  assert.match(waiting, /serverNowMs\(\)/);
  assert.match(waiting, /session\.timerHandle = setInterval\(tick, 100\)/);
  assert.match(waiting, /clearInterval\(session\.timerHandle\)/);
});

test("fenêtre quitter : même apparence sur tous les écrans de partie, mêmes actions", () => {
  const exitCss = read("game-exit-modal.css");
  const salons = read("salons.js");
  assert.match(waiting, /gameExitModal\(session\.state \|\| state, me\(\), "wsv1-exit"\)/);
  const modal = app.slice(app.indexOf("function gameExitModal("), app.indexOf("document.body.appendChild(overlay);", app.indexOf("function gameExitModal(")));
  for (const piece of ['data-action="cancel"', 'data-action="lobby"', 'data-action="home"', '"game:leave"', '"game:returnLobby"', "ptb-exit-backdrop", "ptb-exit-modal", "ptb-exit-actions", "ptb-exit-text"]) {
    assert.ok(modal.includes(piece), piece);
  }
  assert.match(app, /stay: "Rester dans la partie"/);
  assert.match(app, /leave: "Quitter la partie"/);
  // Écrans qui ouvrent cette fenêtre : lettre, réponses, récap, attente, résultats.
  for (const prefix of ['"pbw1"', '"asv1-exit"', '"pri-exit"', '"wsv1-exit"']) assert.ok(partie.includes(prefix), prefix);
  // Catégories : sa propre fenêtre, mêmes classes et mêmes textes.
  for (const piece of ['class="ptb-exit-backdrop" id="categoryExitBackdrop"', 'class="ptb-exit-modal"', 'class="ptb-exit-actions"', 'id="categoryExitNo" data-action="cancel"', 'id="categoryExitHome" data-action="home"', "Rester dans la partie", "Quitter la partie"]) {
    assert.ok(salons.includes(piece), piece);
  }
  assert.match(exitCss, /\.ptb-exit-modal \{[^}]*border-radius: 26px;/);
  assert.match(exitCss, /\.ptb-exit-actions \[data-action="cancel"\]/);
  assert.doesNotMatch(exitCss.replace(/\/\*[\s\S]*?\*\//g, ""), /!important/);
  for (const file of ["partie.css", "category-pick-v3.css", "ui-runtime-v1.css", "waiting-screen-v2.css"]) {
    assert.doesNotMatch(read(file), /pbw1-modal|asv1-exit-modal|pri-exit-modal|wsv1-exit-modal|cat-v2-exit/, file);
  }
  assert.match(read("index.html"), /game-exit-modal\.css/);
  assert.ok(JSON.parse(read("public-files.json")).includes("/game-exit-modal.css"));
});

test("attente : plus d'anciennes règles wsv1 ailleurs, feuille chargée", () => {
  for (const file of ["partie.css", "bandeaux.css", "avatar-system-v2.css", "avatar-system-v1.js"]) {
    assert.doesNotMatch(read(file), /wsv1/, file);
  }
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ""), /!important/);
  assert.match(read("index.html"), /waiting-screen-v2\.css/);
  assert.ok(JSON.parse(read("public-files.json")).includes("/waiting-screen-v2.css"));
  assert.match(read("frontend-assets.cjs"), /"waiting-screen-v2\.css"/);
});

test("roue : pendant la rotation, seulement « La roue tourne… »", () => {
  assert.doesNotMatch(partie, /La lettre s’affiche à l’arrêt/);
  assert.match(partie, /return `<strong>La roue tourne…<\/strong>`;/);
});
