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
  const victim = h.state().holderId;
  await h.advance(30_500);
  let s = h.state();
  assert.ok(["explode", "bomb"].includes(s.lastEvent.type));
  assert.equal(s.players.find(p => p.id === victim).lives, START_LIVES - 1);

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
