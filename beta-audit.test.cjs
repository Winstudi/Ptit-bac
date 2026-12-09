"use strict";

// Régressions de l'audit avant bêta (Classique et Bombe).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");
const server = read("server.js");
const bombe = read("bombe.js");
const app = read("app.js");

function block(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, startMarker);
  return source.slice(start, source.indexOf(endMarker, start));
}

test("Classique public : un lancement refusé renvoie false (salon fermé, plus de recherche bloquée)", () => {
  const startGame = block(server, "async function startGame(", "function uniqueRoomPlayerName(");
  // socket.emit renvoie true : « return socket.emit(...) » faisait croire à un lancement réussi.
  assert.doesNotMatch(startGame, /return socket\.emit\(/);
  assert.ok((startGame.match(/return refuseStart\(socket, /g) || []).length >= 6);
  const ctx = { emitted: [] };
  vm.runInNewContext(block(server, "function refuseStart(", "async function startGame(") + ";this.refuseStart = refuseStart;", ctx);
  const socket = { emit: (...args) => { ctx.emitted.push(args); return true; } };
  assert.equal(ctx.refuseStart(socket, "Service momentanément indisponible."), false);
  assert.deepEqual(ctx.emitted, [["toast", "Service momentanément indisponible."]]);
  assert.equal(ctx.refuseStart(undefined, "x"), false, "sans socket (hôte parti) : pas d'exception");
  // La recherche publique ferme le salon quand le lancement échoue.
  assert.match(server, /if \(!await startGame\([\s\S]{0,140}?,true\)\) \{\s*throw new Error/);
});

test("Classique privé : lancement annulé après le 3-2-1 → les autres joueurs sont prévenus", () => {
  const countdown = block(server, 'socket.on("lobby:startCountdown"', 'socket.on("wallet:init"');
  assert.match(countdown, /\.then\(started => \{[\s\S]*if \(started !== false\) return;[\s\S]*"Lancement annulé : tous les joueurs doivent être prêts\."/);
});

test("messages aux joueurs : accentués et compréhensibles", () => {
  for (const bad of ["Base de donnees indisponible", "Lancement deja en cours", "Impossible de verifier les vies", "Impossible de creer le profil economie"]) {
    assert.ok(!server.includes(bad), bad);
  }
});

test("iPhone : pas de zoom automatique sur les champs de saisie (iOS uniquement)", () => {
  const head = app.slice(0, app.indexOf("const CLIENT_BUILD"));
  assert.match(head, /maximum-scale=1/);
  assert.match(head, /iP\(hone\|ad\|od\)/);
  assert.match(read("index.html"), /name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"/,
    "la balise de base ne change pas : Android garde son zoom");
});

test("Bombe : « Rejouer » et « Nouvelle partie » n'envoient qu'une demande par appui", () => {
  const finished = block(bombe, 'root.querySelector("#pbbRestart")', "function render()");
  assert.match(finished, /if \(button\.disabled\) return;\s*button\.disabled = true;\s*emit\("bomb:restart"/);
  assert.match(finished, /#pbbAgain[\s\S]*if \(button\.disabled\) return;\s*button\.disabled = true;\s*quick\(/);
  assert.match(bombe, /function quick\(onDone\) \{\s*if \(typeof onDone !== "function"\) onDone = \(\) => \{\};/);
});
