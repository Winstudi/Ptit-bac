"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createBombMode, categoriesForLetter, wordsFor, BOMB_LETTERS, START_LIVES } = require("./bomb-mode.js");

// Faux Socket.IO et fausses minuteries : on avance le temps à la main.
function harness({ validateAnswer, ...options } = {}) {
  let clock = 1_000_000;
  const timers = new Map();
  let nextTimer = 1;
  const io = new EventEmitter();
  const broadcasts = [];
  io.to = () => ({ emit: (event, data) => broadcasts.push({ event, data }) });
  io.sockets = { sockets: new Map() };

  const mode = createBombMode(io, {
    // Lettre tirée (et non 1re lettre du mot : « Écureuil » compte pour E).
    validateAnswer: validateAnswer || (async ({ category, letter, answer }) => ({
      valid: wordsFor(category, letter).some(word => word.toLowerCase() === answer.toLowerCase())
    })),
    now: () => clock,
    setTimer: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, at: clock + Math.max(0, ms) }); return id; },
    clearTimer: id => timers.delete(id),
    ...options
  });

  function connect() {
    const socket = new EventEmitter();
    socket.id = `s${io.sockets.sockets.size + 1}`;
    socket.data = {};
    socket.join = () => {};
    socket.leave = () => {};
    socket.to = () => ({ emit: () => {} });
    io.sockets.sockets.set(socket.id, socket);
    io.emit("connection", socket);
    socket.call = (event, payload) => new Promise(resolve => socket.emit(event, payload, resolve));
    return socket;
  }

  async function advance(ms) {
    const target = clock + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      clock = due[1].at;
      due[1].fn();
      await new Promise(resolve => setImmediate(resolve));
    }
    clock = target;
  }

  const state = () => [...broadcasts].reverse().find(item => item.event === "bomb:state")?.data;
  return { mode, connect, advance, state, broadcasts: () => broadcasts, now: () => clock };
}

/** Salon privé : chaque joueur humain se déclare prêt (comme en Classique). */
async function readyAll(code, ...members) {
  for (const [socket, playerId] of members) {
    const res = await socket.call("bomb:setReady", { code, playerId, ready: true });
    assert.equal(res.ok, true);
  }
}

test("chaque lettre tirée propose plusieurs catégories avec des réponses possibles", () => {
  const playable = BOMB_LETTERS.filter(letter => categoriesForLetter(letter).length >= 3);
  assert.ok(playable.length >= 12, `lettres jouables : ${playable.join("")}`);
});

test("création, ajout de bot, lancement et passage de la bombe", async () => {
  const h = harness();
  const alice = h.connect();
  const created = await alice.call("bomb:create", { name: "Alice", avatar: "/a1.webp" });
  assert.equal(created.ok, true);

  const bob = h.connect();
  const joined = await bob.call("bomb:join", { code: created.code, name: "Bob" });
  assert.equal(joined.ok, true);
  assert.equal((await bob.call("bomb:start", { code: created.code, playerId: joined.playerId })).ok, false, "seul l'hôte lance");
  const notReady = await alice.call("bomb:start", { code: created.code, playerId: created.playerId });
  assert.equal(notReady.ok, false, "tout le monde doit être prêt");
  await readyAll(created.code, [alice, created.playerId], [bob, joined.playerId]);
  assert.equal((await alice.call("bomb:start", { code: created.code, playerId: created.playerId })).ok, true);

  await h.advance(3000);
  let s = h.state();
  assert.equal(s.phase, "playing");
  assert.ok(s.letter && s.category && s.holderId);

  const holder = s.holderId === created.playerId ? { socket: alice, id: created.playerId } : { socket: bob, id: joined.playerId };
  const other = holder.id === created.playerId ? joined.playerId : created.playerId;

  // Mauvaise lettre : la bombe reste.
  const wrong = await holder.socket.call("bomb:answer", { code: created.code, playerId: holder.id, answer: "Zzz" + s.letter });
  assert.equal(wrong.accepted, false);
  assert.equal(h.state().holderId, holder.id);
  assert.equal(h.state().lastEvent.type, "refused");

  // Pas son tour.
  const notTurn = await (holder.socket === alice ? bob : alice).call("bomb:answer", { code: created.code, playerId: other, answer: "Test" });
  assert.equal(notTurn.ok, false);

  // Bonne réponse : la bombe passe.
  const word = wordsFor(s.category, s.letter)[0];
  const good = await holder.socket.call("bomb:answer", { code: created.code, playerId: holder.id, answer: word });
  assert.equal(good.accepted, true);
  s = h.state();
  assert.equal(s.holderId, other);
  assert.equal(s.lastEvent.type, "pass");

  // La même réponse ne peut pas resservir.
  const otherSocket = holder.socket === alice ? bob : alice;
  const again = await otherSocket.call("bomb:answer", { code: created.code, playerId: other, answer: word });
  if (wordsFor(s.category, s.letter).includes(word)) {
    assert.equal(again.accepted, false);
    assert.equal(h.state().lastEvent.reason, "Déjà utilisée");
  }
});

test("la mèche finit par exploser, coûte une vie, et la partie se termine", async () => {
  const h = harness();
  const alice = h.connect();
  const created = await alice.call("bomb:create", { name: "Alice" });
  const bob = h.connect();
  const bobJoin = await bob.call("bomb:join", { code: created.code, name: "Bob" });
  await readyAll(created.code, [alice, created.playerId], [bob, bobJoin.playerId]);
  await alice.call("bomb:start", { code: created.code, playerId: created.playerId });

  await h.advance(3000);
  const running = h.state();
  assert.ok(running.fuseMs >= 15_000 && running.fuseMs <= 30_000, "durée réelle de la mèche transmise");
  assert.equal(running.fuseEndsAt - running.serverNow, running.fuseMs, "l'anneau démarre plein");
  const victim = h.state().holderId;
  await h.advance(30_500);
  let s = h.state();
  assert.ok(["explode", "bomb"].includes(s.lastEvent.type));
  assert.equal(s.players.find(p => p.id === victim).lives, START_LIVES - 1);
  assert.equal(s.players.reduce((sum, p) => sum + p.lives, 0), START_LIVES * 2 - 1, "une seule vie perdue par explosion");

  // Personne ne répond : les explosions s'enchaînent jusqu'au vainqueur.
  for (let i = 0; i < 20 && h.state().phase !== "finished"; i += 1) await h.advance(35_000);
  s = h.state();
  assert.equal(s.phase, "finished");
  assert.ok(s.winnerId);
  assert.equal(s.players.filter(p => !p.eliminated).length, 1);

  assert.equal((await alice.call("bomb:restart", { code: created.code, playerId: created.playerId })).ok, true);
  assert.equal(h.state().phase, "lobby");
  assert.ok(h.state().players.every(p => p.lives === START_LIVES && !p.eliminated));
});

test("les bots jouent seuls et une partie contre bots se termine", async () => {
  const h = harness();
  const alice = h.connect();
  const created = await alice.call("bomb:create", { name: "Alice" });
  for (let i = 0; i < 3; i += 1) {
    assert.equal((await alice.call("bomb:addBot", { code: created.code, playerId: created.playerId })).ok, true);
  }
  await readyAll(created.code, [alice, created.playerId]);
  await alice.call("bomb:start", { code: created.code, playerId: created.playerId });
  let passes = 0;
  for (let i = 0; i < 400 && h.state().phase !== "finished"; i += 1) {
    await h.advance(1000);
    if (h.state().lastEvent?.type === "pass") passes += 1;
  }
  assert.equal(h.state().phase, "finished");
  assert.ok(passes > 0, "les bots doivent répondre");
});

test("une validation lente ne fait pas passer une bombe déjà explosée", async () => {
  let release;
  const h = harness({ validateAnswer: () => new Promise(resolve => { release = resolve; }) });
  const alice = h.connect();
  const created = await alice.call("bomb:create", { name: "Alice" });
  const bob = h.connect();
  const joined = await bob.call("bomb:join", { code: created.code, name: "Bob" });
  await readyAll(created.code, [alice, created.playerId], [bob, joined.playerId]);
  await alice.call("bomb:start", { code: created.code, playerId: created.playerId });
  await h.advance(3000);
  const s = h.state();
  const holder = s.holderId === created.playerId ? [alice, created.playerId] : [bob, joined.playerId];
  const pending = holder[0].call("bomb:answer", { code: created.code, playerId: holder[1], answer: s.letter + "abcde" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.state().checking, true);
  await h.advance(31_000);
  release({ valid: true });
  const result = await pending;
  assert.equal(result.accepted, false);
  assert.equal(h.state().lastEvent.type === "pass", false);
});

test("un joueur qui quitte en cours de partie est éliminé et l'autre gagne", async () => {
  const h = harness();
  const alice = h.connect();
  const created = await alice.call("bomb:create", { name: "Alice" });
  const bob = h.connect();
  const joined = await bob.call("bomb:join", { code: created.code, name: "Bob" });
  await readyAll(created.code, [alice, created.playerId], [bob, joined.playerId]);
  await alice.call("bomb:start", { code: created.code, playerId: created.playerId });
  await h.advance(3000);
  await bob.call("bomb:leave", { code: created.code, playerId: joined.playerId });
  const s = h.state();
  assert.equal(s.phase, "finished");
  assert.equal(s.winnerId, created.playerId);
});

test("le bouton Bombe lance une recherche publique : 15 s de vrais joueurs, puis bots, puis compte à rebours", async () => {
  const h = harness();
  const alice = h.connect();
  const res = await alice.call("bomb:quick", { name: "Alice", avatar: "/a1.webp" });
  assert.equal(res.ok, true);
  assert.equal(res.state.mode, "quick");
  assert.ok(res.state.searchStartedAt > 0);
  assert.equal(res.state.searchMinMs, 15_000);
  assert.equal(res.state.countdownEndsAt, 0);
  assert.equal(res.state.maxPlayers, 6);

  // Un deuxième vrai joueur rejoint la même recherche.
  const bob = h.connect();
  const second = await bob.call("bomb:quick", { name: "Bob" });
  assert.equal(second.code, res.code);

  // Pas de bouton « Lancer » ni de bots manuels en public.
  assert.equal((await alice.call("bomb:start", { code: res.code, playerId: res.playerId })).ok, false);
  assert.equal((await alice.call("bomb:addBot", { code: res.code, playerId: res.playerId })).ok, false);

  // Aucun bot et aucun lancement pendant la recherche minimale.
  await h.advance(14_900);
  let s = h.state();
  assert.equal(s.phase, "lobby");
  assert.equal(s.players.length, 2, "pas de bot avant 15 s");
  assert.equal(s.countdownEndsAt, 0);

  // Les bots arrivent ensuite un par un.
  await h.advance(1_600);
  s = h.state();
  assert.equal(s.players.length, 3, "un premier bot après la recherche");

  // Puis compte à rebours (chat fermé), puis lancement.
  for (let i = 0; i < 20 && !h.state().countdownEndsAt; i += 1) await h.advance(500);
  s = h.state();
  assert.ok(s.countdownEndsAt > s.serverNow, "compte à rebours affiché");
  assert.ok(s.players.length >= 4 && s.players.length <= 6, `${s.players.length} joueurs`);
  assert.deepEqual(h.mode.roomPolicy(res.code), { voice: false, chat: false }, "chat fermé au compte à rebours");
  await h.advance(3_300);
  s = h.state();
  assert.equal(s.phase, "playing");
  assert.ok(s.players.every(p => p.isBot === false), "les bots ne sont pas signalés en public");
  assert.equal(new Set(s.players.map(p => p.name)).size, s.players.length, "noms uniques");
  assert.ok(s.fuseLit !== undefined && s.settings.difficulty === "mixed");

  // Une partie publique en cours n'accepte pas de nouveaux joueurs : nouvelle recherche.
  const carol = h.connect();
  const third = await carol.call("bomb:quick", { name: "Carol" });
  assert.notEqual(third.code, res.code);
});

test("recherche publique : assez de vrais joueurs, aucun bot ajouté", async () => {
  const h = harness();
  const sockets = [];
  let code = "";
  for (let i = 0; i < 6; i += 1) {
    const socket = h.connect();
    const res = await socket.call("bomb:quick", { name: `Joueur${i}` });
    code = code || res.code;
    assert.equal(res.code, code, "tous dans la même recherche");
    sockets.push(socket);
  }
  // 6/6 : la recherche s'arrête tout de suite, compte à rebours sans bot.
  const s = h.state();
  assert.equal(s.players.length, 6);
  assert.ok(s.countdownEndsAt > 0, "groupe complet : compte à rebours immédiat");
  assert.ok(h.mode.rooms.get(code).players.every(p => !p.isBot));
});

test("recherche publique : chat ouvert pendant la recherche, vocal refusé", async () => {
  const h = harness();
  const alice = h.connect();
  const res = await alice.call("bomb:quick", { name: "Alice" });
  assert.deepEqual(h.mode.roomPolicy(res.code), { voice: false, chat: true });
  // Salon privé : vocal et chat permis.
  const bob = h.connect();
  const priv = await bob.call("bomb:create", { name: "Bob" });
  assert.deepEqual(h.mode.roomPolicy(priv.code), { voice: true, chat: true });
});

test("recherche publique : un départ pendant le compte à rebours l'annule si on passe sous 2 joueurs", async () => {
  const h = harness();
  const alice = h.connect();
  const res = await alice.call("bomb:quick", { name: "Alice" });
  const room = h.mode.rooms.get(res.code);
  room.quickTarget = 2;
  const bob = h.connect();
  const joined = await bob.call("bomb:quick", { name: "Bob" });
  await h.advance(15_100);
  assert.ok(h.state().countdownEndsAt > 0, "2 vrais joueurs : compte à rebours sans bot");
  assert.equal(h.state().players.length, 2);

  await bob.call("bomb:leave", { code: res.code, playerId: joined.playerId });
  let s = h.state();
  assert.equal(s.countdownEndsAt, 0, "compte à rebours annulé");
  assert.equal(s.phase, "lobby");

  // La recherche reprend : un bot complète, puis nouveau compte à rebours.
  for (let i = 0; i < 20 && !h.state().countdownEndsAt; i += 1) await h.advance(500);
  s = h.state();
  assert.equal(s.players.length, 2);
  assert.ok(s.countdownEndsAt > 0);
  await h.advance(3_300);
  assert.equal(h.state().phase, "playing");
});

test("recherche publique : un vrai joueur remplace un bot pendant le compte à rebours", async () => {
  const h = harness();
  const alice = h.connect();
  const res = await alice.call("bomb:quick", { name: "Alice" });
  h.mode.rooms.get(res.code).quickTarget = 4;
  for (let i = 0; i < 80 && !h.state().countdownEndsAt; i += 1) await h.advance(500);
  const before = h.state();
  assert.equal(before.players.length, 4);
  const bob = h.connect();
  const joined = await bob.call("bomb:quick", { name: "Bob" });
  assert.equal(joined.code, res.code);
  const room = h.mode.rooms.get(res.code);
  assert.equal(room.players.length, 4, "le bot cède sa place");
  assert.equal(room.players.filter(p => !p.isBot).length, 2);
});

test("un code de salon privé Bombe ne donne pas accès à une partie publique", async () => {
  const h = harness();
  const alice = h.connect();
  const res = await alice.call("bomb:quick", { name: "Alice" });
  const bob = h.connect();
  assert.equal((await bob.call("bomb:join", { code: res.code, name: "Bob" })).ok, false);
});

test("créer un salon quitte la recherche publique en cours", async () => {
  const h = harness();
  const alice = h.connect();
  const quick = await alice.call("bomb:quick", { name: "Alice" });
  const priv = await alice.call("bomb:create", { name: "Alice" });
  assert.notEqual(priv.code, quick.code);
  assert.equal(h.mode.hasRoom(quick.code), false, "la recherche vide est supprimée");
});


/* ------------------------------------------------------------------ */
/* Salon privé V4 : réglages, prêt, timer masqué, difficulté            */

const LEVELS = {
  beginner: ["Prénom", "Animal", "Animal marin", "Lieu", "Métier", "Nourriture", "Fruit / Légume", "Sport", "Vêtement"],
  medium: ["Dessert"],
  hard: ["Couleur", "Mythes"]
};
const WEIGHTS = {
  beginner: { beginner: 1 },
  medium: { beginner: 0.30, medium: 0.70 },
  hard: { beginner: 0.20, medium: 0.30, hard: 0.50 }
};

async function privateRoom(h) {
  const alice = h.connect();
  const created = await alice.call("bomb:create", { name: "Alice" });
  const bob = h.connect();
  const joined = await bob.call("bomb:join", { code: created.code, name: "Bob" });
  return { alice, bob, code: created.code, host: created.playerId, guest: joined.playerId };
}

test("réglages Bombe : réservés à l'hôte, validés, synchronisés, et annulent les « prêt »", async () => {
  const h = harness();
  const r = await privateRoom(h);
  assert.deepEqual(h.state().settings, { lives: 3, fuseSeconds: 20, showTimer: true, difficulty: "beginner" });

  const refused = await r.bob.call("bomb:updateSettings", { code: r.code, playerId: r.guest, lives: 5 });
  assert.equal(refused.ok, false, "seul l'hôte modifie");

  await readyAll(r.code, [r.bob, r.guest]);
  assert.equal(h.state().players.find(p => p.id === r.guest).ready, true);

  const ok = await r.alice.call("bomb:updateSettings", {
    code: r.code, playerId: r.host, lives: 5, fuseSeconds: 30, showTimer: false, difficulty: "hard"
  });
  assert.equal(ok.ok, true);
  const s = h.state();
  assert.deepEqual(s.settings, { lives: 5, fuseSeconds: 30, showTimer: false, difficulty: "hard" });
  assert.equal(s.startLives, 5);
  assert.ok(s.players.every(p => p.lives === 5));
  assert.equal(s.players.find(p => p.id === r.guest).ready, false, "un changement de règle annule les prêt");

  // Valeurs hors liste : ignorées.
  await r.alice.call("bomb:updateSettings", { code: r.code, playerId: r.host, lives: 9, fuseSeconds: 12, difficulty: "insane" });
  assert.deepEqual(h.state().settings, { lives: 5, fuseSeconds: 30, showTimer: false, difficulty: "hard" });
});

test("lancement : 2 joueurs minimum et tout le monde prêt", async () => {
  const h = harness();
  const alice = h.connect();
  const created = await alice.call("bomb:create", { name: "Alice" });
  await readyAll(created.code, [alice, created.playerId]);
  const alone = await alice.call("bomb:start", { code: created.code, playerId: created.playerId });
  assert.equal(alone.ok, false);
  assert.match(alone.error, /au moins 2/);

  const bob = h.connect();
  const joined = await bob.call("bomb:join", { code: created.code, name: "Bob" });
  const waiting = await alice.call("bomb:start", { code: created.code, playerId: created.playerId });
  assert.equal(waiting.ok, false);
  assert.match(waiting.error, /prêts/);

  await readyAll(created.code, [bob, joined.playerId]);
  assert.equal((await alice.call("bomb:start", { code: created.code, playerId: created.playerId })).ok, true);
  assert.equal(h.state().mode, "private");
  assert.equal(h.state().phase, "playing", "un salon Bombe lance une partie Bombe");
});

test("timer masqué : l'heure d'explosion n'est pas envoyée mais la bombe explose à l'heure", async () => {
  const h = harness();
  const r = await privateRoom(h);
  await r.alice.call("bomb:updateSettings", { code: r.code, playerId: r.host, showTimer: false, fuseSeconds: 15, lives: 2 });
  await readyAll(r.code, [r.alice, r.host], [r.bob, r.guest]);
  await r.alice.call("bomb:start", { code: r.code, playerId: r.host });
  await h.advance(2400); // la première bombe apparaît 2,4 s après le lancement

  const running = h.state();
  assert.equal(running.lastEvent.type, "bomb");
  assert.equal(running.showTimer, false);
  assert.equal(running.fuseEndsAt, 0, "pas d'heure d'explosion côté client");
  assert.equal(running.fuseMs, 0);
  assert.equal(running.fuseLit, true, "la mèche brûle toujours");
  const victim = running.holderId;

  await h.advance(14_900);
  assert.equal(h.state().lastEvent.type, "bomb", "pas d'explosion avant 15 s");
  await h.advance(200);
  const after = h.state();
  assert.equal(after.lastEvent.type, "explode", "explosion à 15 s même timer masqué");
  assert.equal(after.players.find(p => p.id === victim).lives, 1);
});

test("timer visible : durée fixe choisie par l'hôte", async () => {
  const h = harness();
  const r = await privateRoom(h);
  await r.alice.call("bomb:updateSettings", { code: r.code, playerId: r.host, fuseSeconds: 25 });
  await readyAll(r.code, [r.alice, r.host], [r.bob, r.guest]);
  await r.alice.call("bomb:start", { code: r.code, playerId: r.host });
  await h.advance(3000);
  const s = h.state();
  assert.equal(s.fuseMs, 25_000);
  assert.equal(s.fuseEndsAt - s.serverNow, 25_000);
});

test("difficulté : mêmes paliers et probabilités que le Classique, salon privé uniquement", async () => {
  const draw = async difficulty => {
    const h = harness({ difficultyConfig: () => ({ categoryLevels: LEVELS, difficultyWeights: WEIGHTS }) });
    const r = await privateRoom(h);
    await r.alice.call("bomb:updateSettings", { code: r.code, playerId: r.host, difficulty });
    const room = h.mode.rooms.get(r.code);
    room.phase = "playing";
    const counts = { beginner: 0, medium: 0, hard: 0 };
    for (let i = 0; i < 600; i += 1) {
      h.mode._startBomb(room, room.players[0]);
      const tier = Object.keys(LEVELS).find(key => LEVELS[key].includes(room.category));
      counts[tier] += 1;
    }
    return counts;
  };

  const beginner = await draw("beginner");
  assert.equal(beginner.medium + beginner.hard, 0, "Débutant : uniquement des catégories faciles");

  // « Dessert » (seule catégorie moyenne) n'est jouable que pour certaines
  // lettres : sinon le tirage retombe sur les catégories faciles.
  const medium = await draw("medium");
  assert.equal(medium.hard, 0);
  assert.ok(medium.medium / 600 > 0.2, `Moyen : ${JSON.stringify(medium)}`);

  const hard = await draw("hard");
  assert.ok(hard.hard > hard.beginner && hard.hard > 150, `Difficile : ${JSON.stringify(hard)}`);
});

test("partie publique Bombe : inchangée (mèche aléatoire 15–30 s, aucun réglage)", async () => {
  const h = harness({ difficultyConfig: () => ({ categoryLevels: LEVELS, difficultyWeights: WEIGHTS }) });
  const alice = h.connect();
  const res = await alice.call("bomb:quick", { name: "Alice" });
  assert.equal((await alice.call("bomb:updateSettings", { code: res.code, playerId: res.playerId, lives: 5 })).ok, false);
  assert.equal((await alice.call("bomb:setReady", { code: res.code, playerId: res.playerId, ready: true })).ok, false);
  for (let i = 0; i < 80 && h.state().phase !== "playing"; i += 1) await h.advance(500);
  await h.advance(2_500); // première bombe
  const s = h.state();
  assert.equal(s.phase, "playing");
  assert.ok(s.fuseMs >= 15_000 && s.fuseMs <= 30_000);
  assert.ok(s.players.every(p => p.lives === START_LIVES));
});

test("vocal / chat / invitations : appartenance réelle au salon privé Bombe", async () => {
  const h = harness();
  const r = await privateRoom(h);
  const membership = h.mode.membership(r.alice, { code: r.code, playerId: r.host });
  assert.equal(membership.channel, `bomb:${r.code}`);
  assert.deepEqual(membership.connectedPlayerIds.sort(), [r.host, r.guest].sort());
  assert.equal(h.mode.membership(r.bob, { code: r.code, playerId: r.host }), null, "pas d'usurpation");
  const outsider = h.connect();
  assert.equal(h.mode.membership(outsider, { code: r.code, playerId: r.guest }), null);

  const token = "a".repeat(48);
  const h2 = harness();
  const host = h2.connect();
  const created = await host.call("bomb:create", { name: "Alice", walletToken: token });
  assert.equal(h2.mode.canInvite(token, created.code), true);
  assert.equal(h2.mode.canInvite("b".repeat(48), created.code), false);
});

test("niveau de progression affiché pour chaque joueur", async () => {
  const h = harness({ levelFor: async token => (token === "a".repeat(48) ? 12 : 0) });
  const alice = h.connect();
  await alice.call("bomb:create", { name: "Alice", walletToken: "a".repeat(48) });
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.state().players[0].level, 12);
});

/*
 * Explosions et éliminations : chaque explosion (la dernière comprise) est
 * annoncée de la même façon à tous, pour les bots comme pour les humains.
 * Cause du bug corrigé : l'explosion qui laissait un seul survivant gardait
 * holderId sur la victime, donc les clients ne jouaient pas l'animation.
 */
function explosionsOf(h) {
  return h.broadcasts().filter(b => b.event === "bomb:state" && b.data.lastEvent?.type === "explode")
    .map(b => b.data)
    .filter((data, i, all) => all.findIndex(other => other.lastEvent.at === data.lastEvent.at && other.lastEvent.bombId === data.lastEvent.bombId) === i);
}

async function bombGame({ bots = 2, humans = 1, lives = 2 } = {}) {
  // Personne ne trouve de mot : chaque bombe explose sur son porteur.
  const h = harness({ validateAnswer: async () => ({ valid: false, reason: "test" }) });
  const sockets = [];
  const host = h.connect();
  const created = await host.call("bomb:create", { name: "Ju" });
  sockets.push([host, created.playerId]);
  for (let i = 1; i < humans; i += 1) {
    const socket = h.connect();
    const joined = await socket.call("bomb:join", { code: created.code, name: `Humain${i}` });
    sockets.push([socket, joined.playerId]);
  }
  for (let i = 0; i < bots; i += 1) {
    assert.equal((await host.call("bomb:addBot", { code: created.code, playerId: created.playerId })).ok, true);
  }
  await host.call("bomb:updateSettings", { code: created.code, playerId: created.playerId, lives, fuseSeconds: 15 });
  await readyAll(created.code, ...sockets);
  assert.equal((await host.call("bomb:start", { code: created.code, playerId: created.playerId })).ok, true);
  return { h, code: created.code, sockets };
}

test("explosions : même annonce pour chaque explosion, la dernière comprise (bots et humains)", async () => {
  for (const setup of [{ bots: 2, humans: 1 }, { bots: 0, humans: 3 }, { bots: 1, humans: 2 }]) {
    const { h } = await bombGame({ ...setup, lives: 2 });
    for (let i = 0; i < 40 && h.state().phase !== "finished"; i += 1) await h.advance(5_000);
    const final = h.state();
    assert.equal(final.phase, "finished", JSON.stringify(setup));
    const booms = explosionsOf(h);
    assert.equal(booms.length, 3 * 2 - 1, "une explosion par vie perdue, jusqu'au dernier survivant");

    const lives = new Map(booms[0].players.map(p => [p.id, 2]));
    for (const [index, s] of booms.entries()) {
      const victim = s.players.find(p => p.id === s.lastEvent.playerId);
      assert.equal(s.holderId, null, `explosion ${index + 1} : plus de porteur pendant l'explosion`);
      assert.equal(s.fuseLit, false);
      assert.equal(s.phase, "playing", "l'animation se joue avant l'écran de fin");
      lives.set(victim.id, lives.get(victim.id) - 1);
      assert.equal(victim.lives, lives.get(victim.id), "une seule vie en moins, au moment de l'explosion");
      assert.equal(victim.eliminated, victim.lives === 0);
      assert.equal(s.lastEvent.eliminated, victim.lives === 0);
    }

    const last = booms.at(-1);
    assert.equal(last.lastEvent.eliminated, true, "la dernière explosion élimine");
    assert.equal(last.players.filter(p => !p.eliminated).length, 1);
    const survivor = last.players.find(p => !p.eliminated);
    assert.equal(final.winnerId, survivor.id, "le dernier survivant gagne");
    assert.equal(final.lastEvent.type, "finished");
    assert.equal(final.lastEvent.at - last.lastEvent.at, 3_200, "la fin arrive après la pause d'explosion");
  }
});

async function lastTwoScenario() {
  const words = new Set();
  const h = harness({ validateAnswer: async ({ answer }) => ({ valid: words.has(answer) }) });
  const ju = h.connect();
  const created = await ju.call("bomb:create", { name: "Ju" });
  await ju.call("bomb:addBot", { code: created.code, playerId: created.playerId });
  await ju.call("bomb:updateSettings", { code: created.code, playerId: created.playerId, lives: 1, fuseSeconds: 15 });
  await readyAll(created.code, [ju, created.playerId]);
  await ju.call("bomb:start", { code: created.code, playerId: created.playerId });
  for (let i = 0; i < 20 && !h.state().holderId; i += 1) await h.advance(250);
  // Premier porteur tiré au hasard : on rejoue tant que ce n'est pas Ju.
  if (h.state().holderId !== created.playerId) return false;
  const s = h.state();
  const bot = s.players.find(p => p.id !== created.playerId);
  // Ju répond 0,6 s avant la fin : le bot reçoit la bombe avec sa protection de 3 s.
  await h.advance(s.fuseEndsAt - h.now() - 600);
  const word = wordsFor(h.state().category, h.state().letter)[0];
  words.add(word);
  const passedAt = h.now();
  const res = await ju.call("bomb:answer", { code: created.code, playerId: created.playerId, answer: word });
  assert.equal(res.accepted, true);
  assert.equal(h.state().holderId, bot.id);
  assert.equal(h.state().fuseEndsAt, passedAt + 3_000, "protection de 3 s annoncée à tous");
  await h.advance(2_999);
  assert.equal(h.state().lastEvent.type === "explode", false, "pas d'explosion pendant la protection");
  await h.advance(1);
  const boom = h.state();
  assert.equal(boom.lastEvent.type, "explode");
  assert.equal(boom.lastEvent.playerId, bot.id);
  assert.equal(boom.lastEvent.eliminated, true);
  assert.equal(boom.holderId, null, "le bot éliminé n'est plus affiché comme porteur");
  assert.equal(boom.phase, "playing");
  await h.advance(3_300);
  assert.equal(h.state().phase, "finished");
  assert.equal(h.state().winnerId, created.playerId);
  return true;
}

test("deux derniers joueurs : la bombe passe puis explose sur l'autre, fin correcte", async () => {
  let ran = false;
  for (let i = 0; i < 40 && !ran; i += 1) ran = await lastTwoScenario();
  assert.ok(ran, "scénario joué");
});

test("client : chaque explosion est animée, même celle qui termine la partie", () => {
  const client = require("node:fs").readFileSync(require("node:path").join(__dirname, "bombe.js"), "utf8");
  // L'animation dépend de l'événement seul, plus du champ holderId.
  assert.match(client, /const exploding = event\.type === "explode";/);
  assert.match(client, /const holderId = exploding \? null : state\.holderId;/);
  assert.doesNotMatch(client, /event\.type === "explode" && !state\.holderId/);
  // Élimination : étiquette posée à la fin de l'impact, sans attendre un autre rendu.
  assert.match(client, /node\.insertAdjacentHTML\("beforeend", '<span class="pbb-out-tag">Éliminé<\/span>'\)/);
});

/* ------------------------------------------------------------------ */
/* Transmission et mèche : régressions (audit du 8 décembre)           */

/** Salon privé lancé, première bombe partie. validate : verdict contrôlé par le test. */
async function liveGame({ humans = 2, bots = 0, lives = 2, fuse = 15, validate } = {}) {
  const h = harness({ validateAnswer: validate || (async ({ category, letter, answer }) => ({
    valid: wordsFor(category, letter).some(word => word.toLowerCase() === answer.toLowerCase())
  })) });
  const people = [];
  const host = h.connect();
  const created = await host.call("bomb:create", { name: "P0" });
  people.push({ socket: host, id: created.playerId });
  for (let i = 1; i < humans; i += 1) {
    const socket = h.connect();
    const joined = await socket.call("bomb:join", { code: created.code, name: `P${i}` });
    people.push({ socket, id: joined.playerId });
  }
  for (let i = 0; i < bots; i += 1) await host.call("bomb:addBot", { code: created.code, playerId: created.playerId });
  await host.call("bomb:updateSettings", { code: created.code, playerId: created.playerId, lives, fuseSeconds: fuse });
  await readyAll(created.code, ...people.map(p => [p.socket, p.id]));
  await host.call("bomb:start", { code: created.code, playerId: created.playerId });
  for (let i = 0; i < 20 && !h.state().holderId; i += 1) await h.advance(250);
  const code = created.code;
  const person = id => people.find(p => p.id === id);
  const used = new Set();
  const answer = (id, text) => {
    used.add(String(text).toLowerCase());
    return person(id).socket.call("bomb:answer", { code, playerId: id, answer: text });
  };
  // Un mot pas encore joué pendant cette bombe (sinon « Déjà utilisée »).
  const goodWord = () => wordsFor(h.state().category, h.state().letter).find(word => !used.has(word.toLowerCase()));
  return { h, code, people, person, answer, goodWord };
}

const explodeEvents = h => h.broadcasts()
  .filter(b => b.event === "bomb:state" && b.data.lastEvent?.type === "explode")
  .map(b => b.data.lastEvent)
  .filter((e, i, all) => all.findIndex(o => o.bombId === e.bombId && o.at === e.at) === i);

test("mèche : ne repart pas à zéro quand la bombe passe, explosion à l'heure exacte, une seule fois", async () => {
  const g = await liveGame({ humans: 3 });
  const start = g.h.state();
  const fuseEndsAt = start.fuseEndsAt;
  assert.equal(start.fuseMs, 15_000);
  await g.h.advance(2_000);
  const res = await g.answer(start.holderId, g.goodWord());
  assert.equal(res.accepted, true);
  assert.equal(g.h.state().fuseEndsAt, fuseEndsAt, "même heure d'explosion après la passe");
  assert.notEqual(g.h.state().holderId, start.holderId);
  await g.h.advance(fuseEndsAt - g.h.now() - 1);
  assert.equal(explodeEvents(g.h).length, 0, "pas d'explosion avant la fin");
  await g.h.advance(1);
  const booms = explodeEvents(g.h);
  assert.equal(booms.length, 1);
  assert.equal(booms[0].at, fuseEndsAt, "explosion exactement à la fin de la mèche");
  await g.h.advance(2_000);
  assert.equal(explodeEvents(g.h).length, 1, "jamais deux explosions pour une bombe");
});

test("mèche : aléatoire 15–30 s en partie publique, fixe en salon privé", async () => {
  const h = harness();
  const durations = new Set();
  for (let i = 0; i < 6; i += 1) {
    const s = h.connect();
    await s.call("bomb:quick", { name: `Q${i}` });
  }
  await h.advance(60_000);
  for (let i = 0; i < 40 && h.state().phase === "playing"; i += 1) {
    const s = h.state();
    if (s.fuseMs) durations.add(s.fuseMs);
    await h.advance(5_000);
  }
  assert.ok([...durations].every(ms => ms >= 15_000 && ms <= 30_000));
  assert.ok(durations.size >= 2, "plusieurs durées différentes");
  const g = await liveGame({ humans: 2, fuse: 25 });
  assert.equal(g.h.state().fuseMs, 25_000);
});

test("réponse reçue juste avant la fin : l'explosion attend le verdict (valide → la bombe passe)", async () => {
  let release;
  const g = await liveGame({ humans: 3, validate: () => new Promise(resolve => { release = resolve; }) });
  const s = g.h.state();
  const answerer = s.holderId;
  await g.h.advance(s.fuseEndsAt - g.h.now() - 300);
  const pending = g.answer(answerer, g.goodWord());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(g.h.state().checking, true);
  await g.h.advance(1_500); // la mèche est finie, la vérification continue
  assert.equal(explodeEvents(g.h).length, 0, "pas d'explosion tant que le verdict n'est pas connu");
  release({ valid: true });
  const res = await pending;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(res.accepted, true, "la réponse envoyée à temps compte");
  const passed = g.h.state();
  assert.notEqual(passed.holderId, answerer, "la bombe a quitté celui qui a répondu à temps");
  assert.equal(passed.fuseEndsAt, g.h.now() + 3_000, "le nouveau porteur a ses 3 s même mèche consumée");
  assert.equal(explodeEvents(g.h).length, 0);
  await g.h.advance(3_000);
  const booms = explodeEvents(g.h);
  assert.equal(booms.length, 1);
  assert.equal(booms[0].playerId, passed.holderId);
  assert.equal(booms[0].at, passed.fuseEndsAt);
  assert.equal(g.h.state().holderId, null);
});

test("réponse reçue juste avant la fin mais refusée : explosion sur celui qui a répondu", async () => {
  let release;
  const g = await liveGame({ humans: 2, validate: () => new Promise(resolve => { release = resolve; }) });
  const s = g.h.state();
  await g.h.advance(s.fuseEndsAt - g.h.now() - 200);
  const pending = g.answer(s.holderId, g.goodWord());
  await g.h.advance(800);
  release({ valid: false, reason: "test" });
  const res = await pending;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(res.accepted, false);
  const booms = explodeEvents(g.h);
  assert.equal(booms.length, 1);
  assert.equal(booms[0].playerId, s.holderId);
});

test("vérification qui ne répond jamais : explosion forcée après le délai de grâce, une seule", async () => {
  const g = await liveGame({ humans: 2, validate: () => new Promise(() => {}) });
  const s = g.h.state();
  await g.h.advance(s.fuseEndsAt - g.h.now() - 100);
  const pending = g.answer(s.holderId, g.goodWord());
  await g.h.advance(100 + 6_999);
  assert.equal(explodeEvents(g.h).length, 0);
  await g.h.advance(1);
  assert.equal(explodeEvents(g.h).length, 1);
  assert.equal(explodeEvents(g.h)[0].playerId, s.holderId);
  void pending;
});

test("transmission : jamais rendue à celui qui répond quand les autres sont momentanément déconnectés", async () => {
  const g = await liveGame({ humans: 3 });
  const holder = g.h.state().holderId;
  for (const p of g.people.filter(p => p.id !== holder)) p.socket.emit("disconnect");
  const res = await g.answer(holder, g.goodWord());
  assert.equal(res.accepted, true);
  const s = g.h.state();
  assert.notEqual(s.holderId, holder, "la bombe va à un autre survivant (règle : vivant même déconnecté)");
  assert.equal(s.players.find(p => p.id === s.holderId).eliminated, false);
});

test("transmission : un joueur qui part pendant la pause d'explosion ne reçoit jamais la bombe", async () => {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const g = await liveGame({ humans: 4, lives: 2 });
    const s = g.h.state();
    const order = s.players.map(p => p.id);
    const victim = s.holderId;
    const expectedNext = order[(order.indexOf(victim) + 1) % order.length];
    await g.h.advance(s.fuseEndsAt - g.h.now() + 10);
    assert.equal(g.h.state().lastEvent.type, "explode");
    // Le joueur qui devait recevoir la prochaine bombe s'en va pendant la pause.
    const leaving = g.person(expectedNext);
    await leaving.socket.call("bomb:leave", { code: g.code, playerId: expectedNext });
    await g.h.advance(3_300);
    const next = g.h.state();
    assert.equal(next.lastEvent.type, "bomb");
    assert.notEqual(next.holderId, expectedNext);
    assert.equal(next.players.find(p => p.id === next.holderId).eliminated, false);
    return;
  }
});

test("transmission : le porteur qui quitte n'est plus affiché porteur, la bombe repart chez un présent", async () => {
  const g = await liveGame({ humans: 3 });
  const holder = g.h.state().holderId;
  await g.person(holder).socket.call("bomb:leave", { code: g.code, playerId: holder });
  let s = g.h.state();
  assert.equal(s.holderId, null, "plus de porteur dès le départ");
  assert.equal(s.fuseEndsAt, 0);
  await g.h.advance(900);
  s = g.h.state();
  assert.equal(s.lastEvent.type, "bomb");
  assert.notEqual(s.holderId, holder);
  assert.equal(s.players.find(p => p.id === s.holderId).eliminated, false);
});

test("deux derniers : le vainqueur qui quitte pendant la pause finale reste le vainqueur", async () => {
  const g = await liveGame({ humans: 2, lives: 1 });
  const s = g.h.state();
  const winner = s.players.find(p => p.id !== s.holderId).id;
  await g.h.advance(s.fuseEndsAt - g.h.now() + 10);
  assert.equal(g.h.state().lastEvent.type, "explode");
  await g.person(winner).socket.call("bomb:leave", { code: g.code, playerId: winner });
  await g.h.advance(3_300);
  // Le salon peut avoir été fermé (plus d'humain) : on lit le dernier état diffusé.
  const end = g.h.state();
  assert.equal(end.phase, "finished");
  assert.equal(end.winnerId, winner);
});

test("bots : une réponse refusée est retentée, comme pour un humain", async () => {
  const BOT_MAX_THINK_MS = 2_200 + 5_500 + 12_000; // délai maximal d'un bot (voir scheduleBot)
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const calls = [];
    let g;
    g = await liveGame({ humans: 1, bots: 1, fuse: 30, validate: async ({ category, letter, answer }) => {
      calls.push(g.h.now());
      const known = wordsFor(category, letter).some(word => word.toLowerCase() === answer.toLowerCase());
      return { valid: known && calls.length > 1 }; // 1re réponse du bot refusée
    } });
    const s = g.h.state();
    if (s.players.find(p => p.id === s.holderId)?.name === "P0") continue; // on veut le bot en premier porteur
    await g.h.advance(s.fuseEndsAt - g.h.now() + 10);
    assert.ok(calls.length >= 1, "le bot a répondu");
    const refusedAt = calls[0];
    const fuseEnd = s.fuseEndsAt;
    if (calls.length >= 2) {
      assert.ok(g.h.broadcasts().some(b => b.data?.lastEvent?.type === "pass" && b.data.lastEvent.playerId === s.holderId), "2e réponse acceptée : la bombe passe");
    } else {
      assert.ok(fuseEnd - refusedAt < BOT_MAX_THINK_MS, "sans 2e essai, seulement si la mèche finissait avant son délai de réflexion");
    }
    return;
  }
  assert.fail("le bot n'a jamais tenu la première bombe");
});

test("client : heure serveur lissée (meilleur échantillon), événements distingués par type et bombe", () => {
  const client = require("node:fs").readFileSync(require("node:path").join(__dirname, "bombe.js"), "utf8");
  assert.match(client, /function syncClock\(serverNow\)/);
  assert.match(client, /sample > clockOffset/);
  assert.match(client, /syncClock\(next\.serverNow\);/);
  assert.match(client, /const eventKey = event \? `\$\{event\.type\}:\$\{event\.bombId \|\| 0\}:\$\{event\.at\}` : "";/);
});

test("client : deux joueurs aux latences différentes voient le même temps restant", () => {
  const vm = require("node:vm");
  const client = require("node:fs").readFileSync(require("node:path").join(__dirname, "bombe.js"), "utf8");
  const start = client.indexOf("  let clockOffset = 0;");
  const end = client.indexOf("  function fuseFraction()");
  const code = client.slice(start, end);
  function player(localSkewMs, latencies) {
    let local = 0;
    const ctx = { Date: { now: () => local + localSkewMs }, Number, Math };
    vm.runInNewContext(code + ";this.sync = syncClock; this.offset = () => clockOffset;", ctx);
    let server = 1_000_000;
    for (const latency of latencies) {
      // Message émis à « server », reçu « latency » ms plus tard.
      local = server + latency;
      ctx.sync(server);
      server += 500;
    }
    local = server; // instant de lecture commun
    return { remaining: fuseEndsAt => fuseEndsAt - (ctx.Date.now() + ctx.offset()) };
  }
  const fuseEndsAt = 1_020_000;
  const fast = player(-3_000, [20, 25, 18, 30, 22]);
  const slow = player(7_000, [40, 900, 35, 45, 1_200]); // horloge décalée, dernier message très lent
  const a = fast.remaining(fuseEndsAt);
  const b = slow.remaining(fuseEndsAt);
  assert.ok(Math.abs(a - b) <= 40, `écart ${Math.abs(a - b)} ms`);
});

/* ------------------------------------------------------------------ */
/* Protection de 3 s à la transmission (règle validée le 8 décembre)    */

test("protection 3 s : appliquée seulement s'il reste moins de 3 s, mèche jamais relancée", async () => {
  const g = await liveGame({ humans: 3, fuse: 15 });
  const s = g.h.state();
  const fuseEndsAt = s.fuseEndsAt;
  // Passe avec 10 s restantes : heure d'explosion inchangée.
  await g.h.advance(5_000);
  assert.equal((await g.answer(s.holderId, g.goodWord())).accepted, true);
  assert.equal(g.h.state().fuseEndsAt, fuseEndsAt);
  assert.equal(g.h.state().fuseMs, 15_000, "durée de la mèche inchangée");
  // Passe avec 1 s restante : repoussée à +3 s, pas à +15 s.
  await g.h.advance(fuseEndsAt - g.h.now() - 1_000);
  const passAt = g.h.now();
  assert.equal((await g.answer(g.h.state().holderId, g.goodWord())).accepted, true);
  assert.equal(g.h.state().fuseEndsAt, passAt + 3_000);
  assert.equal(g.h.state().fuseMs, 15_000);
  // Explosion exactement à la fin de la protection, une seule fois.
  await g.h.advance(2_999);
  assert.equal(explodeEvents(g.h).length, 0);
  await g.h.advance(1);
  assert.equal(explodeEvents(g.h).length, 1);
  assert.equal(explodeEvents(g.h)[0].at, passAt + 3_000);
  await g.h.advance(10_000);
  assert.equal(explodeEvents(g.h).filter(e => e.bombId === s.bombId).length, 1, "jamais deux explosions");
});

test("protection 3 s : passes en chaîne pendant la protection, chaque porteur a ses 3 s", async () => {
  const g = await liveGame({ humans: 4, fuse: 15 });
  const s = g.h.state();
  await g.h.advance(s.fuseEndsAt - g.h.now() - 500);
  for (let i = 0; i < 4; i += 1) {
    const at = g.h.now();
    assert.equal((await g.answer(g.h.state().holderId, g.goodWord())).accepted, true);
    assert.equal(g.h.state().fuseEndsAt, at + 3_000);
    await g.h.advance(1_200);
  }
  assert.equal(explodeEvents(g.h).length, 0);
  const last = g.h.state();
  await g.h.advance(last.fuseEndsAt - g.h.now());
  assert.equal(explodeEvents(g.h).length, 1);
  assert.equal(explodeEvents(g.h)[0].playerId, last.holderId);
});

test("protection 3 s : réponse du nouveau porteur en vérification à la fin de sa protection", async () => {
  let release = null;
  let slow = false;
  const g = await liveGame({ humans: 3, validate: ({ category, letter, answer }) => {
    const valid = wordsFor(category, letter).some(word => word.toLowerCase() === answer.toLowerCase());
    if (!slow) return Promise.resolve({ valid });
    return new Promise(resolve => { release = () => resolve({ valid }); });
  } });
  const s = g.h.state();
  await g.h.advance(s.fuseEndsAt - g.h.now() - 200);
  assert.equal((await g.answer(s.holderId, g.goodWord())).accepted, true);
  const second = g.h.state();
  // Le nouveau porteur répond 0,1 s avant la fin de sa protection ; la vérification dure 2 s.
  await g.h.advance(second.fuseEndsAt - g.h.now() - 100);
  slow = true;
  const pending = g.answer(second.holderId, g.goodWord());
  await g.h.advance(2_000);
  assert.equal(explodeEvents(g.h).length, 0, "l'explosion attend le verdict");
  release();
  assert.equal((await pending).accepted, true);
  await new Promise(resolve => setImmediate(resolve));
  const third = g.h.state();
  assert.notEqual(third.holderId, second.holderId);
  assert.equal(third.fuseEndsAt, g.h.now() + 3_000, "le 3e porteur a aussi ses 3 s");
  await g.h.advance(3_000);
  assert.equal(explodeEvents(g.h).length, 1);
  assert.equal(explodeEvents(g.h)[0].playerId, third.holderId);
});

test("protection 3 s : identique en partie publique et pour un bot qui reçoit la bombe", async () => {
  const h = harness();
  for (let i = 0; i < 2; i += 1) await h.connect().call("bomb:quick", { name: `Q${i}` });
  await h.advance(60_000); // complétée par des bots puis lancée
  let checked = 0;
  for (let i = 0; i < 400 && h.state().phase === "playing"; i += 1) {
    await h.advance(250);
    const passes = h.broadcasts().filter(b => b.data?.lastEvent?.type === "pass" && b.data.lastEvent.at === b.data.serverNow);
    checked = passes.length;
    for (const b of passes) assert.ok(b.data.fuseEndsAt - b.data.lastEvent.at >= 3_000, "au moins 3 s pour le nouveau porteur");
  }
  assert.ok(checked > 0, "des passes ont eu lieu");
});
