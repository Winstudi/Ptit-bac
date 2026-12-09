"use strict";
/*
 * Simulateur de parties Classiques (lancé par classic-simulation.test.cjs
 * dans un processus séparé) : vrai server.js, horloge simulée, Socket.IO /
 * Express / PostgreSQL remplacés en mémoire, joueurs humains scriptés.
 *
 *   node classic-simulation-runner.cjs <copie du serveur> <graine> <parties par config>
 *
 * Écrit sur la sortie standard une ligne JSON : { games, stats, issues }.
 * Sans PostgreSQL, une partie publique ne peut pas prélever les vies : le
 * simulateur vérifie alors que le salon est fermé proprement (retour à
 * l'accueil) au lieu de rester bloqué en recherche.
 */
const SERVER_DIR = process.argv[2];
let seed = Number(process.argv[3] || 1);
const RUNS = Number(process.argv[4] || 1);
process.env.DATABASE_URL = ""; process.env.OPENAI_API_KEY = ""; process.env.NODE_ENV = "test"; process.env.PORT = "0";
process.env.PTITBAC_WALLET_FILE = require("node:path").join(SERVER_DIR, "wallets.json");
process.env.PTITBAC_ROOM_FILE = require("node:path").join(SERVER_DIR, "rooms.json");
// ---- Horloge simulée (remplace timers et Date avant le chargement du serveur)
(() => {})();
// Horloge simulée : remplace timers et Date AVANT de charger le serveur.
const realImmediate = setImmediate;
const RealDate = Date;
let now = RealDate.UTC(2026, 11, 9, 10, 0, 0);
let seq = 1;
const timers = new Map();
class FakeDate extends RealDate {
  constructor(...a) { if (!a.length) super(now); else super(...a); }
  static now() { return now; }
}
FakeDate.UTC = RealDate.UTC; FakeDate.parse = RealDate.parse;
function make(fn, ms, args, interval) {
  const id = seq++;
  const t = { id, at: now + Math.max(0, Number(ms) || 0), fn, args, interval: interval ? Math.max(1, Number(ms) || 1) : 0 };
  timers.set(id, t);
  const handle = { id, unref() { return handle; }, ref() { return handle; }, hasRef() { return true; }, refresh() { t.at = now + (Number(ms) || 0); return handle; }, [Symbol.toPrimitive]() { return id; } };
  return handle;
}
const clear = h => { if (h != null) timers.delete(typeof h === "object" ? h.id : Number(h)); };
global.Date = FakeDate;
global.setTimeout = (fn, ms, ...args) => make(fn, ms, args, false);
global.setInterval = (fn, ms, ...args) => make(fn, ms, args, true);
global.clearTimeout = clear; global.clearInterval = clear;
const flush = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise(r => realImmediate(r)); };
async function advance(ms) {
  const target = now + ms;
  for (;;) {
    let next = null;
    for (const t of timers.values()) if (t.at <= target && (!next || t.at < next.at || (t.at === next.at && t.id < next.id))) next = t;
    if (!next) break;
    now = Math.max(now, next.at);
    if (next.interval) next.at = now + next.interval; else timers.delete(next.id);
    try { next.fn(...(next.args || [])); } catch (e) { (global.__simErrors ||= []).push(String(e && e.stack || e)); }
    await flush();
  }
  now = target;
  await flush();
}
const clock = { advance, flush, now: () => now, timers };

// ---- Express / Socket.IO / PostgreSQL en mémoire
// Remplace express / socket.io / pg (absents en local) pour piloter le vrai server.js.
const Module = require("module");
const { EventEmitter } = require("events");
const sockets = new Map();
let connectionHandlers = [];
class FakeSocket extends EventEmitter {
  constructor(id) {
    super(); this.id = id; this.connected = true; this.data = {}; this.rooms = new Set([id]);
    this.sent = []; this.handshake = { address: "127.0.0.1", headers: {} }; this.conn = { remoteAddress: "127.0.0.1" };
    this.middlewares = [];
  }
  use(fn) { this.middlewares.push(fn); }
  onAny() {} prependAny() {}
  join(r) { this.rooms.add(r); } leave(r) { this.rooms.delete(r); }
  emit(event, ...args) { this.sent.push([event, ...args]); return true; }
  timeout() { return this; }
  disconnect() { this.connected = false; super.emit("disconnect"); }
  // le client appelle : socket.call(event, payload) → réponse du serveur
  call(event, payload) {
    return new Promise(resolve => {
      const listeners = this.listeners(event);
      const run = () => listeners.forEach(fn => fn(payload, resolve));
      let i = 0; const next = err => { if (err) return resolve({ ok:false, error:err.message }); const mw = this.middlewares[i++]; if (!mw) return run(); mw([event, payload, resolve], next); };
      next();
      setTimeout(() => resolve(undefined), 200);
    });
  }
}
const io = {
  on(ev, fn) { if (ev === "connection") connectionHandlers.push(fn); },
  use() {}, engine: { on() {} }, of() { return { setMaxListeners() {}, on: (e, fn) => io.on(e, fn), use() {}, sockets }; },
  to(id) { return { emit: (...a) => { for (const s of sockets.values()) if (s.rooms.has(id)) s.sent.push(a); } }; },
  in(id) { return this.to(id); },
  sockets: { sockets, adapter: { rooms: new Map() } },
  emit() {}
};
function connect(id) { const s = new FakeSocket(id); sockets.set(id, s); for (const h of connectionHandlers) h(s); return s; }
const fakeApp = () => { const app = (req, res) => {}; for (const m of ["use","get","post","set","disable","enable","listen","all","options","head","put","delete"]) app[m] = () => app; return app; };
const express = Object.assign(fakeApp, { static: () => () => {}, json: () => () => {}, urlencoded: () => () => {}, Router: () => fakeApp() });
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "express") return express;
  if (request === "socket.io") return { Server: function () { return io; } };
  if (request === "pg") return { Pool: function () { throw new Error("pg absent"); } };
  if (request === "http") { const http = origLoad.apply(this, arguments); return { ...http, createServer: () => ({ listen: (p, h, cb) => cb && cb(), address: () => ({ port: 0 }), on() {}, close(cb) { cb && cb(); } }) }; }
  return origLoad.apply(this, arguments);
};


process.chdir(SERVER_DIR);
const origLog = console.log; console.log = () => {}; console.warn = () => {}; console.error = () => {}; console.info = () => {};
require(require("node:path").join(SERVER_DIR, "server.js"));
const say = (...a) => origLog(...a);

const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const ri = n => Math.floor(rnd() * n);
const chance = p => rnd() < p;
let sockSeq = 0;
const TOKEN = i => i.toString(16).padStart(8, "0").repeat(6);

// Appel d'un gestionnaire serveur, réponse récupérée plus tard (horloge simulée).
function act(sock, event, payload) {
  const box = { done: false, res: undefined };
  const fns = sock.listeners(event);
  if (!fns.length) { box.done = true; box.res = { ok: false, error: "aucun gestionnaire" }; return box; }
  (global.__acts ||= []).push([clock.now(), sock.id, event, box]); (global.__actCount ||= {})[event] = ((global.__actCount || {})[event] || 0) + 1; if (global.__acts.length > 4000) global.__acts.shift();
  for (const fn of fns) { try { fn(payload, res => { if (!box.done) { box.done = true; box.res = res; } }); } catch (e) { box.done = true; box.res = { ok: false, error: "EXCEPTION " + e.message }; (global.__simErrors ||= []).push(e.stack); } }
  return box;
}

class Human {
  constructor(name, idx) { this.name = name; this.idx = idx; this.token = TOKEN(idx); this.sock = connect(`s${++sockSeq}`); this.me = null; this.gone = false; this.away = false; this.plan = {}; this.history = []; this.sentAnswers = {}; this.cursor = 0; }
  states() { return this.sock.sent; }
  // Suit la salle courante comme le client (réponse de création/arrivée, quick:matched, rematch:moved).
  sync() {
    const sent = this.sock.sent;
    for (; this.cursor < sent.length; this.cursor++) {
      const [ev, data] = sent[this.cursor];
      if ((ev === "quick:matched" || ev === "rematch:moved") && data?.ok && data.code) {
        this.me = { code: data.code, playerId: data.playerId };
        // Comme le client : l'état fourni avec le déplacement devient l'état courant.
        if (data.state) { this.last = data.state; this.history.push({ at: clock.now(), state: data.state, mine: true }); }
      }
      if (ev === "room:state" && data) {
        this.history.push({ at: clock.now(), state: data, mine: this.me && data.code === this.me.code });
        if (this.me && data.code === this.me.code) this.last = data;
      }
      if (ev === "rematch:error" && data?.left) { this.me = null; this.last = null; }
      // Salon fermé par le serveur (ex. lancement public impossible) : retour à l'accueil.
      if (ev === "room:closed" && data) { this.closed = data.reason || "closed"; this.me = null; this.last = null; }
    }
  }
  reconnectFresh() { this.sock.disconnect(); this.sock = connect(`s${++sockSeq}`); this.cursor = 0; this.away = false; }
}

async function play(cfg) {
  const issues = [];
  const errorsBefore = (global.__simErrors || []).length;
  const humans = [];
  for (let i = 0; i < cfg.humans; i++) humans.push(new Human(`J${i}`, (global.__tok = (global.__tok || 0) + 1)));
  const step = async ms => { await clock.advance(ms); humans.forEach(h => h.sync()); };

  if (cfg.mode === "private") {
    const host = humans[0];
    const c = act(host.sock, "room:create", { name: host.name, avatar: "/a1.webp", walletToken: host.token, rounds: cfg.rounds, duration: cfg.duration, categoryCount: cfg.cats });
    await step(10);
    if (!c.res?.ok) return [`création refusée: ${c.res?.error}`];
    host.me = { code: c.res.code, playerId: c.res.playerId };
    for (const h of humans.slice(1)) {
      const j = act(h.sock, "room:join", { code: c.res.code, name: h.name, avatar: "/a2.webp", walletToken: h.token });
      await step(10);
      if (!j.res?.ok) { issues.push(`arrivée refusée: ${j.res?.error}`); h.gone = true; continue; }
      h.me = { code: c.res.code, playerId: j.res.playerId };
    }
    for (let b = 0; b < cfg.bots; b++) { act(host.sock, "room:addBot", host.me); await step(10); }
    act(host.sock, "room:updateSettings", { ...host.me, rounds: cfg.rounds, duration: cfg.duration, categoryCount: cfg.cats });
    await step(20);
    if (cfg.leaveBeforeStart && humans.length > 2) {
      const h = humans[humans.length - 1]; act(h.sock, "room:leave", h.me); h.gone = true; await step(20);
    }
    for (const h of humans.filter(x => !x.gone)) { act(h.sock, "lobby:setReady", { ...h.me, ready: true }); await step(10); }
    const cd = act(host.sock, "lobby:startCountdown", host.me);
    if (cfg.doubleClick) act(host.sock, "lobby:startCountdown", host.me);
    await step(50);
    if (!cd.res?.ok) return [...issues, `lancement refusé: ${cd.res?.error}`];
  } else {
    const joins = humans.map(h => act(h.sock, "quick:join", { name: h.name, avatar: "/a3.webp", walletToken: h.token }));
    await step(20);
    for (const j of joins) if (j.res && j.res.ok === false) issues.push(`quick:join refusé : ${j.res.error}`);
    await step(50);
    await step(50);
  }

  const T0 = clock.now();
  const phaseSince = new Map();
  let games = 0, rematchDone = false;
  const LIMIT = cfg.mode === "private" ? 30 * 60_000 : 30 * 60_000;
  while (clock.now() - T0 < LIMIT) {
    await step(250);
    const active = humans.filter(h => !h.gone && h.me && h.last);
    if (!active.length) {
      // Recherche publique : on laisse le matchmaking former la partie (2 min max).
      if (cfg.mode === "quick" && clock.now() - T0 < 120_000 && humans.some(h => !h.gone)) continue;
      if (cfg.mode === "quick" && !humans.some(h => h.history.length)) issues.push("recherche publique : aucune partie formée en 2 min");
      if (cfg.mode === "quick" && humans.some(h => h.closed === "match_cancelled")) (global.__stats ||= {}).cancelledQuick = ((global.__stats || {}).cancelledQuick || 0) + 1;
      break;
    }
    for (const h of active) {
      const s = h.last; const me = h.me;
      if (h.away) { if (chance(0.03)) { h.reconnectFresh(); act(h.sock, "room:reconnect", { ...me, walletToken: h.token }); } continue; }
      if (h.phaseKey !== `${s.code}:${s.phase}`) { h.phaseKey = `${s.code}:${s.phase}`; h.phaseSeq = (h.phaseSeq || 0) + 1; }
      const key = `${s.code}:${s.phase}:${s.roundIndex}:${h.phaseSeq}`;
      if (h.plan.key !== key) h.plan = { key, at: clock.now() + 500 + ri(5000), done: 0, typed: false };
      const p = h.plan;
      const isMe = id => id === me.playerId;
      if (clock.now() < p.at) continue;
      // Chaos : départ définitif ou coupure réseau
      if (cfg.chaos && chance(0.004)) { act(h.sock, "game:leave", me); h.gone = true; continue; }
      if (cfg.chaos && chance(0.006)) { h.away = true; h.sock.disconnect(); continue; }
      const twice = (ev, pl) => { const b = act(h.sock, ev, pl); if (cfg.doubleClick && chance(0.5)) act(h.sock, ev, pl); p.box = b; return b; };
      // Action refusée (ex. « occupé ») : comme un vrai joueur, on réessaie un peu plus tard.
      if (p.box && p.box.done && p.box.res && p.box.res.ok === false && !["round:submit"].includes(p.lastEv)) {
        p.retries = (p.retries || 0) + 1; p.box = null; if (p.retries < 8) { p.done = Math.max(0, p.done - 1); p.at = clock.now() + 1000; continue; }
      }
      if (s.phase === "category_selection" && isMe(s.categoryChooserPlayerId) && p.done === 0) {
        if (chance(0.2)) act(h.sock, "game:rerollCategories", me);
        twice("game:confirmCategories", me); p.done = 1;
      } else if (s.phase === "letter_selection" && isMe(s.letterChooserPlayerId)) {
        if (!s.pendingLetter && p.done === 0) { twice("game:spinLetter", me); p.done = 1; p.at = clock.now() + 3600; }
        else if (s.pendingLetter && p.done <= 1 && clock.now() >= p.at) {
          if (chance(0.15) && !p.rerolled) { act(h.sock, "game:rerollLetter", me); p.rerolled = true; p.at = clock.now() + 3600; }
          else { twice("game:confirmLetter", me); p.done = 2; }
        }
      } else if (s.phase === "round" && clock.now() >= Number(s.roundStartsAt || 0) - (s.serverNow - s.serverNow)) {
        const startsIn = Number(s.roundStartsAt || 0) - clock.now();
        if (startsIn > 0) { p.at = clock.now() + startsIn + 50; continue; }
        if (!p.typed) {
          p.typed = true;
          p.style = rnd(); // < .35 rapide, < .7 dernière seconde, < .85 ne valide pas, sinon ne répond pas
          const L = (s.letters || [])[s.roundIndex] || s.letter || "A";
          const sent = {};
          for (const cat of s.categories || []) if (chance(0.8)) { const v = L + "abc" + ri(9); sent[cat] = v; act(h.sock, "answer:update", { ...me, category: cat, value: v }); }
          h.sentAnswers[`${s.code}:${s.roundIndex}`] = sent;
          const endsIn = Number(s.roundEndsAt || 0) - clock.now();
          p.submitAt = p.style < .35 ? clock.now() + 1000 + ri(4000) : p.style < .7 ? clock.now() + Math.max(0, endsIn - 400 - ri(600)) : Infinity;
        }
        if (clock.now() >= p.submitAt && !p.submitted) { p.submitted = true; twice("round:submit", me); }
      } else if (s.phase === "scoreboard" && (s.mode === "quick" || isMe(s.players.find(x => x.isHost)?.id)) && p.done === 0) {
        p.done = 1; twice("game:nextRound", me);
      } else if (s.phase === "finished" && p.done === 0) {
        p.done = 1;
        if (cfg.rematch && chance(0.75)) twice("rematch:join", me);
        else if (chance(0.5)) { act(h.sock, "room:leave", me); h.gone = true; }
      }
    }
    // Fin de la simulation : toutes les parties terminées et plus de revanche en vue
    const states = humans.filter(h => !h.gone && h.last).map(h => h.last);
    if (states.length && states.every(s => s.phase === "finished")) {
      const st = states[0];
      if (!cfg.rematch || rematchDone || (st.rematch?.status === "idle" && clock.now() - (phaseSince.get("fin") || clock.now()) > 15_000)) break;
      if (!phaseSince.has("fin")) phaseSince.set("fin", clock.now());
    } else phaseSince.delete("fin");
    if (states.some(s => s.phase !== "finished") && phaseSince.has("fin")) rematchDone = true;
  }

  // Statistiques de couverture
  const S = (global.__stats ||= { finished: 0, rounds: 0, rematch: 0, quickGames: 0, submits: 0, leaves: 0, reconnects: 0, rerolls: 0 });
  const codes = new Set(); const finishedCodes = new Set(); const roundKeys = new Set();
  for (const h of humans) for (const { state } of h.history) { codes.add(state.code); if (state.phase === "finished") finishedCodes.add(state.code); if (state.phase === "scoreboard") roundKeys.add(state.code + ":" + state.roundIndex); if (state.mode === "quick" && state.phase !== "lobby") S.quickCodes = (S.quickCodes || new Set()).add(state.code); }
  S.finished += finishedCodes.size; S.rounds += roundKeys.size; S.rematch += Math.max(0, codes.size - 1);
  // ---------------- Invariants ----------------
  const ORDER = ["lobby", "category_selection", "letter_selection", "round", "validation", "scoreboard", "finished"];
  const allowed = new Set(["lobby>category_selection", "category_selection>letter_selection", "letter_selection>round", "round>validation", "validation>scoreboard", "scoreboard>category_selection", "scoreboard>finished", "finished>lobby", "round>scoreboard", "validation>finished", "round>finished", "category_selection>finished", "letter_selection>finished", "lobby>finished", "scoreboard>lobby", "round>lobby", "validation>lobby", "category_selection>lobby", "letter_selection>lobby"]);
  for (const h of humans) {
    const byRoom = new Map();
    for (const { at, state } of h.history) { if (!byRoom.has(state.code)) byRoom.set(state.code, []); byRoom.get(state.code).push({ at, state }); }
    for (const [code, list] of byRoom) {
      let prev = null;
      for (const { at, state: s } of list) {
        if (prev && prev.phase !== s.phase) {
          const k = `${prev.phase}>${s.phase}`;
          if (!allowed.has(k)) issues.push(`transition inattendue ${k}`);
          if (prev.phase === "scoreboard" && s.phase === "category_selection" && s.roundIndex !== prev.roundIndex + 1 && s.roundIndex !== prev.roundIndex) issues.push(`manche sautée ${prev.roundIndex}→${s.roundIndex}`);
        }
        if (prev && s.roundIndex < prev.roundIndex && s.phase !== "lobby") issues.push(`retour en arrière de manche ${prev.roundIndex}→${s.roundIndex}`);
        if (s.phase === "finished") {
          const sortedOk = (s.finalRanking || s.ranking || s.players).every((p, i, a) => i === 0 || Number(a[i - 1].score) >= Number(p.score));
          if (!sortedOk && (s.finalRanking || s.ranking)) issues.push("classement final non trié");
        }
        prev = s;
      }
    }
    // Score total = somme des points de chaque manche (dans chaque salle)
    for (const [code, list] of byRoom) {
      const sum = new Map(); const seen = new Set();
      for (const { state: s } of list) {
        if (s.phase !== "scoreboard" || seen.has(s.roundIndex) || !s.lastRoundScores) continue;
        seen.add(s.roundIndex);
        for (const p of s.players) {
          const add = Number(s.lastRoundScores[p.id] ?? 0);
          sum.set(p.id, (sum.get(p.id) || 0) + add);
          if (Number(p.score) !== sum.get(p.id)) { issues.push(`score ≠ somme des manches (${p.isBot ? "bot" : "humain"})`); sum.set(p.id, Number(p.score)); }
        }
      }
      const fin = [...list].reverse().find(x => x.state.phase === "finished")?.state;
      if (fin && seen.size) for (const p of fin.players) if (sum.has(p.id) && Number(p.score) !== sum.get(p.id)) issues.push("score final ≠ dernier tableau des scores");
      if (fin && fin.rounds && seen.size && seen.size !== fin.rounds && !h.gone) {
        const someoneLeft = list.some(x => x.state.players.length < list[0].state.players.length);
        if (!someoneLeft) issues.push(`partie terminée après ${seen.size}/${fin.rounds} manches sans départ`);
      }
    }
    // Réponses envoyées == réponses dans les résultats (si le joueur est resté)
    for (const { state: s } of h.history) {
      if (s.phase !== "scoreboard" || !s.lastRoundResults?.byPlayer) continue;
      const mineId = [...h.history].reverse().find(x => x.state.code === s.code)?.state?.players?.find(p => p.name === h.name)?.id;
      const sent = h.sentAnswers[`${s.code}:${s.roundIndex}`];
      const got = mineId && s.lastRoundResults.byPlayer[mineId];
      if (sent && got && !h.gone) {
        for (const [cat, v] of Object.entries(sent)) if (got[cat] && got[cat].answer !== v) issues.push(`réponse perdue/altérée (${cat})`);
      }
    }
  }
  // Synchronisation : à chaque instant de fin, tous les présents d'une même salle voient la même chose
  const finals = humans.filter(h => !h.gone && h.last);
  const connectedFinals = finals.filter(h => !h.away && h.sock.connected);
  const byCode = new Map();
  for (const h of connectedFinals) { if (!byCode.has(h.last.code)) byCode.set(h.last.code, []); byCode.get(h.last.code).push(h.last); }
  for (const list of byCode.values()) {
    const sig = s => JSON.stringify([s.phase, s.roundIndex, s.players.map(p => [p.id, p.score]).sort()]);
    if (new Set(list.map(sig)).size > 1) { issues.push("joueurs d'une même salle désynchronisés"); if (false && !global.__d) { global.__d = 1; say("DÉSYNC", cfg.label, list.map(s => sig(s) + " t=" + s.serverNow).join("\n   ")); for (const h of connectedFinals) { say("  ", h.name, h.me?.code, "socket", h.sock.id, "salles socket.io:", [...h.sock.rooms].join(",")); say("     actions:", (global.__acts||[]).filter(a => a[1] === h.sock.id && !a[2].startsWith("answer")).slice(-6).map(a => `${(a[0]-T0)/1000}s ${a[2]}→${JSON.stringify(a[3].res)?.slice(0,80)}`).join(" | ")); say("     derniers états:", h.history.slice(-3).map(x => `${(x.at-T0)/1000}s ${x.state.code} ${x.state.phase} rematch=${x.state.rematch?.status}/${x.state.rematch?.acceptedCount} joueurs=${x.state.players.length}`).join(" | ")); } } }
  }
  // Blocage : une salle avec des humains connectés doit avoir fini
  if (cfg.mode === "quick") {
    for (const h of humans) {
      // Bloquée = aucun nouvel état depuis 2 min (une recherche lancée juste avant
      // la fin du scénario n'est pas un blocage).
      const lastSeen = h.history.length ? h.history[h.history.length - 1].at : T0;
      if (!h.gone && h.last && h.last.mode === "quick" && h.last.phase === "lobby" && clock.now() - T0 > 120_000 && clock.now() - lastSeen > 120_000) issues.push("recherche publique bloquée au salon (ni partie ni fermeture)");
    }
  }
  for (const h of finals) {
    // Bloquée = aucun nouvel état depuis 2 min (pas seulement « encore en cours » à la fin de la simulation).
    const lastChange = h.history.length ? h.history[h.history.length - 1].at : T0;
    if (h.last.phase !== "finished" && h.last.phase !== "lobby" && clock.now() - lastChange > 120_000) issues.push(`partie bloquée en « ${h.last.phase} » (manche ${h.last.roundIndex + 1}/${h.last.rounds})`);
  }
  const errs = (global.__simErrors || []).slice(errorsBefore);
  for (const e of errs) issues.push("exception serveur: " + String(e).split("\n")[0]);
  // On nettoie : tout le monde quitte
  for (const h of humans) { try { if (h.me) act(h.sock, "room:leave", h.me); h.sock.disconnect(); } catch {} }
  await clock.advance(60_000);
  return issues;
}

(async () => {
  await clock.advance(1500);
  const configs = [];
  for (const n of [2, 3, 4, 6]) for (const mix of ["humains", "bots", "mixte"]) {
    const humans = mix === "humains" ? n : mix === "bots" ? 1 : Math.max(1, Math.ceil(n / 2));
    configs.push({ label: `privé ${n} ${mix}`, mode: "private", humans, bots: n - humans });
  }
  for (const n of [1, 2, 3]) configs.push({ label: `public ${n} humain(s)`, mode: "quick", humans: n, bots: 0 });
  const tally = new Map(); let games = 0;
  for (const c of configs) for (const variant of ["calme", "chaos", "clics"]) for (let r = 0; r < RUNS; r++) {
    const cfg = { ...c, rounds: [1, 3][ri(2)], duration: [30, 60][ri(2)], cats: [4, 6][ri(2)], chaos: variant === "chaos", doubleClick: variant === "clics", rematch: chance(0.6), leaveBeforeStart: chance(0.2) };
    games++;
    let issues;
    try { issues = await play(cfg); } catch (e) { issues = ["exception simulateur: " + e.message]; }
    for (const i of new Set(issues)) { const k = i; const v = tally.get(k) || { n: 0, ex: `${c.label} ${variant}` }; v.n++; tally.set(k, v); }
  }
  // Fuites de timers : une fois tous les joueurs partis et les salons expirés,
  // il ne doit rester que les intervalles de fond du serveur.
  await clock.advance(2 * 60 * 60_000);
  const leftover = [...clock.timers.values()];
  const S = global.__stats || {};
  say(JSON.stringify({ games, stats: { finished: S.finished, rounds: S.rounds, newRooms: S.rematch, quickGames: (S.quickCodes || new Set()).size, cancelledQuick: S.cancelledQuick || 0, leftoverTimeouts: leftover.filter(t => !t.interval).length, leftoverIntervals: leftover.filter(t => t.interval).length }, issues: [...tally].map(([k, v]) => ({ issue: k, count: v.n, example: v.ex })) }));
  process.exit(0);
})();
