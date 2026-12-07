"use strict";

// Correction bêta n°3 : les testeurs peuvent signaler un bug depuis l'accueil.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");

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

test("le menu de l'accueil propose « Signaler un bug / Mon avis » à tous les joueurs", () => {
  const home = read("home-screen-v1.js");
  const menu = home.slice(home.indexOf('<nav id="homeMenu"'), home.indexOf("</nav>", home.indexOf('<nav id="homeMenu"')));
  assert.match(menu, /<button id="homeFeedback" type="button">/);
  assert.match(menu, /Signaler un bug \/ Mon avis/);
  // Pas d'attribut hidden : l'entrée est visible pour tous.
  assert.doesNotMatch(menu, /id="homeFeedback"[^>]*hidden/);
  assert.match(home, /getElementById\("homeFeedback"\)[\s\S]{0,200}PtitBacAdmin\.feedback\("report-avis"\)/);
});

test("admin-v1 ouvre la fenêtre d'avis pour tout le monde, sans droits admin", () => {
  const admin = read("admin-v1.js");
  const api = admin.slice(admin.indexOf("window.PtitBacAdmin = {"));
  assert.match(api, /feedback\(type\s*=\s*"report-avis"\)\s*\{[\s\S]{0,160}return feedbackModal\(/);
  assert.doesNotMatch(api.slice(0, api.indexOf("isAdmin()")), /feedback\([^)]*\)\s*\{\s*if \(state\.admin\)/);
  assert.match(admin, /Signaler un bug ou donner ton avis/);
  // Le signalement de réponse (type report-bug) reste inchangé.
  assert.match(admin, /isBug \? "Signaler une réponse"/);
});

test("le contexte joint décrit l'écran, la partie, la version et l'appareil", () => {
  const admin = read("admin-v1.js");
  const context = vm.createContext({
    document: {
      querySelector(selector) {
        if (selector === "#app main") return { className: "screen pbb-screen pbb-game flow-screen" };
        if (selector.startsWith("script")) return { src: "https://ptitbac.example/app.js?v=1.60.0" };
        return null;
      }
    },
    session: { state: { phase: "playing", mode: "quick" } },
    window: { innerWidth: 390, innerHeight: 844 },
    navigator: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) Safari/604.1" },
    socket: { connected: false }
  });
  vm.runInContext(`${extractFunction(admin, "feedbackContext")}; this.fn = feedbackContext;`, context);
  const text = context.fn();
  assert.match(text, /^\n\n— Contexte : /);
  assert.match(text, /écran pbb-screen pbb-game/);
  assert.match(text, /phase playing/);
  assert.match(text, /mode quick/);
  assert.match(text, /version 1\.60\.0/);
  assert.match(text, /390×844/);
  assert.match(text, /iPhone/);
  assert.match(text, /hors connexion/);
  // Pire cas : user-agent au plafond (140), noms d'écran longs, partie en cours.
  context.navigator.userAgent = "x".repeat(400);
  context.document.querySelector = selector =>
    selector === "#app main" ? { className: "screen a-very-long-screen-class-name another-long-screen-class-name" }
      : selector.startsWith("script") ? { src: "/app.js?v=10.100.1000" } : null;
  context.session.state = { phase: "category_selection", mode: "private" };
  context.window.innerWidth = 1920; context.window.innerHeight = 1080;
  const worst = context.fn();
  // Texte du joueur (650 max) + contexte : sous la limite serveur de 1000 caractères.
  assert.ok(650 + worst.length <= 1000, `contexte trop long : ${worst.length}`);
  assert.match(admin, /\.slice\(0,\s*650\)\s*\+\s*feedbackContext\(\)/);
});

test("l'envoi d'avis est limité pour éviter le spam", () => {
  const { EVENT_POLICIES } = require("./socket-security.js");
  const policy = EVENT_POLICIES["feedback:submit"];
  assert.ok(policy, "feedback:submit sans limite dédiée");
  assert.ok(policy.limit <= 5);
  assert.ok(policy.windowMs >= 10 * 60_000);
  assert.equal(policy.scope, "identity");
});
