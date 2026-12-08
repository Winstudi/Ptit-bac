"use strict";

// Salon privé Classique : bouton « + Ajouter un bot » (composant commun avec
// la Bombe), événement serveur existant room:addBot, retrait par room:kick.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = name => fs.readFileSync(path.join(__dirname, name), "utf8");
const salons = read("salons.js");
const server = read("server.js");

test("le bouton est celui du salon privé Bombe, pour l'hôte, désactivé si complet", () => {
  assert.match(salons, /extraActions: isHost\s*\? `<button class="plv4-addbot" data-add-bot="0" type="button" \$\{state\.players\.length >= LOBBY_MAX_PLAYERS \? 'disabled/);
  assert.match(salons, />\+ Ajouter un bot<\/button>`\s*: ""/);
  assert.match(read("bombe.js"), /class="plv4-addbot"/, "même classe que la Bombe");
  assert.match(salons, /socket\.timeout\(8000\)\.emit\("room:addBot", \{ code: state\.code, playerId: session\.playerId \}/);
  // Retrait : la croix existante (data-kick-id) est proposée sur toutes les cartes sauf l'hôte.
  assert.match(salons, /canKick: isHost && !player\.isHost,/);
});

function addBotHandler() {
  const begin = server.indexOf('  socket.on("room:addBot"');
  const end = server.indexOf('  socket.on("game:rerollCategories"', begin);
  const handlers = {};
  const emitted = [];
  const ctx = {
    socket: { on: (name, fn) => { handlers[name] = fn; }, emit: (...a) => emitted.push(a) },
    requireMember: (_socket, payload) => payload.__member || {},
    randomTestPlayerIdentity: room => ({ name: "Bot" + room.players.length, avatar: "/a1.webp" }),
    id: () => Math.random().toString(36).slice(2),
    emitRoom: () => {},
    BOT_PERSONAS: [{ id: "classique" }],
    publicBotEngine: { pickDifficulty: () => "normal" }
  };
  vm.runInNewContext(server.slice(begin, end), ctx);
  return { call: (payload) => new Promise(resolve => handlers["room:addBot"](payload, resolve)), emitted, raw: handlers["room:addBot"] };
}

test("serveur : hôte seulement, salon privé, au salon d'attente, 6 joueurs maximum", async () => {
  const h = addBotHandler();
  const host = { id: "h", isHost: true }, guest = { id: "g", isHost: false };
  const room = { mode: "private", phase: "lobby", players: [host, guest] };
  assert.equal((await h.call({ __member: { room, player: guest } })).ok, false);
  assert.equal((await h.call({ __member: { room: { ...room, mode: "public" }, player: host } })).ok, false);
  assert.equal((await h.call({ __member: { room: { ...room, mode: "quick" }, player: host } })).ok, false);
  assert.equal((await h.call({ __member: { room: { ...room, phase: "round" }, player: host } })).ok, false);
  for (let i = 0; i < 4; i++) { const r = await h.call({ __member: { room, player: host } }); assert.equal(r.ok, true, JSON.stringify(r)); }
  assert.equal(room.players.length, 6);
  const bot = room.players[2];
  assert.equal(bot.isBot, true);
  assert.equal(bot.walletToken, null, "un bot n'a pas de compte");
  assert.ok(bot.name && bot.avatar);
  const full = await h.call({ __member: { room, player: host } });
  assert.equal(full.ok, false);
  assert.match(full.error, /complet/);
  // Ancien appel sans accusé de réception : message en toast.
  h.raw({ __member: { room, player: host } });
  assert.deepEqual(h.emitted.at(-1), ["toast", "Le salon est complet (6 joueurs maximum)."]);
});

test("bots : avatars du catalogue, réponses locales élargies au lexique de la Bombe", () => {
  assert.match(server, /const avatar = publicBotEngine\.pickIdentity\(room\.players\)\.avatar;/);
  assert.doesNotMatch(server, /TEST_PLAYER_AVATARS/);
  assert.match(server, /\.\.\.\(LEXICON_LISTS\[category\] \|\| \[\]\)/);
});

test("les bots ne comptent pas comme de vrais joueurs là où ils ne doivent pas", () => {
  // Choix des catégories et de la lettre : humains uniquement.
  assert.match(server, /const eligible = room\.players\.filter\(p => p\.connected && !p\.isBot\);/);
  // Revanche : humains uniquement.
  assert.match(read("rematch-v1.js"), /const humans = room => \(room\?\.players \|\| \[\]\)\.filter\(player => !player\.isBot\);/);
  // Rendre le salon public impose de retirer les bots de test.
  assert.match(server, /Retire les bots de test avant de rendre le salon public\./);
});
