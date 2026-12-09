"use strict";

// Un portefeuille distinct par joueur simulé (reconnexion vérifiée par portefeuille).
let tokenSeq = 0;
const nextToken = () => (++tokenSeq).toString(16).padStart(48, "0");
// Simulateur : parties aléatoires sur le vrai bomb-mode.js, invariants vérifiés à chaque diffusion.
const { EventEmitter } = require("node:events");
const { createBombMode, wordsFor } = require("./bomb-mode.js");
const test = require("node:test");
const assert = require("node:assert/strict");

let seed = 1;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const ri = n => Math.floor(rnd() * n);

function harness(validateDelay) {
  let clock = 1_000_000; const timers = new Map(); let nextTimer = 1;
  const io = new EventEmitter(); const broadcasts = [];
  io.to = () => ({ emit: (event, data) => broadcasts.push({ event, data: JSON.parse(JSON.stringify(data)), clock }) });
  io.sockets = { sockets: new Map() };
  const pending = [];
  const mode = createBombMode(io, {
    validateAnswer: ({ category, letter, answer }) => new Promise(resolve => {
      const valid = wordsFor(category, letter).some(w => w.toLowerCase() === answer.toLowerCase());
      const ms = validateDelay();
      pending.push({ at: clock + ms, resolve: () => resolve({ valid }) });
    }),
    now: () => clock,
    setTimer: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, at: clock + Math.max(0, ms) }); return id; },
    clearTimer: id => timers.delete(id)
  });
  function connect() {
    const s = new EventEmitter(); s.id = `s${io.sockets.sockets.size + 1}`; s.data = {};
    s.join = () => {}; s.leave = () => {}; s.to = () => ({ emit: () => {} });
    io.sockets.sockets.set(s.id, s); io.emit("connection", s);
    s.call = (e, p) => new Promise(r => s.emit(e, p, r));
    return s;
  }
  const flush = () => new Promise(r => setImmediate(r));
  async function advance(ms) {
    const target = clock + ms;
    for (;;) {
      const t = [...timers.entries()].filter(([, x]) => x.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
      const p = pending.filter(x => x.at <= target).sort((a, b) => a.at - b.at)[0];
      if (!t && !p) break;
      if (p && (!t || p.at <= t[1].at)) { pending.splice(pending.indexOf(p), 1); clock = Math.max(clock, p.at); p.resolve(); }
      else { timers.delete(t[0]); clock = Math.max(clock, t[1].at); t[1].fn(); }
      await flush(); await flush();
    }
    clock = target;
  }
  return { mode, connect, advance, broadcasts, now: () => clock, timers };
}

async function game(opts) {
  const { humans, bots, mode, lives, fuse, validateMax, chaos, games = 1, clicks = false } = opts;
  let played = 1; let stoppedInLobby = false;
  const h = harness(() => ri(validateMax + 1));
  const issues = [];
  const people = [];
  let code;
  if (mode === "private") {
    const host = h.connect();
    const t0 = nextToken();
    const c = await host.call("bomb:create", { name: "H0", walletToken: t0 });
    code = c.code; people.push({ s: host, id: c.playerId, token: t0 });
    for (let i = 1; i < humans; i++) { const s = h.connect(); const t = nextToken(); const j = await s.call("bomb:join", { code, name: "H" + i, walletToken: t }); people.push({ s, id: j.playerId, token: t }); }
    for (let i = 0; i < bots; i++) await host.call("bomb:addBot", { code, playerId: c.playerId });
    await host.call("bomb:updateSettings", { code, playerId: c.playerId, lives, fuseSeconds: fuse });
    for (const p of people) await p.s.call("bomb:setReady", { code, playerId: p.id, ready: true });
    const st = await host.call("bomb:start", { code, playerId: c.playerId });
    // Double appui sur « Lancer » : refusé proprement, une seule partie.
    if (clicks) { const again = await host.call("bomb:start", { code, playerId: c.playerId }); if (again?.ok) issues.push("double lancement accepté"); }
    if (!st.ok) return [`start refusé: ${st.error}`];
  } else {
    for (let i = 0; i < humans; i++) { const s = h.connect(); const t = nextToken(); const j = await s.call("bomb:quick", { name: "Q" + i, walletToken: t }); code = j.code; people.push({ s, id: j.playerId, token: t }); }
    await h.advance(60_000);
  }
  const byId = new Map(people.map(p => [p.id, p]));
  const left = new Set(); const leftAt = {}; const awayAt = {};
  const answered = []; // {id, at, bombId, accepted}
  const dupAccepted = []; const intruderAccepted = [];
  for (let step = 0; step < 20000 * games; step++) {
    const last = [...h.broadcasts].reverse().find(b => b.event === "bomb:state")?.data;
    if (!h.mode.rooms.has(code)) break;
    if (last?.phase === "finished") {
      // Parties successives (salon privé) : l'hôte relance, tout le monde se remet prêt.
      const hostP = people.find(p => p.id === last.hostId && !left.has(p.id) && !p.away);
      if (mode !== "private" || played >= games || !hostP) break;
      const r = await hostP.s.call("bomb:restart", { code, playerId: hostP.id });
      if (!r?.ok) { issues.push(`revanche refusée: ${r?.error}`); break; }
      const reset = [...h.broadcasts].reverse().find(b => b.event === "bomb:state")?.data;
      if (reset.phase !== "lobby" || reset.winnerId || reset.holderId) issues.push("revanche : salon mal réinitialisé");
      if (reset.players.some(p => p.eliminated || p.lives !== reset.settings.lives)) issues.push("revanche : vies/éliminations non réinitialisées");
      for (const p of people.filter(x => !left.has(x.id) && !x.away && reset.players.some(rp => rp.id === x.id))) {
        await p.s.call("bomb:setReady", { code, playerId: p.id, ready: true });
      }
      const go = await hostP.s.call("bomb:start", { code, playerId: hostP.id });
      if (clicks) { const again = await hostP.s.call("bomb:start", { code, playerId: hostP.id }); if (again?.ok) issues.push("double lancement accepté"); }
      // « Il faut au moins 2 joueurs » après des départs : arrêt normal au salon.
      if (!go?.ok) { if (!/au moins/.test(go?.error || "")) issues.push(`relance refusée: ${go?.error}`); stoppedInLobby = true; break; }
      played += 1;
      for (const p of people) p.plan = null;
      await h.advance(100);
      continue;
    }
    if (last?.phase === "playing" && last.holderId && byId.has(last.holderId) && !left.has(last.holderId)) {
      const p = byId.get(last.holderId);
      const r = rnd();
      if (!p.plan || p.plan.bombId !== last.bombId || p.plan.passes !== last.passes) {
        // stratégie : rapide, dernière seconde, rien
        const kind = r < .45 ? "fast" : r < .75 ? "last" : "none";
        const remaining = last.fuseEndsAt ? last.fuseEndsAt - last.serverNow : 10_000;
        const delay = kind === "fast" ? 300 + ri(1500) : kind === "last" ? Math.max(0, remaining - ri(900) - 50) : Infinity;
        p.plan = { bombId: last.bombId, passes: last.passes, at: h.now() + delay, done: false };
      }
      if (!p.plan.done && h.now() >= p.plan.at) {
        p.plan.done = true;
        const words = wordsFor(last.category, last.letter);
        const answer = rnd() < .85 && words.length ? words[ri(words.length)] : last.letter + "zzq";
        const sentAt = h.now();
        p.s.call("bomb:answer", { code, playerId: p.id, answer }).then(res => answered.push({ id: p.id, sentAt, fuseEndsAt: last.fuseEndsAt, bombId: last.bombId, res }));
        // Double appui / envoi simultané de la même réponse : une seule passe.
        if (clicks && rnd() < 0.5) p.s.call("bomb:answer", { code, playerId: p.id, answer }).then(res => { if (res?.accepted) dupAccepted.push(answer); });
        // Un autre joueur tente de répondre au même moment : toujours refusé.
        const intruder = people.find(x => x.id !== p.id && !left.has(x.id) && !x.away);
        if (clicks && intruder && rnd() < 0.5) intruder.s.call("bomb:answer", { code, playerId: intruder.id, answer }).then(res => { if (res?.accepted) intruderAccepted.push(intruder.id); });
      }
    }
    if (chaos && rnd() < 0.01) {
      const alive = (last?.players || []).filter(x => !x.eliminated && byId.has(x.id) && !left.has(x.id));
      if (alive.length) {
        const victim = byId.get(alive[ri(alive.length)].id);
        const r = rnd();
        if (r < 0.4) { victim.s.emit("disconnect"); victim.away = true; awayAt[victim.id] = h.now(); }
        else if (r < 0.8 && victim.away) { const s = h.connect(); victim.s = s; victim.away = false; await s.call("bomb:reconnect", { code, playerId: victim.id, walletToken: victim.token }); }
        else if (r >= 0.8 && !victim.away) { await victim.s.call("bomb:leave", { code, playerId: victim.id }); left.add(victim.id); leftAt[victim.id] = h.now(); }
      }
    }
    await h.advance(100);
  }
  // ---- Invariants sur toutes les diffusions ----
  const states = h.broadcasts.filter(b => b.event === "bomb:state").map(b => Object.assign(b.data, { _clock: b.clock }));
  const minEnd = new Map(); const checkingFrom = new Map(); const running = new Map(); const explodes = new Map(); const passKeys = new Set(); const fuseOf = new Map();
  let prev = null;
  for (const s of states) {
    if (s.phase !== "playing" && s.phase !== "finished") { prev = s; continue; }
    const holder = s.players.find(p => p.id === s.holderId);
    if (s.checking && s.bombId && !running.get(s.bombId)) checkingFrom.set(s.bombId, s._clock);
    if (s.bombId) running.set(s.bombId, !!s.checking);
    if (s.holderId && (!holder || holder.eliminated)) issues.push(`porteur éliminé/absent (${s.lastEvent?.type})`);
    if (s.holderId && left.has(s.holderId) && s._clock > leftAt[s.holderId] && holder && !holder.eliminated) issues.push("porteur parti");
    const ev = s.lastEvent || {};
    if (ev.type === "explode") {
      const k = ev.bombId; const prevAt = explodes.get(k);
      if (prevAt !== undefined && prevAt !== ev.at) issues.push(`double explosion bombe ${k}`);
      explodes.set(k, ev.at);
      const f = fuseOf.get(k);
      if (f && ev.at < f) issues.push(`explosion en avance de ${f - ev.at} ms`);
      if (minEnd.has(k) && ev.at < minEnd.get(k)) issues.push(`explosion pendant la protection de 3 s`);
      if (f && ev.at > f && !(checkingFrom.has(k) && checkingFrom.get(k) <= f)) issues.push(`explosion en retard de ${ev.at - f} ms sans réponse en attente`);
      if (f && ev.at - f > 7000) issues.push(`explosion en retard de ${ev.at - f} ms`);
      if (s.holderId) issues.push("porteur pendant l'explosion");
    }
    if (ev.type === "pass") {
      const k = `${ev.bombId}:${ev.at}:${ev.toId}`;
      if (!passKeys.has(k)) {
        passKeys.add(k);
        if (ev.toId === ev.playerId) {
          const others = s.players.filter(p => !p.eliminated && p.id !== ev.playerId);
          if (others.length) issues.push(`bombe rendue à celui qui répond (${others.length} autre(s) en vie, connectés: ${others.filter(o => o.connected).length})`);
        }
        const to = s.players.find(p => p.id === ev.toId);
        if (!to || to.eliminated) issues.push("passe à un éliminé");
        if (s.fuseEndsAt && s.fuseEndsAt - ev.at < 3000) issues.push("nouveau porteur avec moins de 3 s");
        minEnd.set(ev.bombId, ev.at + 3000);
      }
    }
    if (s.phase === "playing" && s.bombId && s.fuseEndsAt) {
      const f = fuseOf.get(s.bombId);
      if (f === undefined) fuseOf.set(s.bombId, s.fuseEndsAt);
      else if (f !== s.fuseEndsAt) {
        // Seul changement permis : protection de 3 s posée par une passe.
        const protectedPass = ev.type === "pass" && ev.bombId === s.bombId && s.fuseEndsAt === ev.at + 3000 && s.fuseEndsAt > f;
        if (!protectedPass) issues.push("mèche relancée pendant une même bombe");
        fuseOf.set(s.bombId, s.fuseEndsAt);
      }
      const dur = s.fuseMs;
      if (mode === "private" && dur !== fuse * 1000) issues.push(`durée privée ${dur}`);
      if (mode === "quick" && (dur < 15000 || dur > 30000)) issues.push(`durée publique ${dur}`);
    }
    if (s.phase === "finished") {
      const alive = s.players.filter(p => !p.eliminated);
      if (alive.length !== 1 || alive[0].id !== s.winnerId) issues.push(`fin incohérente (vivants ${alive.length})`);
    }
    prev = s;
  }
  if (dupAccepted.length) issues.push("même réponse acceptée deux fois (double appui)");
  if (intruderAccepted.length) issues.push("réponse acceptée d'un joueur qui n'a pas la bombe");
  if (mode === "private" && games > 1 && played < 2 && !left.size && !Object.keys(awayAt).length) issues.push("parties successives non jouées");
  // Réponse envoyée avant la fin de la mèche mais perdue parce que la vérification a duré.
  for (const a of answered) {
    if (a.res?.late && a.fuseEndsAt && a.sentAt < a.fuseEndsAt && !left.has(a.id) && !awayAt[a.id]) issues.push(`réponse envoyée ${a.fuseEndsAt - a.sentAt} ms avant la fin, ignorée (vérification trop longue)`);
  }
  const last = states.at(-1);
  if (!h.mode.rooms.has(code)) return issues; // plus aucun humain : salon fermé (normal)
  if (last?.phase !== "finished" && !stoppedInLobby) issues.push(`partie bloquée (phase ${last?.phase}, porteur ${last?.holderId})`);
  return issues;
}

async function campaign(startSeed, runs) {
  seed = startSeed;
  const configs = [];
  for (const n of [2, 3, 4, 8]) for (const mix of ["humains", "bots", "mixte"]) {
    const humans = mix === "humains" ? n : mix === "bots" ? 1 : Math.max(1, Math.ceil(n / 2));
    configs.push({ label: `${n} joueurs ${mix}`, humans, bots: n - humans, mode: "private" });
  }
  configs.push({ label: "public (6 max)", humans: 3, bots: 0, mode: "quick" });
  const found = [];
  let games = 0;
  for (const c of configs) for (const chaos of [false, true]) for (let r = 0; r < runs; r++) {
    const opts = { ...c, lives: 1 + ri(3), fuse: [15, 20, 25, 30][ri(4)], validateMax: [0, 400, 2500][ri(3)], chaos, games: 1 + ri(3), clicks: rnd() < 0.5 };
    games += 1;
    const issues = await game(opts);
    for (const issue of issues) found.push(`${c.label}${chaos ? " + déconnexions" : ""} : ${issue}`);
  }
  return { games, found };
}

/*
 * Parties aléatoires sur le vrai serveur Bombe (2, 3, 4 et 8 joueurs ; humains,
 * bots, mixte ; partie publique), réponses rapides / à la dernière seconde /
 * absentes, vérification lente, déconnexions, reconnexions et départs.
 * Invariants vérifiés sur chaque état diffusé : voir game().
 */
test("simulation : transmission et mèche fiables sur des centaines de parties aléatoires", async () => {
  let games = 0;
  const found = [];
  for (const startSeed of [7, 99, 2026]) {
    const result = await campaign(startSeed, 3);
    games += result.games;
    found.push(...result.found);
  }
  assert.ok(games >= 200, `${games} parties jouées`);
  assert.deepEqual([...new Set(found)].slice(0, 10), []);
});
