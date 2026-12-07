"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createBombMode, categoriesForLetter, wordsFor, BOMB_LETTERS, START_LIVES } = require("./bomb-mode.js");

// Faux Socket.IO et fausses minuteries : on avance le temps à la main.
function harness({ validateAnswer } = {}) {
  let clock = 1_000_000;
  const timers = new Map();
  let nextTimer = 1;
  const io = new EventEmitter();
  const broadcasts = [];
  io.to = () => ({ emit: (event, data) => broadcasts.push({ event, data }) });
  io.sockets = { sockets: new Map() };

  const mode = createBombMode(io, {
    validateAnswer: validateAnswer || (async ({ category, answer }) => ({
      valid: wordsFor(category, answer.charAt(0).toUpperCase()).some(word => word.toLowerCase() === answer.toLowerCase())
    })),
    now: () => clock,
    setTimer: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, at: clock + Math.max(0, ms) }); return id; },
    clearTimer: id => timers.delete(id)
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
  return { mode, connect, advance, state };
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
  await bob.call("bomb:join", { code: created.code, name: "Bob" });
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
  await alice.call("bomb:start", { code: created.code, playerId: created.playerId });
  await h.advance(3000);
  await bob.call("bomb:leave", { code: created.code, playerId: joined.playerId });
  const s = h.state();
  assert.equal(s.phase, "finished");
  assert.equal(s.winnerId, created.playerId);
});

test("le bouton Bombe lance une recherche publique complétée par des bots", async () => {
  const h = harness();
  const alice = h.connect();
  const res = await alice.call("bomb:quick", { name: "Alice", avatar: "/a1.webp" });
  assert.equal(res.ok, true);
  assert.equal(res.state.mode, "quick");
  assert.ok(res.state.quickStartsAt > 0);

  // Un deuxième vrai joueur rejoint la même recherche.
  const bob = h.connect();
  const second = await bob.call("bomb:quick", { name: "Bob" });
  assert.equal(second.code, res.code);

  // Pas de bouton « Lancer » ni de bots manuels en public.
  assert.equal((await alice.call("bomb:start", { code: res.code, playerId: res.playerId })).ok, false);
  assert.equal((await alice.call("bomb:addBot", { code: res.code, playerId: res.playerId })).ok, false);

  await h.advance(9_000);
  const s = h.state();
  assert.equal(s.phase, "playing");
  assert.ok(s.players.length >= 4 && s.players.length <= 6, `${s.players.length} joueurs`);
  assert.ok(s.players.every(p => p.isBot === false), "les bots ne sont pas signalés en public");
  assert.equal(new Set(s.players.map(p => p.name)).size, s.players.length, "noms uniques");

  // Une partie publique en cours n'accepte pas de nouveaux joueurs : nouvelle recherche.
  const carol = h.connect();
  const third = await carol.call("bomb:quick", { name: "Carol" });
  assert.notEqual(third.code, res.code);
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
