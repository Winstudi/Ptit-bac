"use strict";

// Correction bêta n°1 : les réponses saisies pendant une coupure réseau ne
// doivent pas être perdues à la reconnexion.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const app = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");

// Extrait une fonction déclarée au premier niveau d'app.js, quelle que soit sa mise en forme.
function extractFunction(source, name) {
  const start = source.search(new RegExp(`\\bfunction\\s+${name}\\s*\\(`));
  assert.ok(start >= 0, `${name} introuvable dans app.js`);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++;
    if (source[i] === "}" && --depth === 0) return source.slice(start, i + 1);
  }
  throw new Error(`${name} non terminée`);
}

const context = vm.createContext({});
vm.runInContext(`${extractFunction(app, "pendingAnswerUpdates")}; this.fn = pendingAnswerUpdates;`, context);
const pendingAnswerUpdates = context.fn;

const round = (myAnswers, players = [{ id:"p1", submitted:false }]) => ({
  phase:"round", roundIndex:1, categories:["Animal", "Pays", "Métier"], myAnswers, players
});

test("une réponse tapée pendant la coupure est renvoyée au serveur", () => {
  const local = { "1:Animal":"Lion", "1:Pays":"Liban", "1:Métier":"" };
  const updates = pendingAnswerUpdates(round({ Animal:"Lion", Pays:"Li", Métier:"" }), local, "p1");
  assert.deepEqual(JSON.parse(JSON.stringify(updates)), [{ category:"Pays", value:"Liban" }]);
});

test("une réponse effacée pendant la coupure est aussi effacée sur le serveur", () => {
  const updates = pendingAnswerUpdates(round({ Animal:"Lama" }), { "1:Animal":"" }, "p1");
  assert.deepEqual(JSON.parse(JSON.stringify(updates)), [{ category:"Animal", value:"" }]);
});

test("sans réponse locale (page rechargée), rien n'est renvoyé : le serveur fait foi", () => {
  assert.equal(pendingAnswerUpdates(round({ Animal:"Lion" }), {}, "p1").length, 0);
});

test("rien n'est renvoyé hors manche, après validation ou pour une autre manche", () => {
  const local = { "1:Animal":"Lion", "0:Animal":"Loup" };
  assert.equal(pendingAnswerUpdates({ ...round({}), phase:"validation" }, local, "p1").length, 0);
  assert.equal(pendingAnswerUpdates(round({}, [{ id:"p1", submitted:true }]), local, "p1").length, 0);
  assert.equal(pendingAnswerUpdates({ ...round({}), roundIndex:2 }, local, "p1").length, 0);
});

test("à la reconnexion, les réponses locales ne sont plus écrasées par le serveur", () => {
  const start = app.indexOf('socket.emit("room:reconnect"');
  assert.ok(start >= 0);
  const block = app.slice(start, start + 1500);
  assert.match(block, /pendingAnswerUpdates\(res\.state,\s*session\.localAnswers,\s*session\.playerId\)/);
  assert.match(block, /syncLocalAnswersFromState\(res\.state,\s*\{\s*overwrite\s*:\s*false\s*\}\)/);
  assert.doesNotMatch(block, /overwrite\s*:\s*true/);
  assert.match(block, /socket\.emit\("answer:update"/);
});
