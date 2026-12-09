"use strict";
const { validWalletToken } = require("./identity-validators.js");

/**
 * Mode Bombe — serveur.
 *
 * Règles :
 * - 2 à 8 joueurs, 3 vies chacun (réglable de 1 à 5 en salon privé).
 * - Une lettre est tirée pour chaque bombe ; une catégorie est affichée au
 *   porteur. Une réponse valide (bonne lettre, bonne catégorie, pas encore
 *   utilisée) passe la bombe au joueur suivant avec une nouvelle catégorie.
 * - Réponse refusée ou déjà utilisée : le porteur garde la bombe.
 * - La mèche dure 15 à 30 s (tirée au hasard ; durée fixe de 15/20/25/30 s en
 *   salon privé) et ne se remet pas à zéro quand la bombe passe. L'hôte peut
 *   masquer le compte à rebours : la mèche continue de brûler côté serveur. À l'explosion, le porteur perd une vie ;
 *   à 0 vie il est éliminé. Le dernier joueur en vie gagne.
 * - Les joueurs éliminés ou déconnectés sont sautés.
 *
 * Les salons Bombe vivent en mémoire (une partie dure quelques minutes) et
 * sont indépendants des salons Classique.
 */

const crypto = require("node:crypto");
const { CATEGORY_LISTS, lexiconKey } = require("./answer-lexicon.cjs");

const MIN_PLAYERS = 2;
const MAX_PLAYERS = 8;
const START_LIVES = 3;
const FUSE_MIN_MS = 15_000;
const FUSE_MAX_MS = 30_000;
const EXPLOSION_PAUSE_MS = 3_200;
const FIRST_BOMB_DELAY_MS = 2_400;
const ROOM_IDLE_MS = 30 * 60_000;
const DISCONNECT_GRACE_MS = 45_000;
// Mèche terminée pendant la vérification d'une réponse reçue à temps :
// attente maximale du verdict (la vérification IA s'arrête d'elle-même à 6 s).
const CHECK_GRACE_MS = 7_000;
// Protection à la transmission : le joueur qui reçoit la bombe dispose
// toujours d'au moins 3 s avant l'explosion. La mèche n'est pas relancée :
// seule l'heure d'explosion est repoussée si nécessaire.
const MIN_HOLD_MS = 3_000;

// Réglages du salon privé Bombe (l'hôte les modifie dans le salon).
const LIVES_OPTIONS = Object.freeze([1, 2, 3, 4, 5]);
const FUSE_OPTIONS_S = Object.freeze([15, 20, 25, 30]);
const DIFFICULTIES = Object.freeze(["beginner", "medium", "hard"]);
const DEFAULT_SETTINGS = Object.freeze({
  lives: START_LIVES,
  fuseSeconds: 20,
  showTimer: true,
  difficulty: "beginner"
});
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const BOMB_LETTERS = "ABCDEFGHIJLMNOPRSTV".split("");
const BOT_NAMES = ["Rex", "Luna", "Minto", "Kira", "Zeyko", "Nayo", "Panda", "Orion"];
const BOT_AVATAR = "/avatar-bot.webp";

// Partie publique (bouton Bombe de l'accueil) :
// 1. recherche de vrais joueurs pendant au moins QUICK_SEARCH_MIN_MS ;
// 2. si besoin, complétion progressive par des bots qui ressemblent à des
//    joueurs, jusqu'à la cible du salon (4 à 6) ;
// 3. compte à rebours, puis lancement. 6 places au maximum.
const QUICK_SEARCH_MIN_MS = 15_000;
const QUICK_COUNTDOWN_MS = 3_200;
const QUICK_BOT_STEP_MIN_MS = 700;
const QUICK_BOT_STEP_MAX_MS = 1_500;
const QUICK_TARGET_MIN = 4;
const QUICK_TARGET_MAX = 6;
const QUICK_MAX_PLAYERS = 6;
const QUICK_BOT_NAMES = [
  "Léa", "Lucas", "Emma", "Hugo", "Inès", "Noah", "Lina", "Tom", "Jade", "Louis",
  "Mila", "Adam", "Zoé", "Nolan", "Lou", "Ethan", "Nina", "Sacha", "Aya", "Maël",
  "Chloé", "Enzo", "Léna", "Gabriel", "Maya", "Nathan", "Eva", "Théo"
];
const QUICK_BOT_AVATARS = [
  "/a1.webp", "/a2.webp", "/a3.webp", "/a4.webp", "/a5.webp",
  "/avatar-renard.webp", "/avatar-minto.webp", "/avatar-chevalier.webp", "/avatar-spectre.webp"
];

// Catégories avec un lexique local : la validation est instantanée et les
// bots savent y répondre. Une catégorie n'est tirée que si le lexique contient
// au moins MIN_WORDS_FOR_LETTER réponses pour la lettre.
const CATEGORIES = Object.freeze(Object.keys(CATEGORY_LISTS));
const MIN_WORDS_FOR_LETTER = 4;

const WORDS_BY_CATEGORY_LETTER = new Map();
for (const [category, list] of Object.entries(CATEGORY_LISTS)) {
  const byLetter = new Map();
  for (const word of list) {
    const key = lexiconKey(word);
    if (!key) continue;
    const letter = key.charAt(0).toUpperCase();
    if (!byLetter.has(letter)) byLetter.set(letter, []);
    byLetter.get(letter).push(word);
  }
  WORDS_BY_CATEGORY_LETTER.set(category, byLetter);
}

function wordsFor(category, letter) {
  return WORDS_BY_CATEGORY_LETTER.get(category)?.get(letter) || [];
}

function categoriesForLetter(letter) {
  return CATEGORIES.filter(category => wordsFor(category, letter).length >= MIN_WORDS_FOR_LETTER);
}

function pick(list) {
  return list[crypto.randomInt(list.length)];
}

function randomFuse() {
  return FUSE_MIN_MS + crypto.randomInt(FUSE_MAX_MS - FUSE_MIN_MS + 1);
}

function cleanSettings(input = {}, current = DEFAULT_SETTINGS) {
  const lives = Number(input.lives);
  const fuseSeconds = Number(input.fuseSeconds);
  return {
    lives: LIVES_OPTIONS.includes(lives) ? lives : current.lives,
    fuseSeconds: FUSE_OPTIONS_S.includes(fuseSeconds) ? fuseSeconds : current.fuseSeconds,
    showTimer: typeof input.showTimer === "boolean" ? input.showTimer : current.showTimer,
    difficulty: DIFFICULTIES.includes(input.difficulty) ? input.difficulty : current.difficulty
  };
}

/**
 * Tirage pondéré d'un palier, avec les mêmes probabilités que le Classique
 * (DIFFICULTY_WEIGHTS de server.js), limité aux paliers qui ont une
 * catégorie jouable pour la lettre.
 */
function weightedTier(weights, available) {
  const entries = Object.entries(weights || {}).filter(([tier, w]) => w > 0 && available.has(tier));
  if (!entries.length) return null;
  const total = entries.reduce((sum, [, w]) => sum + w, 0);
  let roll = (crypto.randomInt(1_000_000) / 1_000_000) * total;
  for (const [tier, w] of entries) {
    roll -= w;
    if (roll < 0) return tier;
  }
  return entries[entries.length - 1][0];
}

function cleanName(value) {
  return String(value || "").trim().replace(/\s+/g, " ").slice(0, 24);
}

function cleanAvatar(value) {
  const raw = String(value || "").trim();
  return /^\/[a-z0-9._-]{1,60}\.(?:webp|png)$/i.test(raw) ? raw : "";
}

function cleanCode(value) {
  return String(value || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5);
}

function normalized(answer) {
  return lexiconKey(answer);
}

function firstLetter(answer) {
  return normalized(answer).charAt(0).toUpperCase();
}

function createBombMode(io, {
  validateAnswer,
  isCodeTaken = () => false,
  looksLikeRealWord = () => true,
  now = () => Date.now(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  // Paliers et probabilités de difficulté du Classique (server.js), lus au
  // moment du tirage : () => ({ categoryLevels, difficultyWeights }).
  difficultyConfig = null,
  // Niveau de progression du compte (affiché dans le salon).
  levelFor = null,
  // Pseudo officiel du joueur (base de données), prioritaire sur celui envoyé
  // par le client : async token => "Pseudo" | "".
  officialName = null,
  // Présence unique Classique/Bombe : async (socket, token) => { ok, error, code }.
  enterGuard = null,
  quickSearchMs = QUICK_SEARCH_MIN_MS
} = {}) {
  let tierOf = null;
  let difficultyWeights = null;
  function loadDifficulty() {
    if (tierOf) return;
    const config = typeof difficultyConfig === "function" ? difficultyConfig() || {} : {};
    tierOf = new Map();
    for (const [tier, list] of Object.entries(config.categoryLevels || {})) {
      for (const name of list || []) tierOf.set(name, tier);
    }
    difficultyWeights = config.difficultyWeights || null;
  }
  const rooms = new Map();

  function newCode() {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      let code = "";
      for (let i = 0; i < 5; i += 1) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
      if (!rooms.has(code) && !isCodeTaken(code)) return code;
    }
    throw new Error("Impossible de créer un code de salon.");
  }

  function channel(room) {
    return `bomb:${room.code}`;
  }

  function alivePlayers(room) {
    return room.players.filter(player => !player.eliminated);
  }

  function publicState(room) {
    const quick = room.mode === "quick";
    return {
      code: room.code,
      mode: room.mode,
      // Recherche publique : heure serveur de début, durée minimale, et fin du
      // compte à rebours (0 tant qu'il n'a pas commencé).
      searchStartedAt: quick ? room.searchStartedAt || 0 : 0,
      searchMinMs: quick ? quickSearchMs : 0,
      countdownEndsAt: quick ? room.countdownEndsAt || 0 : 0,
      quickStartsAt: quick ? room.countdownEndsAt || 0 : 0,
      phase: room.phase,
      hostId: room.hostId,
      maxPlayers: quick ? QUICK_MAX_PLAYERS : MAX_PLAYERS,
      minPlayers: MIN_PLAYERS,
      startLives: room.settings.lives,
      // Partie publique : règles fixes réellement appliquées (mèche tirée
      // entre 15 et 30 s, timer visible, toutes catégories à égalité).
      settings: quick
        ? { lives: START_LIVES, fuseSeconds: 0, fuseRange: [FUSE_MIN_MS / 1000, FUSE_MAX_MS / 1000], showTimer: true, difficulty: "mixed" }
        : { ...room.settings },
      players: room.players.map(player => ({
        id: player.id,
        name: player.name,
        avatar: player.avatar,
        level: player.level || 0,
        ready: player.isBot ? true : !!player.ready,
        lives: player.lives,
        eliminated: player.eliminated,
        connected: player.isBot || player.connected,
        isBot: room.mode === "quick" ? false : player.isBot
      })),
      holderId: room.holderId,
      letter: room.letter,
      category: room.category,
      bombId: room.bombId,
      // Chronomètre réel de la mèche (heure serveur), pour l'anneau du client.
      // Timer masqué : l'heure d'explosion n'est pas envoyée, mais la mèche
      // continue de brûler (fuseLit) et le serveur fait exploser à l'heure.
      fuseLit: room.phase === "playing" && !!room.holderId && room.fuseEndsAt > 0,
      showTimer: room.settings.showTimer,
      fuseEndsAt: room.phase === "playing" && room.holderId && room.settings.showTimer ? room.fuseEndsAt : 0,
      fuseMs: room.settings.showTimer ? room.fuseMs || 0 : 0,
      passes: room.passes,
      checking: room.checking,
      usedCount: room.used.size,
      lastEvent: room.lastEvent,
      winnerId: room.winnerId,
      serverNow: now()
    };
  }

  function emit(room) {
    room.touchedAt = now();
    io.to(channel(room)).emit("bomb:state", publicState(room));
  }

  function clearTimers(room) {
    for (const key of ["fuseTimer", "nextTimer", "botTimer", "fillTimer"]) {
      if (room[key]) clearTimer(room[key]);
      room[key] = null;
    }
  }

  function destroy(room) {
    clearTimers(room);
    for (const player of room.players) {
      if (player.dropTimer) clearTimer(player.dropTimer);
    }
    rooms.delete(room.code);
  }

  function member(socket, payload) {
    const room = rooms.get(cleanCode(payload?.code));
    const player = room?.players.find(item => item.id === String(payload?.playerId || ""));
    if (!room || !player || player.isBot || player.socketId !== socket.id) return {};
    return { room, player };
  }

  /**
   * Joueur suivant dans l'ordre de la table : d'abord un autre survivant
   * connecté (ou bot), sinon un autre survivant même déconnecté (période de
   * grâce), et seulement s'il n'y a personne d'autre, le joueur lui-même.
   */
  function nextAliveAfter(room, playerId) {
    const order = room.players;
    if (!order.length) return null;
    const start = Math.max(0, order.findIndex(player => player.id === playerId));
    const others = [];
    for (let step = 1; step < order.length; step += 1) others.push(order[(start + step) % order.length]);
    return others.find(candidate => !candidate.eliminated && (candidate.isBot || candidate.connected))
      || others.find(candidate => !candidate.eliminated)
      || order.find(candidate => candidate.id === playerId && !candidate.eliminated)
      || null;
  }

  /** Prochaine bombe : le porteur est choisi au moment où elle part, jamais avant. */
  function startNextBomb(room, afterId) {
    if (room.phase !== "playing") return;
    const next = nextAliveAfter(room, afterId) || alivePlayers(room)[0];
    if (next) startBomb(room, next);
  }

  function drawCategory(room) {
    loadDifficulty();
    const all = categoriesForLetter(room.letter);
    const options = all.filter(category => category !== room.category);
    const pool = options.length ? options : all;
    // La difficulté ne concerne que les salons privés : la partie publique
    // garde son tirage uniforme parmi toutes les catégories.
    const weights = room.mode === "private" ? difficultyWeights?.[room.settings?.difficulty] : null;
    if (weights && tierOf.size) {
      const byTier = new Map();
      for (const category of pool) {
        const tier = tierOf.get(category) || "beginner";
        if (!byTier.has(tier)) byTier.set(tier, []);
        byTier.get(tier).push(category);
      }
      const tier = weightedTier(weights, new Set(byTier.keys()));
      if (tier) return pick(byTier.get(tier));
    }
    return pick(pool);
  }

  function scheduleBot(room) {
    if (room.botTimer) clearTimer(room.botTimer);
    room.botTimer = null;
    const holder = room.players.find(player => player.id === room.holderId);
    if (!holder?.isBot || room.phase !== "playing") return;

    const bombId = room.bombId;
    const passes = room.passes;
    // Un bot hésite parfois trop longtemps : la bombe peut lui exploser dessus.
    const delay = 2_200 + crypto.randomInt(5_500) + (crypto.randomInt(100) < 15 ? 12_000 : 0);
    room.botTimer = setTimer(() => {
      room.botTimer = null;
      if (room.phase !== "playing" || room.bombId !== bombId || room.passes !== passes || room.holderId !== holder.id) return;
      const choices = wordsFor(room.category, room.letter).filter(word => !room.used.has(normalized(word)));
      if (!choices.length) return;
      submit(room, holder, pick(choices)).then(result => {
        // Réponse refusée : comme un humain, le bot peut réessayer tant
        // qu'il tient la même bombe.
        if (result?.ok && !result.accepted && !result.late &&
          room.phase === "playing" && room.bombId === bombId && room.holderId === holder.id) {
          scheduleBot(room);
        }
      }).catch(() => {});
    }, delay);
  }

  function startBomb(room, holder) {
    clearTimers(room);
    if (room.phase !== "playing") return;
    room.bombId += 1;
    room.letter = pick(BOMB_LETTERS.filter(letter => categoriesForLetter(letter).length >= 3));
    room.category = null;
    room.category = drawCategory(room);
    room.used = new Set();
    room.holderId = holder.id;
    room.passes = 0;
    room.checking = false;
    room.explodeAfterCheck = 0;
    room.fuseMs = room.mode === "private" ? room.settings.fuseSeconds * 1_000 : randomFuse();
    room.fuseEndsAt = now() + room.fuseMs;
    room.lastEvent = { type: "bomb", bombId: room.bombId, playerId: holder.id, at: now() };

    const bombId = room.bombId;
    armFuse(room, bombId);
    emit(room);
    scheduleBot(room);
  }

  function finish(room, winner) {
    clearTimers(room);
    room.phase = "finished";
    room.winnerId = winner?.id || null;
    room.holderId = null;
    room.checking = false;
    room.lastEvent = { type: "finished", playerId: room.winnerId, at: now() };
    emit(room);
  }

  /** Une seule minuterie d'explosion par salon : toute nouvelle heure remplace l'ancienne. */
  function armFuse(room, bombId) {
    if (room.fuseTimer) clearTimer(room.fuseTimer);
    room.fuseTimer = setTimer(() => {
      room.fuseTimer = null;
      explode(room, bombId);
    }, Math.max(0, room.fuseEndsAt - now()));
  }

  function explode(room, bombId, { force = false } = {}) {
    if (room.phase !== "playing" || room.bombId !== bombId) return;
    // Garde-fou : jamais d'explosion avant l'heure annoncée aux joueurs.
    if (!force && room.fuseEndsAt > now()) return armFuse(room, bombId);
    // Une réponse reçue avant la fin de la mèche est en cours de vérification :
    // l'explosion attend le verdict (voir submit). Garde-fou si la
    // vérification ne répond jamais.
    if (room.checking && !force) {
      room.explodeAfterCheck = bombId;
      if (room.fuseTimer) clearTimer(room.fuseTimer);
      room.fuseTimer = setTimer(() => {
        room.fuseTimer = null;
        explode(room, bombId, { force: true });
      }, CHECK_GRACE_MS);
      return;
    }
    room.explodeAfterCheck = 0;
    clearTimers(room);
    room.fuseEndsAt = 0;
    const victim = room.players.find(player => player.id === room.holderId);
    if (victim) {
      victim.lives = Math.max(0, victim.lives - 1);
      if (victim.lives === 0) victim.eliminated = true;
    }
    room.checking = false;
    // Plus personne ne tient la bombe pendant l'explosion, y compris quand
    // elle termine la partie : les clients jouent la même animation
    // (vol, impact, vie perdue, élimination) pour chaque explosion.
    room.holderId = null;
    room.lastEvent = {
      type: "explode",
      bombId,
      playerId: victim?.id || null,
      eliminated: !!victim?.eliminated,
      at: now()
    };

    const alive = alivePlayers(room);
    if (alive.length <= 1) {
      emit(room);
      room.nextTimer = setTimer(() => finish(room, alive[0] || null), EXPLOSION_PAUSE_MS);
      return;
    }

    emit(room);
    const victimId = victim?.id;
    room.nextTimer = setTimer(() => startNextBomb(room, victimId), EXPLOSION_PAUSE_MS);
  }

  function refuse(room, holder, answer, reason) {
    room.lastEvent = {
      type: "refused",
      bombId: room.bombId,
      playerId: holder.id,
      answer: String(answer).slice(0, 40),
      reason,
      at: now()
    };
    emit(room);
  }

  async function submit(room, holder, rawAnswer) {
    const answer = String(rawAnswer || "").trim().replace(/\s+/g, " ").slice(0, 40);
    if (room.phase !== "playing" || room.holderId !== holder.id) return { ok: false, error: "Ce n’est pas ton tour." };
    if (room.checking) return { ok: false, error: "Vérification en cours…" };
    if (!answer) return { ok: false, error: "Écris une réponse." };

    const key = normalized(answer);
    if (!key) return refuse(room, holder, answer, "Réponse non reconnue"), { ok: true, accepted: false };
    if (firstLetter(answer) !== room.letter) {
      refuse(room, holder, answer, `Doit commencer par ${room.letter}`);
      return { ok: true, accepted: false };
    }
    if (room.used.has(key)) {
      refuse(room, holder, answer, "Déjà utilisée");
      return { ok: true, accepted: false };
    }

    const bombId = room.bombId;
    const passes = room.passes;
    const category = room.category;
    room.checking = true;
    emit(room);

    let verdict;
    try {
      verdict = await validateAnswer({ category, letter: room.letter, answer });
    } catch {
      verdict = looksLikeRealWord(answer)
        ? { valid: true, reason: "benefit_of_doubt" }
        : { valid: false, reason: "Mot non reconnu" };
    }

    // La bombe a pu exploser (garde-fou), ou la partie s'arrêter, pendant la vérification.
    if (room.phase !== "playing" || room.bombId !== bombId || room.passes !== passes || room.holderId !== holder.id) {
      return { ok: true, accepted: false, late: true };
    }
    room.checking = false;
    // La mèche est arrivée au bout pendant la vérification de cette réponse.
    const fuseEnded = room.explodeAfterCheck === bombId;

    if (!verdict?.valid) {
      refuse(room, holder, answer, verdict?.reason || "Réponse refusée");
      if (fuseEnded) explode(room, bombId);
      return { ok: true, accepted: false };
    }

    room.used.add(key);
    const next = nextAliveAfter(room, holder.id) || holder;
    room.passes += 1;
    room.holderId = next.id;
    room.category = drawCategory(room);
    // Protection de 3 s pour le nouveau porteur (y compris quand la mèche est
    // arrivée au bout pendant la vérification) : l'heure d'explosion envoyée
    // à tous dans ce même état est repoussée, une seule minuterie la porte.
    room.explodeAfterCheck = 0;
    const minEnd = now() + MIN_HOLD_MS;
    if (fuseEnded || room.fuseEndsAt < minEnd) {
      room.fuseEndsAt = Math.max(room.fuseEndsAt, minEnd);
      armFuse(room, bombId);
    }
    room.lastEvent = {
      type: "pass",
      bombId,
      playerId: holder.id,
      toId: next.id,
      answer: verdict.canonical || answer,
      at: now()
    };
    emit(room);
    scheduleBot(room);
    return { ok: true, accepted: true };
  }

  function refreshLevel(room, player) {
    if (typeof levelFor !== "function" || !player.walletToken) return;
    Promise.resolve()
      .then(() => levelFor(player.walletToken))
      .then(level => {
        const value = Math.max(0, Math.floor(Number(level) || 0));
        if (!value || player.level === value || !rooms.has(room.code)) return;
        player.level = value;
        emit(room);
      })
      .catch(() => {});
  }

  function addPlayer(room, socket, { name, avatar, walletToken }) {
    const player = {
      id: crypto.randomBytes(8).toString("hex"),
      socketId: socket.id,
      walletToken: String(walletToken || "").slice(0, 64),
      name,
      avatar,
      level: 0,
      ready: false,
      lives: room.settings.lives,
      eliminated: false,
      connected: true,
      isBot: false,
      dropTimer: null
    };
    room.players.push(player);
    socket.join(channel(room));
    socket.data.bombRoom = room.code;
    socket.data.bombPlayerId = player.id;
    refreshLevel(room, player);
    return player;
  }

  function removePlayer(room, player) {
    if (player.dropTimer) clearTimer(player.dropTimer);
    if (room.phase === "lobby") {
      room.players = room.players.filter(item => item.id !== player.id);
    } else {
      player.connected = false;
      // Partie déjà jouée (dernière explosion, écran de fin imminent) : le
      // vainqueur qui s'en va reste le vainqueur.
      const decided = alivePlayers(room).length <= 1;
      if (room.phase === "playing" && !player.eliminated && !decided) {
        player.eliminated = true;
        player.lives = 0;
        const alive = alivePlayers(room);
        if (alive.length <= 1) return finish(room, alive[0] || null);
        if (room.holderId === player.id) {
          // Le porteur part : plus personne ne tient la bombe, une nouvelle
          // bombe part peu après chez le joueur suivant encore présent.
          clearTimers(room);
          room.holderId = null;
          room.fuseEndsAt = 0;
          room.checking = false;
          room.explodeAfterCheck = 0;
          const leftId = player.id;
          room.nextTimer = setTimer(() => startNextBomb(room, leftId), 800);
        }
      }
    }

    const humans = room.players.filter(item => !item.isBot && item.connected);
    if (!humans.length) return destroy(room);
    if (room.hostId === player.id || !room.players.some(item => item.id === room.hostId && item.connected)) {
      room.hostId = humans[0].id;
    }
    emit(room);
    // Recherche publique : un départ peut annuler le compte à rebours.
    if (room.mode === "quick" && room.phase === "lobby") scheduleQuickFill(room);
  }

  function resetForRestart(room) {
    clearTimers(room);
    room.players = room.players.filter(player => player.isBot || player.connected);
    for (const player of room.players) {
      player.lives = room.settings.lives;
      player.eliminated = false;
      player.ready = false;
    }
    Object.assign(room, {
      phase: "lobby",
      holderId: null,
      letter: "",
      category: "",
      passes: 0,
      checking: false,
      used: new Set(),
      lastEvent: null,
      winnerId: null
    });
  }

  function newRoom(mode) {
    const room = {
      code: newCode(),
      mode,
      searchStartedAt: now(),
      countdownEndsAt: 0,
      phase: "lobby",
      hostId: "",
      players: [],
      holderId: null,
      letter: "",
      category: "",
      bombId: 0,
      passes: 0,
      checking: false,
      used: new Set(),
      lastEvent: null,
      winnerId: null,
      fuseTimer: null,
      nextTimer: null,
      botTimer: null,
      fillTimer: null,
      settings: { ...DEFAULT_SETTINGS },
      touchedAt: now()
    };
    rooms.set(room.code, room);
    return room;
  }

  function addBot(room, quick = false) {
    const used = new Set(room.players.map(item => item.name));
    const pool = quick ? QUICK_BOT_NAMES : BOT_NAMES;
    const free = pool.filter(item => !used.has(item));
    const name = free.length ? pick(free) : `Joueur ${room.players.length + 1}`;
    const bot = {
      id: crypto.randomBytes(8).toString("hex"),
      socketId: "",
      name,
      avatar: quick ? pick(QUICK_BOT_AVATARS) : BOT_AVATAR,
      level: 0,
      ready: true,
      lives: room.settings.lives,
      eliminated: false,
      connected: true,
      isBot: true
    };
    room.players.push(bot);
    return bot;
  }

  function startGame(room) {
    if (room.phase !== "lobby" || room.players.length < MIN_PLAYERS) return false;
    clearTimers(room);
    room.phase = "playing";
    room.countdownEndsAt = 0;
    room.winnerId = null;
    for (const item of room.players) {
      item.lives = room.settings.lives;
      item.eliminated = false;
    }
    room.lastEvent = { type: "start", at: now() };
    emit(room);
    const first = pick(room.players);
    // Si le joueur tiré est parti entre-temps, la bombe va au suivant.
    room.nextTimer = setTimer(() => (first.eliminated ? startNextBomb(room, first.id) : startBomb(room, first)), FIRST_BOMB_DELAY_MS);
    return true;
  }

  /**
   * Partie publique : recherche minimale, complétion progressive par des
   * bots, puis compte à rebours et lancement. Tous les délais sont calculés
   * depuis searchStartedAt : une arrivée ne relance pas la recherche.
   */
  function beginQuickCountdown(room) {
    room.countdownEndsAt = now() + QUICK_COUNTDOWN_MS;
    room.lastEvent = { type: "countdown", at: now() };
    emit(room);
  }

  function scheduleQuickFill(room) {
    if (room.fillTimer) clearTimer(room.fillTimer);
    room.fillTimer = null;
    if (room.mode !== "quick" || room.phase !== "lobby") return;

    // Compte à rebours en cours.
    if (room.countdownEndsAt) {
      if (room.players.length < MIN_PLAYERS) {
        // Un joueur est parti : on reprend la recherche / complétion.
        room.countdownEndsAt = 0;
        emit(room);
        return scheduleQuickFill(room);
      }
      room.fillTimer = setTimer(() => {
        room.fillTimer = null;
        if (room.mode !== "quick" || room.phase !== "lobby" || !room.countdownEndsAt) return;
        if (room.players.length < MIN_PLAYERS) return scheduleQuickFill(room);
        startGame(room);
      }, Math.max(0, room.countdownEndsAt - now()));
      return;
    }

    // Salon complet : plus rien à chercher.
    if (room.players.length >= QUICK_MAX_PLAYERS) {
      beginQuickCountdown(room);
      return scheduleQuickFill(room);
    }

    // Recherche minimale de vrais joueurs.
    const searchLeft = room.searchStartedAt + quickSearchMs - now();
    if (searchLeft > 0) {
      room.fillTimer = setTimer(() => {
        room.fillTimer = null;
        scheduleQuickFill(room);
      }, searchLeft);
      return;
    }

    // Assez de joueurs : on lance le compte à rebours, sinon un bot arrive.
    if (room.players.length >= Math.max(MIN_PLAYERS, room.quickTarget)) {
      beginQuickCountdown(room);
      return scheduleQuickFill(room);
    }

    const step = QUICK_BOT_STEP_MIN_MS + crypto.randomInt(QUICK_BOT_STEP_MAX_MS - QUICK_BOT_STEP_MIN_MS + 1);
    room.fillTimer = setTimer(() => {
      room.fillTimer = null;
      if (room.mode !== "quick" || room.phase !== "lobby" || room.countdownEndsAt) return;
      if (room.players.length < Math.min(QUICK_MAX_PLAYERS, Math.max(MIN_PLAYERS, room.quickTarget))) {
        addBot(room, true);
        emit(room);
      }
      scheduleQuickFill(room);
    }, step);
  }

  /**
   * Salle publique à rejoindre : en recherche avec une place libre, ou en
   * compte à rebours avec un bot qu'un vrai joueur peut remplacer.
   */
  function openQuickRoom() {
    for (const room of rooms.values()) {
      if (room.mode !== "quick" || room.phase !== "lobby") continue;
      const hasBot = room.players.some(item => item.isBot);
      if (!room.countdownEndsAt && (room.players.length < QUICK_MAX_PLAYERS || hasBot)) return room;
      if (room.countdownEndsAt && room.countdownEndsAt - now() > 1_500 && hasBot) return room;
    }
    return null;
  }

  /** Règles du salon pour le vocal / chat (chat-hook.js). */
  function roomPolicy(code) {
    const room = rooms.get(cleanCode(code));
    if (!room || room.mode !== "quick") return { voice: true, chat: true };
    return { voice: false, chat: room.phase === "lobby" && !room.countdownEndsAt };
  }

  /** Salon privé : même règle que le Classique, tout le monde doit être prêt. */
  function launchBlocker(room) {
    if (room.players.length < MIN_PLAYERS) return `Il faut au moins ${MIN_PLAYERS} joueurs.`;
    if (room.players.some(item => !item.isBot && (!item.connected || !item.ready))) {
      return "Tous les joueurs doivent être prêts.";
    }
    return "";
  }

  function resetReady(room) {
    for (const item of room.players) if (!item.isBot) item.ready = false;
  }

  function identity(payload) {
    const name = cleanName(payload?.name);
    if (!name) return { error: "Choisis d’abord un pseudo." };
    return { name, avatar: cleanAvatar(payload?.avatar), walletToken: validWalletToken(payload?.walletToken) };
  }

  /** Siège d'un portefeuille dans un salon Bombe (hors parties terminées). */
  function seatOf(token) {
    const wallet = String(token || "");
    if (!wallet) return null;
    for (const room of rooms.values()) {
      if (room.phase === "finished") continue;
      const player = room.players.find(item => !item.isBot && item.walletToken === wallet && !(room.phase !== "lobby" && item.eliminated && !item.connected));
      if (player) return { room, player };
    }
    return null;
  }

  function socketLive(id) {
    return !!id && !!io.sockets?.sockets?.get?.(id)?.connected;
  }

  /**
   * Un joueur n'a qu'une partie active. Un siège orphelin (appareil fermé) dans
   * un salon d'attente est libéré ; un siège vivant ou une partie commencée sur
   * un autre appareil bloque l'entrée (le joueur peut reprendre sa partie).
   */
  function releaseSeatFor(socket, token) {
    const seat = seatOf(token);
    if (!seat || seat.player.socketId === socket.id) return { ok: true };
    const { room, player } = seat;
    if (socketLive(player.socketId) && player.connected) {
      return { ok: false, code: "game_active", error: "Tu es déjà dans une partie Bombe sur un autre appareil." };
    }
    if (room.phase === "lobby") {
      removePlayer(room, player);
      emit(room);
      return { ok: true };
    }
    return { ok: false, code: "game_active", error: "Tu as une partie Bombe en cours : reprends-la depuis l’accueil." };
  }

  /** Pseudo officiel + contrôle de présence avant toute entrée dans un salon. */
  async function admit(socket, payload) {
    const who = identity(payload);
    if (who.error) return who;
    const token = String(who.walletToken || "");
    if (token) {
      if (typeof officialName === "function") {
        try {
          const name = cleanName(await officialName(token));
          if (name) who.name = name;
        } catch {}
      }
      if (typeof enterGuard === "function") {
        const guard = await enterGuard(socket, token);
        if (guard && guard.ok === false) return { error: guard.error, code: guard.code };
      }
      const own = releaseSeatFor(socket, token);
      if (!own.ok) return { error: own.error, code: own.code };
    }
    return who;
  }

  /** Un joueur ne peut être que dans une partie Bombe à la fois. */
  function leaveCurrent(socket, exceptCode = "") {
    const room = rooms.get(socket.data.bombRoom);
    if (!room || room.code === exceptCode) return;
    const player = room.players.find(item => item.id === socket.data.bombPlayerId && item.socketId === socket.id);
    socket.leave(channel(room));
    delete socket.data.bombRoom;
    if (player) removePlayer(room, player);
  }

  // Nettoyage des salons abandonnés.
  const sweeper = setInterval(() => {
    const limit = now() - ROOM_IDLE_MS;
    for (const room of rooms.values()) {
      if ((room.touchedAt || 0) < limit) destroy(room);
    }
  }, 5 * 60_000);
  sweeper.unref?.();

  io.on("connection", socket => {
    socket.on("bomb:create", async (payload = {}, cb = () => {}) => {
      const who = await admit(socket, payload);
      if (who.error) { if (who.code === "game_active") socket.emit?.("game:activeHint"); return cb({ ok: false, code: who.code, error: who.error }); }
      leaveCurrent(socket);
      const room = newRoom("private");
      const player = addPlayer(room, socket, who);
      room.hostId = player.id;
      cb({ ok: true, code: room.code, playerId: player.id, state: publicState(room) });
      emit(room);
    });

    socket.on("bomb:quick", async (payload = {}, cb = () => {}) => {
      const who = await admit(socket, payload);
      if (who.error) { if (who.code === "game_active") socket.emit?.("game:activeHint"); return cb({ ok: false, code: who.code, error: who.error }); }
      leaveCurrent(socket);
      let room = openQuickRoom();
      if (room) {
        // Un vrai joueur prend la place d'un bot si la salle est pleine ou
        // déjà en compte à rebours.
        if (room.players.length >= QUICK_MAX_PLAYERS || room.countdownEndsAt) {
          const bot = room.players.find(item => item.isBot);
          if (bot) room.players = room.players.filter(item => item !== bot);
        }
      } else {
        room = newRoom("quick");
        room.quickTarget = QUICK_TARGET_MIN + crypto.randomInt(QUICK_TARGET_MAX - QUICK_TARGET_MIN + 1);
      }
      const player = addPlayer(room, socket, who);
      if (!room.hostId) room.hostId = player.id;
      cb({ ok: true, code: room.code, playerId: player.id, state: publicState(room) });
      emit(room);
      scheduleQuickFill(room);
    });

    socket.on("bomb:join", async (payload = {}, cb = () => {}) => {
      const who = await admit(socket, payload);
      if (who.error) { if (who.code === "game_active") socket.emit?.("game:activeHint"); return cb({ ok: false, code: who.code, error: who.error }); }
      const room = rooms.get(cleanCode(payload.code));
      if (!room || room.mode !== "private") return cb({ ok: false, error: "Salon Bombe introuvable." });
      leaveCurrent(socket, room.code);
      if (room.phase !== "lobby") return cb({ ok: false, error: "La partie a déjà commencé." });
      if (room.players.length >= MAX_PLAYERS) return cb({ ok: false, error: "Le salon est complet (8 joueurs)." });
      if (who.walletToken && room.players.some(item => !item.isBot && item.walletToken === String(who.walletToken))) {
        return cb({ ok: false, code: "game_active", error: "Tu es déjà dans ce salon." });
      }
      const player = addPlayer(room, socket, who);
      cb({ ok: true, code: room.code, playerId: player.id, state: publicState(room) });
      emit(room);
    });

    socket.on("bomb:reconnect", (payload = {}, cb = () => {}) => {
      const room = rooms.get(cleanCode(payload.code));
      const player = room?.players.find(item => item.id === String(payload.playerId || "") && !item.isBot);
      if (!room || !player) return cb({ ok: false, error: "Partie terminée." });
      // Le siège appartient à un portefeuille : le code du salon et l'identifiant
      // du siège (visibles de tous les joueurs) ne suffisent pas à le reprendre.
      const token = validWalletToken(payload.walletToken);
      if (!token || !player.walletToken || token !== player.walletToken) {
        return cb({ ok: false, code: "not_owner", error: "Cette place appartient à un autre joueur." });
      }
      if (player.socketId && player.socketId !== socket.id) {
        // Reprise depuis un autre appareil : l'ancien est détaché et prévenu.
        const previous = io.sockets?.sockets?.get?.(player.socketId);
        if (previous) {
          previous.leave?.(channel(room));
          if (previous.data?.bombRoom === room.code) {
            delete previous.data.bombRoom;
            delete previous.data.bombPlayerId;
          }
          previous.emit?.("game:takenOver", { mode: "bomb", code: room.code });
        }
      }
      if (player.dropTimer) clearTimer(player.dropTimer);
      player.dropTimer = null;
      player.socketId = socket.id;
      player.connected = true;
      socket.join(channel(room));
      socket.data.bombRoom = room.code;
      socket.data.bombPlayerId = player.id;
      cb({ ok: true, code: room.code, playerId: player.id, state: publicState(room) });
      emit(room);
    });

    socket.on("bomb:addBot", (payload = {}, cb = () => {}) => {
      const { room, player } = member(socket, payload);
      if (!room) return cb({ ok: false, error: "Salon introuvable." });
      if (room.mode !== "private") return cb({ ok: false, error: "Action impossible en partie publique." });
      if (room.hostId !== player.id) return cb({ ok: false, error: "Seul l’hôte peut ajouter un bot." });
      if (room.phase !== "lobby") return cb({ ok: false, error: "La partie a déjà commencé." });
      if (room.players.length >= MAX_PLAYERS) return cb({ ok: false, error: "Le salon est complet." });
      addBot(room, false);
      cb({ ok: true });
      emit(room);
    });

    socket.on("bomb:kick", (payload = {}, cb = () => {}) => {
      const { room, player } = member(socket, payload);
      if (!room || room.mode !== "private" || room.hostId !== player.id || room.phase !== "lobby") return cb({ ok: false, error: "Action impossible." });
      const target = room.players.find(item => item.id === String(payload.targetId || ""));
      if (!target || target.id === player.id) return cb({ ok: false, error: "Joueur introuvable." });
      room.players = room.players.filter(item => item.id !== target.id);
      if (!target.isBot) {
        const targetSocket = io.sockets.sockets.get(target.socketId);
        targetSocket?.leave(channel(room));
        targetSocket?.emit("bomb:kicked");
      }
      cb({ ok: true });
      emit(room);
    });

    socket.on("bomb:start", (payload = {}, cb = () => {}) => {
      const { room, player } = member(socket, payload);
      if (!room) return cb({ ok: false, error: "Salon introuvable." });
      if (room.mode !== "private") return cb({ ok: false, error: "La partie publique démarre toute seule." });
      if (room.hostId !== player.id) return cb({ ok: false, error: "Seul l’hôte peut lancer la partie." });
      if (room.phase !== "lobby") return cb({ ok: false, error: "La partie a déjà commencé." });
      const blocker = launchBlocker(room);
      if (blocker) return cb({ ok: false, error: blocker });
      startGame(room);
      cb({ ok: true });
    });

    socket.on("bomb:setReady", (payload = {}, cb = () => {}) => {
      const { room, player } = member(socket, payload);
      if (!room) return cb({ ok: false, error: "Salon introuvable." });
      if (room.mode !== "private" || room.phase !== "lobby") return cb({ ok: false, error: "Action impossible." });
      player.ready = payload.ready === true;
      cb({ ok: true, state: publicState(room) });
      emit(room);
    });

    socket.on("bomb:updateSettings", (payload = {}, cb = () => {}) => {
      const { room, player } = member(socket, payload);
      if (!room) return cb({ ok: false, error: "Salon introuvable." });
      if (room.mode !== "private") return cb({ ok: false, error: "Le format public est fixe." });
      if (room.hostId !== player.id) return cb({ ok: false, error: "Seul l’hôte peut modifier les paramètres." });
      if (room.phase !== "lobby") return cb({ ok: false, error: "Les paramètres ne peuvent être modifiés que dans le salon." });
      room.settings = cleanSettings(payload, room.settings);
      for (const item of room.players) item.lives = room.settings.lives;
      // Comme en Classique : un changement de règle annule les « prêt ».
      resetReady(room);
      cb({ ok: true, state: publicState(room) });
      emit(room);
    });

    socket.on("bomb:typing", (payload = {}) => {
      const { room, player } = member(socket, payload);
      if (!room || room.phase !== "playing" || room.holderId !== player.id) return;
      socket.to(channel(room)).emit("bomb:typing", {
        playerId: player.id,
        bombId: room.bombId,
        text: String(payload.text || "").slice(0, 40)
      });
    });

    socket.on("bomb:answer", async (payload = {}, cb = () => {}) => {
      const { room, player } = member(socket, payload);
      if (!room) return cb({ ok: false, error: "Salon introuvable." });
      cb(await submit(room, player, payload.answer));
    });

    socket.on("bomb:restart", (payload = {}, cb = () => {}) => {
      const { room, player } = member(socket, payload);
      if (!room || room.mode !== "private" || room.hostId !== player.id || room.phase !== "finished") return cb({ ok: false, error: "Action impossible." });
      resetForRestart(room);
      cb({ ok: true });
      emit(room);
    });

    socket.on("bomb:leave", (payload = {}, cb = () => {}) => {
      const { room, player } = member(socket, payload);
      if (room) {
        socket.leave(channel(room));
        delete socket.data.bombRoom;
        removePlayer(room, player);
      }
      cb({ ok: true });
    });

    socket.on("disconnect", () => {
      const room = rooms.get(socket.data.bombRoom);
      const player = room?.players.find(item => item.id === socket.data.bombPlayerId);
      if (!room || !player || player.socketId !== socket.id) return;
      player.connected = false;
      emit(room);
      // Laisse le temps de revenir (rechargement, réseau mobile).
      player.dropTimer = setTimer(() => {
        player.dropTimer = null;
        if (!player.connected) removePlayer(room, player);
      }, DISCONNECT_GRACE_MS);
    });
  });

  return {
    rooms,
    publicState,
    hasRoom: code => rooms.has(String(code || "")),
    /** Partie Bombe active d'un portefeuille : { code, playerId, phase, connected } ou null. */
    activeFor(token) {
      const seat = seatOf(token);
      return seat ? { code: seat.room.code, playerId: seat.player.id, phase: seat.room.phase, live: socketLive(seat.player.socketId) && seat.player.connected } : null;
    },
    /** Libère un siège orphelin avant d'entrer en Classique ; refuse si la partie est vivante. */
    releaseFor(socket, token) {
      return releaseSeatFor(socket, token);
    },
    roomPolicy,
    /** Invitation d'amis : salon privé ouvert dont l'invitant fait partie. */
    canInvite(walletToken, code) {
      const room = rooms.get(cleanCode(code));
      const token = String(walletToken || "");
      return !!room && !!token && room.mode === "private" && room.phase === "lobby" &&
        room.players.length < MAX_PLAYERS &&
        room.players.some(item => !item.isBot && item.connected && item.walletToken === token);
    },
    /** Appartenance d'un socket à un salon Bombe (vocal / chat du salon). */
    membership(socket, payload = {}) {
      const code = cleanCode(payload.code);
      const playerId = String(payload.playerId || "").trim();
      const room = rooms.get(code);
      if (!room || !playerId || socket.data.bombRoom !== code || socket.data.bombPlayerId !== playerId) return null;
      const player = room.players.find(item => item.id === playerId && !item.isBot && item.socketId === socket.id);
      if (!player) return null;
      return {
        code,
        playerId,
        channel: channel(room),
        connectedPlayerIds: room.players.filter(item => !item.isBot && item.connected).map(item => item.id)
      };
    },
    // Exposés pour les tests.
    _submit: submit,
    _explode: explode,
    _startBomb: startBomb
  };
}

module.exports = {
  createBombMode,
  categoriesForLetter,
  wordsFor,
  BOMB_LETTERS,
  START_LIVES,
  MIN_PLAYERS,
  MAX_PLAYERS,
  LIVES_OPTIONS,
  FUSE_OPTIONS_S,
  DEFAULT_SETTINGS
};
