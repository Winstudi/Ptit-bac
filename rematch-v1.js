"use strict";

/*
 * Revanche de fin de partie (mode Classique).
 *
 * Le serveur est la seule source de vérité :
 *  - inscriptions (« Rejouer ») des joueurs humains du salon terminé ;
 *  - compte à rebours de 10 s, démarré par la première inscription ;
 *  - lancement unique et atomique : un seul passage de « open » à
 *    « launching » par vote, quel que soit le nombre de clics ou de timers ;
 *  - partie publique : transition vers la recherche publique existante
 *    (quick-match-v2 : startGroup) qui crée UN nouveau salon rapide et
 *    poursuit la recherche ;
 *  - salon privé : UN nouveau salon privé (mêmes fonctions que room:create /
 *    room:join, mêmes réglages, aucune vie consommée). L'hôte est l'ancien
 *    hôte s'il rejoue, sinon le suivant selon nextHostCandidate.
 *
 * L'état du vote vit dans room.rematchVote (JSON simple, persistable) ;
 * les minuteries restent ici (jamais dans la sauvegarde du salon).
 */

const { nextHostCandidate } = require("./game-loop-rules.js");

const REMATCH_WINDOW_MS = 10_000;
const TOKEN_RE = /^[a-f0-9]{48}$/i;
const ACTIVE = new Set(["open", "launching"]);

function createRematchManager({
  getRoom,
  allRooms,
  emitRoom,
  emitTo,
  socketFor,
  profileFor,
  leaveFinishedRoom,
  startGroup,
  startPrivateGroup,
  windowMs = REMATCH_WINDOW_MS,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  makeId = () => Math.random().toString(36).slice(2, 10),
  log = () => {}
}) {
  const timers = new Map();

  const vote = room => {
    const value = room?.rematchVote;
    return value && typeof value === "object" ? value : null;
  };

  const humans = room => (room?.players || []).filter(player => !player.isBot);

  function acceptedPlayers(room) {
    const current = vote(room);
    if (!current || !ACTIVE.has(current.status)) return [];
    const ids = new Set(current.acceptedIds || []);
    return humans(room).filter(player => ids.has(player.id) && player.connected);
  }

  /** Ce que chaque joueur voit (room:state → rematch). */
  function snapshot(room) {
    const current = vote(room);
    const accepted = acceptedPlayers(room).map(player => player.id);
    const total = humans(room).filter(player => player.connected).length;
    return {
      status: current?.status || "idle",
      id: current?.id || "",
      deadline: current?.status === "open" ? Number(current.deadline) || null : null,
      windowMs,
      accepted,
      acceptedCount: accepted.length,
      total: Math.max(total, accepted.length),
      lastResult: current?.lastResult || null
    };
  }

  function clear(code) {
    const timer = timers.get(code);
    if (timer) clearTimer(timer);
    timers.delete(code);
  }

  function schedule(room, current, delay) {
    clear(room.code);
    const timer = setTimer(() => {
      timers.delete(room.code);
      launch(room.code, current.id).catch(err => log("Revanche:", err.message));
    }, Math.max(0, delay));
    timer?.unref?.();
    timers.set(room.code, timer);
  }

  function acceptedElsewhere(room, token) {
    for (const other of allRooms()) {
      if (other === room) continue;
      const current = vote(other);
      if (!current || !ACTIVE.has(current.status)) continue;
      const ids = new Set(current.acceptedIds || []);
      if (other.players?.some(player => !player.isBot && player.walletToken === token && ids.has(player.id))) {
        return true;
      }
    }
    return false;
  }

  function join(room, player) {
    if (!room || !player || player.isBot || !room.players?.includes(player)) {
      return { ok: false, error: "Partie introuvable." };
    }
    if (room.phase !== "finished") return { ok: false, error: "La partie n’est pas terminée." };
    if (!player.connected) return { ok: false, error: "Connexion perdue. Réessaie." };
    if (!TOKEN_RE.test(String(player.walletToken || ""))) {
      return { ok: false, error: "Profil introuvable pour la revanche." };
    }

    let current = vote(room);
    if (current?.status === "launching") {
      return { ok: false, error: "La revanche est déjà en préparation." };
    }

    // Double clic, événement reçu deux fois : rien ne change.
    if (current?.status === "open" && current.acceptedIds.includes(player.id)) {
      return { ok: true, already: true, rematch: snapshot(room) };
    }

    if (acceptedElsewhere(room, player.walletToken)) {
      return { ok: false, error: "Tu participes déjà à une autre revanche." };
    }

    if (!current || current.status !== "open") {
      current = {
        id: makeId(),
        status: "open",
        startedAt: now(),
        deadline: now() + windowMs,
        acceptedIds: [],
        lastResult: null
      };
      room.rematchVote = current;
      schedule(room, current, windowMs);
    }

    current.acceptedIds.push(player.id);

    // Tous les joueurs encore connectés ont accepté : inutile d'attendre.
    const connected = humans(room).filter(candidate => candidate.connected);
    const everyone = connected.length > 0 &&
      connected.every(candidate => current.acceptedIds.includes(candidate.id));
    if (everyone) schedule(room, current, 0);

    emitRoom(room);
    return { ok: true, rematch: snapshot(room) };
  }

  async function launch(code, voteId) {
    const room = getRoom(code);
    clear(code);
    if (!room) return { launched: false };
    const current = vote(room);
    // Une seule transition par vote : les déclenchements suivants s'arrêtent ici.
    if (!current || current.id !== voteId || current.status !== "open") return { launched: false };

    current.status = "launching";
    current.deadline = null;
    emitRoom(room);

    let players = acceptedPlayers(room);
    const isPrivate = room.mode === "private";
    if (isPrivate && players.length) {
      // Le créateur du salon devient l'hôte : on le place en premier.
      const host = players.find(player => player.isHost) || nextHostCandidate(players);
      players = [host, ...players.filter(player => player !== host)];
    }
    const list = players
      .map(player => ({ player, socket: socketFor(player), profile: profileFor(player) }))
      .filter(item => item.socket?.connected);

    if (!list.length) {
      current.status = "none";
      current.lastResult = { joined: 0 };
      if (getRoom(code) === room) emitRoom(room);
      return { launched: false, joined: 0 };
    }

    let joined = 0;
    // Joueurs déjà sortis de l'ancien salon : en cas d'échec, ils retournent à l'accueil.
    const left = new Set();
    const prepare = async entry => {
      await leaveFinishedRoom(entry.socket, room.code, entry.item.player.id);
      left.add(entry.item.player.id);
    };
    try {
      const result = isPrivate
        ? await startPrivateGroup(list, {
            prepare,
            settings: {
              rounds: room.rounds,
              duration: room.duration,
              categoryCount: room.categoryCount,
              categoryDifficulty: room.categoryDifficulty
            }
          })
        : await startGroup(list, { prepare });
      joined = result?.joined?.length || 0;
      for (const refusal of result?.refused || []) {
        const socket = refusal.item?.socket;
        if (socket) emitTo(socket, "rematch:error", {
          message: refusal.error || "Revanche indisponible.",
          left: left.has(refusal.item?.player?.id)
        });
      }
      current.status = joined ? "done" : "none";
      current.lastResult = { joined, code: joined ? result.code || "" : "" };
    } catch (err) {
      current.status = "failed";
      current.lastResult = { joined: 0, error: "La revanche n’a pas pu être lancée." };
      for (const item of list) emitTo(item.socket, "rematch:error", { message: "La revanche n’a pas pu être lancée. Tu peux revenir à l’accueil.", left: left.has(item.player.id) });
      log("Revanche:", err.message);
    }

    if (getRoom(code) === room) emitRoom(room);
    return { launched: joined > 0, joined };
  }

  /** Salon restauré après redémarrage : un vote en cours est abandonné. */
  function resetAfterRestore(room) {
    const current = vote(room);
    if (current && ACTIVE.has(current.status)) {
      room.rematchVote = { ...current, status: "failed", deadline: null, lastResult: { joined: 0, error: "Revanche interrompue par un redémarrage du serveur." } };
    }
  }

  return {
    join,
    launch,
    snapshot,
    clear,
    resetAfterRestore,
    close() {
      for (const code of [...timers.keys()]) clear(code);
    }
  };
}

module.exports = { createRematchManager, REMATCH_WINDOW_MS };
