"use strict";

// Correction bêta n°2 : le joueur voit quand la connexion est perdue, puis rétablie.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");
const app = read("app.js");

// Extrait « const connectionBanner = (() => { … })(); » quelle que soit la mise en forme.
function extractBanner(source) {
  const start = source.search(/\bconst\s+connectionBanner\s*=/);
  assert.ok(start >= 0, "connectionBanner introuvable dans app.js");
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++;
    if (source[i] === "}" && --depth === 0) {
      const end = source.indexOf(";", i);
      return source.slice(start, end + 1);
    }
  }
  throw new Error("connectionBanner non terminé");
}

function setup() {
  let now = 0;
  const timers = [];
  const body = { children: [], appendChild(el) { el.isConnected = true; this.children.push(el); } };
  const context = vm.createContext({
    socket: { connected: false },
    document: {
      body,
      createElement: () => ({ dataset: {}, hidden: false, textContent: "", isConnected: false, setAttribute() {} })
    },
    setTimeout: (fn, ms) => { const t = { at: now + ms, fn }; timers.push(t); return t; },
    clearTimeout: t => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); }
  });
  vm.runInContext(`${extractBanner(app)}; this.banner = connectionBanner;`, context);
  const advance = ms => {
    now += ms;
    for (const t of [...timers].sort((a, b) => a.at - b.at)) {
      if (t.at <= now && timers.includes(t)) { timers.splice(timers.indexOf(t), 1); t.fn(); }
    }
  };
  const el = () => body.children[0];
  const state = () => (!el() ? "absent" : el().hidden ? "caché" : el().dataset.state);
  return { banner: context.banner, socket: context.socket, advance, state, el };
}

test("une coupure de plus d'une seconde affiche « Connexion perdue », puis « rétablie » au retour", () => {
  const { banner, socket, advance, state, el } = setup();
  socket.connected = true; banner.connected();
  socket.connected = false; banner.disconnected("transport close");
  advance(999);
  assert.equal(state(), "absent");
  advance(1);
  assert.equal(state(), "lost");
  assert.match(el().textContent, /Connexion perdue/);
  socket.connected = true; banner.connected();
  assert.equal(state(), "restored");
  assert.match(el().textContent, /rétablie/);
  advance(2500);
  assert.equal(state(), "caché");
});

test("une micro-coupure ne fait pas clignoter le bandeau", () => {
  const { banner, socket, advance, state } = setup();
  socket.connected = true; banner.connected();
  socket.connected = false; banner.disconnected("ping timeout");
  advance(400);
  socket.connected = true; banner.connected();
  advance(5000);
  assert.equal(state(), "absent");
});

test("rien n'est affiché avant la première connexion ni pour une déconnexion voulue par l'app", () => {
  const { banner, socket, advance, state } = setup();
  banner.disconnected("transport close");
  banner.offline();
  advance(5000);
  assert.equal(state(), "absent");
  socket.connected = true; banner.connected();
  socket.connected = false; banner.disconnected("io client disconnect");
  advance(5000);
  assert.equal(state(), "absent");
});

test("la perte du réseau du téléphone est signalée tout de suite", () => {
  const { banner, socket, state, el } = setup();
  socket.connected = true; banner.connected();
  banner.offline();
  assert.equal(state(), "lost");
  assert.match(el().textContent, /Pas de réseau/);
});

test("le bandeau est branché sur la socket et sa feuille de style est publiée", () => {
  assert.match(app, /socket\.on\("connect",\s*\(\)\s*=>\s*connectionBanner\.connected\(\)\)/);
  assert.match(app, /socket\.on\("disconnect",\s*reason\s*=>\s*connectionBanner\.disconnected\(reason\)\)/);
  assert.match(app, /addEventListener\("offline"/);
  assert.match(read("index.html"), /\/connection-status\.css\?v=/);
  assert.match(read("frontend-assets.cjs"), /"connection-status\.css"/);
  assert.match(read("public-files.json"), /"\/connection-status\.css"/);
  assert.match(read("connection-status.css"), /\.ptb-connection\[data-state="lost"\]/);
});
