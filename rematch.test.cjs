"use strict";

// Revanche de fin de partie : vote serveur de 10 s, lancement unique,
// passage par la recherche rapide existante (quick-match-v2 → startGroup).
const test = require("node:test");
const assert = require("node:assert/strict");
const { createRematchManager, REMATCH_WINDOW_MS } = require("./rematch-v1.js");
const installQuickMatch = require("./quick-match-v2.js");

const token = n => String(n).repeat(48).slice(0, 48).replace(/[^a-f0-9]/g, "a");

function fakeSocket(id) {
  const sent = [];
  return {
    id, connected: true, data: {}, sent,
    emit(event, payload) { sent.push([event, payload]); },
    on() {}
  };
}

/** Monde de test : salons, sockets, minuteries manuelles. */
function world({ players = 4, startGroup } = {}) {
  let clock = 1_000_000;
  const timers = [];
  const rooms = new Map();
  const sockets = new Map();
  const emitted = [];
  const finished = {
    code: "OLD01", phase: "finished", mode: "quick",
    players: Array.from({ length: players }, (_, i) => {
      const socket = fakeSocket("s" + i);
      sockets.set(socket.id, socket);
      return {
        id: "p" + i, name: "Joueur" + i, avatar: "a" + i, isBot: false, connected: true,
        socketId: socket.id, walletToken: token(i + 1), score: 10 - i, answers: { 0: { Pays: "Bénin" } }
      };
    })
  };
  rooms.set(finished.code, finished);
  const leaves = [];
  const groups = [];
  const manager = createRematchManager({
    getRoom: code => rooms.get(code),
    allRooms: () => rooms.values(),
    emitRoom: room => emitted.push(room.code),
    emitTo: (socket, event, payload) => socket.emit(event, payload),
    socketFor: player => sockets.get(player.socketId),
    profileFor: player => ({ name: player.name, avatar: player.avatar, walletToken: player.walletToken }),
    leaveFinishedRoom: async (socket, code, playerId) => {
      leaves.push(playerId);
      const room = rooms.get(code);
      room.players = room.players.filter(player => player.id !== playerId);
    },
    startGroup: startGroup || (async (list, { prepare }) => {
      groups.push(list.map(item => item.player.id));
      const joined = [];
      for (const item of list) {
        await prepare({ socket: item.socket, item });
        joined.push({ item });
      }
      return { joined, refused: [], code: "NEW01" };
    }),
    now: () => clock,
    setTimer: (fn, delay) => { const timer = { fn, at: clock + delay, done: false }; timers.push(timer); return timer; },
    clearTimer: timer => { if (timer) timer.done = true; }
  });
  const runTimers = async () => {
    for (const timer of timers.filter(t => !t.done && t.at <= clock)) {
      timer.done = true;
      await timer.fn();
    }
    await new Promise(resolve => setImmediate(resolve));
  };
  return {
    manager, rooms, sockets, finished, emitted, leaves, groups, timers,
    player: i => finished.players.find(p => p.id === "p" + i),
    advance: async ms => { clock += ms; await runTimers(); },
    flush: runTimers
  };
}

test("le premier « Rejouer » ouvre un vote serveur de 10 s visible par tous", () => {
  const w = world();
  const res = w.manager.join(w.finished, w.player(0));
  assert.equal(res.ok, true);
  assert.equal(REMATCH_WINDOW_MS, 10_000);
  const snap = w.manager.snapshot(w.finished);
  assert.equal(snap.status, "open");
  assert.deepEqual(snap.accepted, ["p0"]);
  assert.equal(snap.acceptedCount, 1);
  assert.equal(snap.total, 4);
  assert.equal(snap.deadline - 1_000_000, 10_000);
  assert.ok(w.emitted.length >= 1, "les autres joueurs reçoivent la mise à jour");
});

test("double clic / événement répété : une seule inscription, un seul compte à rebours", () => {
  const w = world();
  w.manager.join(w.finished, w.player(1));
  const again = w.manager.join(w.finished, w.player(1));
  assert.equal(again.ok, true);
  assert.equal(again.already, true);
  assert.equal(w.manager.snapshot(w.finished).acceptedCount, 1);
  assert.equal(w.timers.filter(t => !t.done).length, 1);
});

test("une partie des joueurs accepte : seuls eux sont regroupés, à la fin des 10 s", async () => {
  const w = world();
  w.manager.join(w.finished, w.player(0));
  await w.advance(4000);
  w.manager.join(w.finished, w.player(2));
  w.manager.join(w.finished, w.player(3));
  await w.advance(5999);
  assert.equal(w.groups.length, 0, "rien avant la fin du compte à rebours");
  await w.advance(1);
  assert.deepEqual(w.groups, [["p0", "p2", "p3"]]);
  assert.deepEqual(w.leaves, ["p0", "p2", "p3"], "ils quittent proprement l'ancien salon");
  assert.deepEqual(w.finished.players.map(p => p.id), ["p1"], "le joueur qui n'a pas accepté reste");
  assert.equal(w.manager.snapshot(w.finished).status, "done");
  assert.equal(w.manager.snapshot(w.finished).lastResult.joined, 3);
});

test("un seul joueur accepte : il part seul dans un nouveau salon public", async () => {
  const w = world();
  w.manager.join(w.finished, w.player(2));
  await w.advance(10_000);
  assert.deepEqual(w.groups, [["p2"]]);
});

test("tous les joueurs acceptent : lancement immédiat, sans attendre la fin", async () => {
  const w = world();
  for (let i = 0; i < 4; i++) w.manager.join(w.finished, w.player(i));
  await w.flush();
  assert.deepEqual(w.groups, [["p0", "p1", "p2", "p3"]]);
});

test("personne n'accepte : aucun vote, aucun salon", async () => {
  const w = world();
  await w.advance(60_000);
  assert.equal(w.groups.length, 0);
  assert.equal(w.manager.snapshot(w.finished).status, "idle");
});

test("départ ou perte de connexion pendant le compte à rebours : exclu du groupe", async () => {
  const w = world();
  for (const i of [0, 1, 2]) w.manager.join(w.finished, w.player(i));
  // p1 revient à l'accueil (sorti du salon terminé), p2 perd sa connexion.
  w.finished.players = w.finished.players.filter(p => p.id !== "p1");
  w.player(2).connected = false;
  w.sockets.get("s2").connected = false;
  assert.equal(w.manager.snapshot(w.finished).acceptedCount, 1);
  await w.advance(10_000);
  assert.deepEqual(w.groups, [["p0"]]);
});

test("tous les inscrits partis avant la fin : aucun salon créé", async () => {
  const w = world();
  w.manager.join(w.finished, w.player(0));
  w.player(0).connected = false;
  await w.advance(10_000);
  assert.equal(w.groups.length, 0);
  assert.equal(w.manager.snapshot(w.finished).status, "none");
});

test("fins simultanées (minuterie + appel répété) : un seul lancement", async () => {
  const w = world();
  w.manager.join(w.finished, w.player(0));
  const id = w.manager.snapshot(w.finished).id;
  await Promise.all([w.manager.launch("OLD01", id), w.manager.launch("OLD01", id), w.advance(10_000)]);
  assert.equal(w.groups.length, 1);
});

test("inscription refusée pendant la préparation et dans deux revanches à la fois", async () => {
  let release;
  const w = world({ startGroup: () => new Promise(resolve => { release = resolve; }) });
  w.manager.join(w.finished, w.player(0));
  const pending = w.advance(10_000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.manager.snapshot(w.finished).status, "launching");
  assert.equal(w.manager.join(w.finished, w.player(1)).ok, false);
  release({ joined: [], refused: [] });
  await pending;

  const w2 = world();
  const other = { code: "OLD02", phase: "finished", players: [{ ...w2.player(0), id: "x0", socketId: "s0" }] };
  w2.rooms.set(other.code, other);
  assert.equal(w2.manager.join(w2.finished, w2.player(0)).ok, true);
  const second = w2.manager.join(other, other.players[0]);
  assert.equal(second.ok, false);
  assert.match(second.error, /autre revanche/);
});

test("refus individuel (ex. plus de vie) : message au joueur, il reste sur l'écran final", async () => {
  const w = world({
    startGroup: async list => ({ joined: [{ item: list[0] }], refused: [{ item: list[1], error: "Tu n’as plus de vie pour une partie rapide." }], code: "NEW01" })
  });
  w.manager.join(w.finished, w.player(0));
  w.manager.join(w.finished, w.player(1));
  await w.advance(10_000);
  assert.deepEqual(w.sockets.get("s1").sent.find(([event]) => event === "rematch:error")?.[1], { message: "Tu n’as plus de vie pour une partie rapide." });
});

test("phase non terminée, bot ou profil invalide : refusé", () => {
  const w = world();
  assert.equal(w.manager.join({ ...w.finished, phase: "scoreboard" }, w.player(0)).ok, false);
  const bot = { id: "b", isBot: true, connected: true };
  w.finished.players.push(bot);
  assert.equal(w.manager.join(w.finished, bot).ok, false);
  w.player(0).walletToken = "x";
  assert.equal(w.manager.join(w.finished, w.player(0)).ok, false);
});

/* ---------- Intégration avec la vraie recherche rapide ---------- */

function quickWorld() {
  const rooms = new Map();
  let seq = 0;
  const quick = installQuickMatch({
    io: { on() {} },
    eligible: async (_socket, profile) => {
      if (profile.noLives) throw new Error("Tu n’as plus de vie pour une partie rapide.");
      return profile;
    },
    admit(entry, peers, options = {}) {
      assert.equal(options.newRoom, true, "la revanche demande toujours un salon neuf");
      let room;
      if (!peers.length) {
        room = { code: "Q" + (++seq), mode: "quick", phase: "lobby", players: [], createdAt: Date.now() };
        rooms.set(room.code, room);
      } else {
        room = rooms.get(peers[0].code);
      }
      const player = { id: "n" + room.players.length, name: entry.profile.name, avatar: entry.profile.avatar, walletToken: entry.profile.walletToken, score: 0, answers: {} };
      room.players.push(player);
      entry.code = room.code;
      entry.playerId = player.id;
      return { ok: true, code: room.code, playerId: player.id, state: { code: room.code, phase: "lobby" } };
    },
    minSearchMs: 60_000,
    autoReady: true
  });
  return { quick, rooms };
}

test("intégration : un seul nouveau salon public, nouvelle recherche, rien de l'ancienne partie", async () => {
  const { quick, rooms } = quickWorld();
  const w = world({ startGroup: (list, options) => quick.startGroup(list, options) });
  for (const i of [0, 1, 3]) w.manager.join(w.finished, w.player(i));
  await w.advance(10_000);

  assert.equal(rooms.size, 1, "un seul salon créé");
  const [room] = rooms.values();
  assert.equal(room.mode, "quick");
  assert.equal(room.phase, "lobby", "la recherche publique commence");
  assert.deepEqual(room.players.map(p => p.name), ["Joueur0", "Joueur1", "Joueur3"], "pseudos conservés");
  assert.deepEqual(room.players.map(p => p.avatar), ["a0", "a1", "a3"], "avatars conservés");
  assert.ok(room.players.every(p => p.score === 0 && Object.keys(p.answers).length === 0), "ni scores ni réponses repris");
  for (const id of ["s0", "s1", "s3"]) {
    const matched = w.sockets.get(id).sent.find(([event]) => event === "quick:matched");
    assert.equal(matched?.[1].code, room.code, `${id} est envoyé dans le nouveau salon`);
    assert.ok(w.sockets.get(id).sent.some(([event]) => event === "quick:ready-state"), "la recherche est diffusée");
  }
  assert.equal(quick.snapshotByCode(room.code).count, 3);
  assert.equal(w.sockets.get("s2").sent.some(([event]) => event === "quick:matched"), false);

  // Clic répété après coup : le vote est terminé, rien n'est recréé.
  await w.advance(10_000);
  assert.equal(rooms.size, 1);
  quick.close();
});

test("intégration : un joueur déjà en recherche ne peut pas entrer dans la revanche", async () => {
  const { quick, rooms } = quickWorld();
  const a = fakeSocket("a"), b = fakeSocket("b");
  const first = await quick.startGroup([{ socket: a, profile: { name: "A", walletToken: token(1) } }]);
  assert.equal(first.joined.length, 1);
  const second = await quick.startGroup([
    { socket: a, profile: { name: "A", walletToken: token(1) } },
    { socket: b, profile: { name: "B", walletToken: token(2), noLives: true } }
  ]);
  assert.equal(second.joined.length, 0);
  assert.equal(second.refused.length, 2);
  assert.equal(rooms.size, 1);
  quick.close();
});
