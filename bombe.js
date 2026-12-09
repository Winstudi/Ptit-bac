/*
 * P'tit Bac — mode Bombe (client).
 * Écran plein écran indépendant du mode Classique : #ptbBomb, posé par-dessus
 * l'accueil. Le serveur (bomb-mode.js) décide de tout ; ce fichier affiche
 * l'état reçu par « bomb:state ».
 */
(() => {
  "use strict";

  const STORE_KEY = "ptitbac_bomb_session";
  const esc = value => (typeof escapeHtml === "function"
    ? escapeHtml(value)
    : String(value ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#039;" }[c])));
  const icon = category => (typeof categoryIcon === "function" ? categoryIcon(category) : "✨");
  const say = message => (typeof toast === "function" ? toast(message) : console.log(message));

  let root = null;
  let state = null;
  let me = { code: "", playerId: "" };
  let draft = "";
  let typingFrom = { playerId: "", text: "", bombId: 0 };
  let lastEventAt = 0;
  let typingTimer = null;
  let sending = false;
  let countdownTimer = null;

  /* ------------------------------------------------------------------ */
  /* Session                                                             */

  function saveSession(code, playerId) {
    me = { code, playerId };
    try { sessionStorage.setItem(STORE_KEY, JSON.stringify(me)); } catch {}
  }

  function clearSession() {
    me = { code: "", playerId: "" };
    state = null;
    draft = "";
    try { sessionStorage.removeItem(STORE_KEY); } catch {}
  }

  function storedSession() {
    try { return JSON.parse(sessionStorage.getItem(STORE_KEY) || "null"); } catch { return null; }
  }

  function profile() {
    const p = (typeof getProfile === "function" ? getProfile() : null) || {};
    return { name: String(p.name || "").trim(), avatar: String(p.icon || p.avatar || "") };
  }

  function walletToken() {
    try { return session?.walletToken || ""; } catch { return ""; }
  }

  /* ------------------------------------------------------------------ */
  /* Sons (générés, aucun fichier à charger)                             */

  let audio = null;
  function tone({ freq = 440, to = freq, ms = 120, type = "sine", gain = 0.08, noise = false }) {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      const t = audio.currentTime;
      const g = audio.createGain();
      g.gain.setValueAtTime(gain, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
      g.connect(audio.destination);
      if (noise) {
        const buffer = audio.createBuffer(1, audio.sampleRate * ms / 1000, audio.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < data.length; i += 1) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length);
        const src = audio.createBufferSource();
        src.buffer = buffer;
        src.connect(g);
        src.start(t);
      } else {
        const osc = audio.createOscillator();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, t);
        osc.frequency.exponentialRampToValueAtTime(Math.max(30, to), t + ms / 1000);
        osc.connect(g);
        osc.start(t);
        osc.stop(t + ms / 1000);
      }
    } catch {}
  }
  const sounds = {
    pass: () => tone({ freq: 520, to: 900, ms: 140, type: "triangle" }),
    refused: () => tone({ freq: 220, to: 160, ms: 180, type: "square", gain: 0.05 }),
    boom: () => { tone({ noise: true, ms: 700, gain: 0.35 }); tone({ freq: 120, to: 40, ms: 600, type: "sine", gain: 0.3 }); },
    win: () => [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => tone({ freq: f, ms: 180, type: "triangle" }), i * 130))
  };

  /* ------------------------------------------------------------------ */
  /* Rendu                                                               */

  function mount() {
    if (root?.isConnected) return root;
    root = document.createElement("div");
    root.id = "ptbBomb";
    root.className = "ptb-bomb";
    root.setAttribute("role", "dialog");
    root.setAttribute("aria-modal", "true");
    root.setAttribute("aria-label", "Mode Bombe");
    document.body.appendChild(root);
    document.documentElement.classList.add("ptb-bomb-open");
    return root;
  }

  function unmount() {
    clearInterval(countdownTimer);
    if (timerFrame) cancelAnimationFrame(timerFrame);
    timerFrame = 0;
    root?.remove();
    root = null;
    document.documentElement.classList.remove("ptb-bomb-open");
    window.PtitBacPrivateLobby?.closeInvite?.();
    window.PtitBacPublicSearch?.destroy?.();
    try { window.PtitBacRoomComms?.sync?.(); } catch {}
  }

  function avatar(player, className = "") {
    if (window.PtitBacAvatars?.markup) {
      return window.PtitBacAvatars.markup(player.avatar, `pbb-avatar-img ${className}`, "", player.name);
    }
    return `<span class="pbb-avatar-fallback ${className}">${esc(String(player.name || "?").charAt(0).toUpperCase())}</span>`;
  }

  function hearts(player) {
    const total = Number(state?.startLives || 3);
    let html = "";
    for (let i = 0; i < total; i += 1) {
      html += `<i class="pbb-heart ${i < player.lives ? "on" : "off"}" aria-hidden="true"></i>`;
    }
    return `<span class="pbb-hearts" aria-label="${player.lives} vie(s)">${html}</span>`;
  }

  /** Pièces et gemmes réelles du joueur (même source que l'accueil). */
  function wallet() {
    let eco = null;
    try { eco = window.PtitBacEconomy?.state?.(); } catch {}
    let coins = Number(eco?.coins);
    if (!Number.isFinite(coins)) {
      try { coins = Number(session?.walletBalance); } catch { coins = 0; }
    }
    return {
      coins: Math.max(0, Math.floor(Number(coins) || 0)),
      gems: Math.max(0, Math.floor(Number(eco?.gems) || 0))
    };
  }

  function formatCount(value) {
    return Number(value || 0).toLocaleString("fr-FR").replace(/\u202f/g, " ");
  }

  function header() {
    const money = wallet();
    return `
      <header class="pbb-header">
        <button class="pbb-back" id="pbbBack" type="button" aria-label="Quitter le mode Bombe">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 4 7 12l8 8" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </button>
        <div class="pbb-brand">
          <img class="pbb-brand-logo" src="/ptitbac.logo.png" alt="P’tit Bac">
          <span class="pbb-brand-tag">BOMBE<img src="/bombe-bomb.png" alt=""></span>
        </div>
        <div class="pbb-wallet" aria-label="Ton portefeuille">
          <span class="pbb-wallet-pill"><img src="/coin.png" alt=""><b data-pbb-coins>${formatCount(money.coins)}</b><span class="pbb-sr">pièces</span></span>
          <span class="pbb-wallet-pill"><img src="/gem.png" alt=""><b data-pbb-gems>${formatCount(money.gems)}</b><span class="pbb-sr">gemmes</span></span>
        </div>
      </header>`;
  }

  function refreshWallet() {
    if (!root) return;
    const money = wallet();
    root.querySelectorAll("[data-pbb-coins]").forEach(node => { node.textContent = formatCount(money.coins); });
    root.querySelectorAll("[data-pbb-gems]").forEach(node => { node.textContent = formatCount(money.gems); });
  }

  /* ------------------------------------------------------------------ */
  /* Recherche publique : composant commun avec le Classique              */
  /* (public-search-v1.js), configuré avec les règles Bombe réelles.      */

  function bombPublicConfig() {
    const settings = state.settings || {};
    const range = Array.isArray(settings.fuseRange) ? settings.fuseRange : null;
    const difficulty = settings.difficulty === "mixed"
      ? "Mixte"
      : ({ beginner: "Débutant", medium: "Moyen", hard: "Difficile" })[settings.difficulty] || "Mixte";
    const mine = state.players.find(player => player.id === me.playerId);
    return {
      variant: "bomb",
      code: state.code,
      modeLabel: "BOMBE",
      maxPlayers: Number(state.maxPlayers) || 6,
      serverOffsetMs: clockOffset,
      searchStartedAt: Number(state.searchStartedAt) || 0,
      searchMinMs: Number(state.searchMinMs) || 0,
      countdownEndsAt: Number(state.countdownEndsAt) || 0,
      players: state.players.map(player => ({
        id: player.id,
        name: player.name,
        avatarHtml: avatar(player),
        avatarKey: player.avatar || "",
        isSelf: player.id === me.playerId,
        connected: player.connected !== false
      })),
      settings: [
        { key: "lives", label: "Nombre de vies", icon: "/heart.png", value: String(Number(settings.lives) || Number(state.startLives) || 3) },
        { key: "fuse", label: "Temps", icon: "/lobby-clock.png", value: range ? `${range[0]} à ${range[1]} s` : `${Number(settings.fuseSeconds) || 20} s` },
        { key: "showTimer", label: "Affichage du timer", icon: window.PtitBacPrivateLobby?.icons?.eye || "/info.png", value: settings.showTimer === false ? "Non" : "Oui", valueClass: "is-green" },
        { key: "difficulty", label: "Difficulté", icon: "/difficulty.png", value: difficulty, valueClass: "is-green" }
      ],
      chat: {
        code: state.code,
        playerId: me.playerId,
        name: mine?.name || "Joueur",
        avatar: mine?.avatar || ""
      }
    };
  }

  function renderQuickLobby() {
    const search = window.PtitBacPublicSearch;
    const cfg = bombPublicConfig();
    // Mise à jour en place : la bombe et les emplacements gardent leur animation.
    if (root?.isConnected && search.isMounted("bomb", state.code)) {
      search.update(cfg);
      return;
    }
    mount().innerHTML = search.markup(cfg);
    root.classList.remove("has-plv4");
    root.classList.add("has-pubq");
    search.mount(root.querySelector("main.pubq"), cfg, { onBack: leave });
  }

  /* ------------------------------------------------------------------ */
  /* Salon privé : composant commun avec le Classique                     */
  /* (private-lobby-v4.js), configuré avec les réglages Bombe.            */

  const LIVES_OPTIONS = [1, 2, 3, 4, 5];
  const FUSE_OPTIONS = [15, 20, 25, 30];
  const DIFFICULTIES = ["beginner", "medium", "hard"];
  const DIFFICULTY_LABELS = { beginner: "Débutant", medium: "Moyen", hard: "Difficile" };

  function bombSettings() {
    const raw = state?.settings || {};
    return {
      lives: LIVES_OPTIONS.includes(Number(raw.lives)) ? Number(raw.lives) : Number(state?.startLives) || 3,
      fuseSeconds: FUSE_OPTIONS.includes(Number(raw.fuseSeconds)) ? Number(raw.fuseSeconds) : 20,
      showTimer: raw.showTimer !== false,
      difficulty: DIFFICULTIES.includes(raw.difficulty) ? raw.difficulty : "beginner"
    };
  }

  function bombLaunchState() {
    const min = Number(state.minPlayers) || 2;
    const humansReady = state.players.every(player => player.isBot || (player.connected && player.ready));
    if (state.players.length < min) return { ok: false, hint: `Il faut au moins ${min} joueurs pour lancer la partie.` };
    if (!humansReady) return { ok: false, hint: "Tous les joueurs doivent être prêts." };
    return { ok: true, hint: "" };
  }

  function bombPrivateConfig() {
    const isHost = state.hostId === me.playerId;
    const settings = bombSettings();
    const mine = state.players.find(player => player.id === me.playerId);
    const launch = bombLaunchState();
    return {
      variant: "bomb",
      code: state.code,
      title: "Salon Privé",
      modeLabel: "BOMBE",
      privacy: { label: "Privé", toggleable: false },
      isHost,
      settings: [
        { key: "lives", label: "Nombre de vies", desc: "Vies de chaque joueur", icon: "/heart.png", value: String(settings.lives), editable: isHost },
        { key: "fuseSeconds", label: "Temps", desc: "Compte à rebours", icon: "/lobby-clock.png", value: `${settings.fuseSeconds} s`, editable: isHost },
        { key: "showTimer", label: "Affichage du timer", desc: "Visible des joueurs", icon: window.PtitBacPrivateLobby?.icons?.eye || "", kind: "toggle", on: settings.showTimer, editable: isHost },
        { key: "difficulty", label: "Difficulté", desc: "Répartition des catégories", icon: "/difficulty.png", value: DIFFICULTY_LABELS[settings.difficulty], valueClass: `is-difficulty is-${settings.difficulty}`, editable: isHost }
      ],
      infoLines: [
        "<b>Nombre de vies</b> : de 1 à 5 par joueur, uniquement pour cette partie (les vies de ton compte ne changent pas).",
        "<b>Temps</b> : la mèche dure 15, 20, 25 ou 30 s et ne repart pas de zéro quand la bombe passe.",
        "<b>Affichage du timer</b> : sur NON, le compte à rebours est caché, mais la bombe explose toujours à l’heure.",
        "<b>Difficulté</b> — Débutant : 100 % de catégories faciles. Moyen : 30 % faciles, 70 % moyennes. Difficile : 20 % faciles, 30 % moyennes, 50 % difficiles."
      ],
      players: state.players.map(player => ({
        id: player.id,
        name: player.name,
        avatarHtml: avatar(player),
        level: Number(player.level) || 0,
        isHost: player.id === state.hostId,
        isSelf: player.id === me.playerId,
        isBot: player.isBot === true,
        ready: player.isBot || (player.connected && player.ready === true),
        offline: !player.isBot && !player.connected,
        canKick: isHost && player.id !== me.playerId
      })),
      maxPlayers: state.maxPlayers,
      ready: mine?.ready === true,
      canStart: launch.ok,
      startHint: launch.ok
        ? (isHost ? "Tout le monde est prêt : tu peux lancer la partie !" : "Tout le monde est prêt : l’hôte va lancer la partie.")
        : launch.hint,
      extraActions: isHost
        ? `<button class="plv4-addbot" id="pbbBot" type="button" ${state.players.length >= state.maxPlayers ? "disabled" : ""}>+ Ajouter un bot</button>`
        : ""
    };
  }

  function cycle(list, current, dir) {
    let index = list.indexOf(current);
    if (index < 0) index = 0;
    return list[(index + dir + list.length) % list.length];
  }

  function updateBombSetting(key, dir) {
    const next = bombSettings();
    if (key === "lives") next.lives = cycle(LIVES_OPTIONS, next.lives, dir);
    else if (key === "fuseSeconds") next.fuseSeconds = cycle(FUSE_OPTIONS, next.fuseSeconds, dir);
    else if (key === "difficulty") next.difficulty = cycle(DIFFICULTIES, next.difficulty, dir);
    else if (key === "showTimer") next.showTimer = !next.showTimer;
    else return;
    root?.querySelectorAll("[data-plv4-step], [data-plv4-toggle]").forEach(button => { button.disabled = true; });
    emit("bomb:updateSettings", next, res => {
      if (res?.ok) return;
      say(res?.error || "Impossible de modifier ce paramètre.");
      render();
    });
  }

  function renderPrivateLobby() {
    const lobby = window.PtitBacPrivateLobby;
    const cfg = bombPrivateConfig();
    mount().innerHTML = lobby.markup(cfg);
    root.classList.remove("has-pubq");
    root.classList.add("has-plv4");
    lobby.bind(root.querySelector("main.plv4"), cfg, {
      onBack: leave,
      onStep: updateBombSetting,
      onToggle: key => updateBombSetting(key, 1),
      onReady: event => {
        const button = event.currentTarget;
        const mine = state.players.find(player => player.id === me.playerId);
        button.disabled = true;
        emit("bomb:setReady", { ready: !(mine?.ready === true) }, res => {
          button.disabled = false;
          if (!res?.ok) say(res?.error || "Connexion interrompue. Réessaie.");
        });
      },
      onStart: event => {
        const button = event.currentTarget;
        if (button.disabled) return;
        button.disabled = true;
        emit("bomb:start", {}, res => {
          if (res?.ok) return;
          button.disabled = false;
          say(res?.error || "Impossible de lancer la partie.");
        });
      },
      onKick: targetId => emit("bomb:kick", { targetId })
    });
    root.querySelector("#pbbBot")?.addEventListener("click", () => emit("bomb:addBot"));
  }

  function renderLobby() {
    if (state.mode === "quick") return renderQuickLobby();
    return renderPrivateLobby();
  }

  /*
   * Placement en cercle : les joueurs sont répartis régulièrement, le
   * premier en haut, puis dans le sens des aiguilles d'une montre (c'est
   * l'ordre de passage de la bombe). Rayon et taille des cartes en % de
   * l'arène carrée : rien ne déborde, de 2 à 8 joueurs.
   */
  const SEAT_RADIUS = 39;

  function seatSize(count) {
    if (count <= 3) return 19;
    if (count <= 5) return 17.5;
    if (count <= 6) return 16.5;
    return 15.5;
  }

  /** Angle d'un siège, en degrés, 0 = en haut, sens horaire. */
  function seatAngle(index, count) {
    return (360 / Math.max(1, count)) * index;
  }

  function seatPosition(index, count) {
    const rad = (seatAngle(index, count) - 90) * Math.PI / 180;
    return { x: 50 + SEAT_RADIUS * Math.cos(rad), y: 50 + SEAT_RADIUS * Math.sin(rad) };
  }

  // Rotation cumulée de la flèche : elle tourne toujours dans le sens du jeu.
  let arrowTurn = null;

  function nextArrowTurn(targetAngle) {
    if (arrowTurn === null) return targetAngle;
    let turn = targetAngle;
    while (turn < arrowTurn - 0.5) turn += 360;
    // Même joueur (bombe gardée) : pas de tour complet.
    return turn;
  }

  function animateArrow(orbit, from, to) {
    if (!orbit) return;
    orbit.style.transform = `rotate(${to}deg)`;
    if (from === null || from === to || !orbit.animate) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    orbit.animate(
      [{ transform: `rotate(${from}deg)` }, { transform: `rotate(${to}deg)` }],
      { duration: Math.min(1100, 420 + (to - from) * 1.6), easing: "cubic-bezier(.25,.9,.3,1.08)" }
    );
  }

  function eventLine() {
    const event = state.lastEvent;
    if (!event) return "";
    const who = state.players.find(player => player.id === event.playerId);
    const name = esc(who?.name || "");
    if (event.type === "pass") return `<span class="pbb-line ok">✓ ${name} : <b>${esc(event.answer)}</b></span>`;
    if (event.type === "refused") return `<span class="pbb-line ko">✗ ${name} : ${esc(event.answer)} — ${esc(event.reason)}</span>`;
    if (event.type === "explode") return `<span class="pbb-line boom">💥 ${name} ${event.eliminated ? "est éliminé !" : "perd une vie !"}</span>`;
    if (event.type === "bomb") return `<span class="pbb-line">Nouvelle bombe : lettre <b>${esc(state.letter)}</b></span>`;
    if (event.type === "start") return '<span class="pbb-line">La bombe arrive…</span>';
    return "";
  }

  /* ------------------------------------------------------------------ */
  /* Anneau du compte à rebours (chronomètre réel du serveur)            */

  // Horloge commune des animations décoratives (secondes depuis l'ouverture).
  const decoClock = () => (performance.now() / 1000).toFixed(3);

  const TIMER_RADIUS = 23;                       // en unités du SVG central
  const TIMER_LENGTH = 2 * Math.PI * TIMER_RADIUS;
  let clockOffset = 0;                           // heure serveur - heure locale
  let clockSampleAt = 0;

  /*
   * Heure serveur : chaque message donne « serverNow - Date.now() », sous-estimé
   * du temps de trajet du message. On garde le meilleur échantillon (le plus
   * grand) sur une minute, pour que tous les joueurs voient le même temps
   * restant et qu'un message lent ne fasse pas sauter l'anneau.
   */
  function syncClock(serverNow) {
    const sample = Number(serverNow) - Date.now();
    if (!Number.isFinite(sample)) return;
    const stale = Date.now() - clockSampleAt > 60_000;
    if (!clockSampleAt || stale || sample > clockOffset || Math.abs(sample - clockOffset) > 5_000) {
      clockOffset = sample;
      clockSampleAt = Date.now();
    }
  }
  let timerFrame = 0;

  function fuseFraction() {
    if (!state || state.phase !== "playing" || !state.fuseEndsAt || !state.fuseMs) return 0;
    const left = state.fuseEndsAt - (Date.now() + clockOffset);
    return Math.max(0, Math.min(1, left / state.fuseMs));
  }

  function paintTimer() {
    timerFrame = 0;
    const ring = root?.querySelector(".pbb-timer-fill");
    if (!ring) return;
    const fraction = fuseFraction();
    ring.style.strokeDashoffset = String(TIMER_LENGTH * (1 - fraction));
    root.querySelector(".pbb-timer")?.classList.toggle("is-low", fraction > 0 && fraction < 0.25);
    if (fraction > 0) timerFrame = requestAnimationFrame(paintTimer);
  }

  function startTimer() {
    if (timerFrame) cancelAnimationFrame(timerFrame);
    timerFrame = requestAnimationFrame(paintTimer);
  }

  /* ------------------------------------------------------------------ */
  /* Séquence d'explosion : vol vers le joueur, explosion, retour        */
  /* L'événement vient du serveur (une seule fois par bombe) ; le client */
  /* ne fait que le représenter.                                          */

  const FLY_MS = 460;
  const BLAST_MS = 720;
  const RETURN_MS = 460;
  const SEQUENCE_MS = FLY_MS + BLAST_MS + RETURN_MS;
  let blast = null;            // { key, victimId, eliminated, startedAt }
  let lastBlastKey = "";

  function blastPhase() {
    if (!blast) return "none";
    const t = Date.now() - blast.startedAt;
    if (t < FLY_MS) return "flying";
    if (t < FLY_MS + BLAST_MS) return "impact";
    if (t < SEQUENCE_MS) return "return";
    return "none";
  }

  function heartsMarkup(lives) {
    return hearts({ lives });
  }

  function spawnExplosion(arena, at) {
    const boom = document.createElement("div");
    boom.className = "pbb-explosion";
    boom.style.left = `${at.x}%`;
    boom.style.top = `${at.y}%`;
    const colors = ["#ffd23f", "#ff5ad8", "#a36bff", "#fff3a0", "#ff8a1a"];
    let particles = "";
    for (let i = 0; i < 18; i += 1) {
      const angle = (360 / 18) * i + Math.random() * 14;
      const distance = 42 + Math.random() * 52;
      const rad = angle * Math.PI / 180;
      particles += `<i style="--dx:${(Math.cos(rad) * distance).toFixed(1)}px;--dy:${(Math.sin(rad) * distance).toFixed(1)}px;--c:${colors[i % colors.length]};--s:${(4 + Math.random() * 5).toFixed(1)}px;--d:${(380 + Math.random() * 260).toFixed(0)}ms"></i>`;
    }
    // Nuage de fumée juste après le flash, qui se disperse et s'efface.
    let smoke = "";
    for (let i = 0; i < 11; i += 1) {
      const angle = (360 / 11) * i + Math.random() * 30;
      const rad = angle * Math.PI / 180;
      const spread = 10 + Math.random() * 16;
      smoke += `<i style="--dx:${(Math.cos(rad) * spread).toFixed(1)}px;--dy:${(Math.sin(rad) * spread - 14 - Math.random() * 10).toFixed(1)}px;--z:${(34 + Math.random() * 22).toFixed(0)}px;--d:${(900 + Math.random() * 300).toFixed(0)}ms;--w:${(40 + Math.random() * 80).toFixed(0)}ms"></i>`;
    }
    boom.innerHTML = `<span class="pbb-smoke">${smoke}</span><span class="pbb-explosion-flash"></span><span class="pbb-explosion-wave"></span><span class="pbb-explosion-core"></span>${particles}`;
    arena.appendChild(boom);
    setTimeout(() => boom.remove(), 1500);
  }

  function playExplosion() {
    const arena = root?.querySelector(".pbb-arena");
    const wrap = root?.querySelector(".pbb-bomb-wrap");
    const index = state.players.findIndex(player => player.id === blast.victimId);
    if (!arena || !wrap || index < 0) return;

    const at = seatPosition(index, state.players.length);
    const size = arena.getBoundingClientRect().width;
    const dx = ((at.x - 50) / 100) * size;
    const dy = ((at.y - 50) / 100) * size;
    const base = "translate(-49.5%, -66.8%)";
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const card = () => root?.querySelectorAll(".pbb-seat")[index];
    const victim = () => state.players[index];
    const key = blast.key;

    if (wrap.animate && !reduce) {
      wrap.animate([
        { transform: `${base} translate(0, 0) scale(1)` },
        { transform: `${base} translate(${dx * 0.55}px, ${dy * 0.55 - 14}px) scale(1.08)`, offset: 0.55 },
        { transform: `${base} translate(${dx}px, ${dy}px) scale(.82)` }
      ], { duration: FLY_MS, easing: "cubic-bezier(.45,0,.75,.45)", fill: "forwards" });
    }

    // Impact : explosion sur la carte, carte grisée, vie retirée à l'écran.
    setTimeout(() => {
      if (blast?.key !== key || !root) return;
      wrap.classList.add("is-gone");
      spawnExplosion(arena, at);
      sounds.boom();
      if (blast.victimId === me.playerId) navigator.vibrate?.([120, 60, 220]);
      const node = card();
      if (node) {
        node.classList.add("is-hit");
        node.querySelector(".pbb-hearts")?.replaceWith(
          Object.assign(document.createElement("span"), { innerHTML: heartsMarkup(victim()?.lives || 0) }).firstElementChild
        );
      }
    }, FLY_MS);

    // Retour de la bombe au centre ; la carte reprend ses couleurs ou reste éliminée.
    setTimeout(() => {
      if (blast?.key !== key || !root) return;
      const node = card();
      if (node) {
        node.classList.remove("is-hit");
        // Élimination : carte grisée et étiquette tout de suite, même quand
        // cette explosion termine la partie (pas d'autre rendu avant la fin).
        if (victim()?.eliminated) {
          node.classList.add("is-out");
          if (!node.querySelector(".pbb-out-tag")) {
            node.insertAdjacentHTML("beforeend", '<span class="pbb-out-tag">Éliminé</span>');
          }
        }
      }
      wrap.classList.remove("is-gone");
      if (wrap.animate && !reduce) {
        wrap.getAnimations?.().forEach(animation => animation.cancel());
        wrap.animate([
          { transform: `${base} translate(${dx}px, ${dy}px) scale(.2)`, opacity: 0 },
          { transform: `${base} translate(0, 0) scale(1)`, opacity: 1 }
        ], { duration: RETURN_MS, easing: "cubic-bezier(.2,.9,.3,1.15)" });
      }
    }, FLY_MS + BLAST_MS);
  }

  function renderGame() {
    const count = state.players.length;
    const event = state.lastEvent || {};
    // Explosion en cours : annoncée par l'événement seul (jusqu'à la bombe
    // suivante ou la fin de partie). Personne ne tient la bombe pendant ce temps.
    const exploding = event.type === "explode";
    const holderId = exploding ? null : state.holderId;
    const holder = state.players.find(player => player.id === holderId);
    const holderIndex = state.players.findIndex(player => player.id === holderId);
    const mine = !!holderId && holderId === me.playerId;
    const size = seatSize(count);

    // Nouvelle explosion annoncée par le serveur : on la joue une seule fois.
    const blastKey = exploding ? `${event.bombId}:${event.at}` : "";
    const freshBlast = exploding && blastKey !== lastBlastKey;
    if (freshBlast) {
      lastBlastKey = blastKey;
      blast = { key: blastKey, victimId: event.playerId, eliminated: !!event.eliminated, startedAt: Date.now() };
    }
    const phase = exploding ? blastPhase() : "none";

    const seats = state.players.map((player, index) => {
      const at = seatPosition(index, count);
      const isVictim = phase !== "none" && blast?.victimId === player.id;
      // Avant l'impact, la carte du joueur touché montre encore son état d'avant.
      const shown = isVictim && phase === "flying"
        ? { ...player, lives: Math.min(Number(state.startLives || 3), player.lives + 1), eliminated: false }
        : player;
      const classes = [
        "pbb-seat",
        player.id === holderId ? "is-holder" : "",
        shown.eliminated && !(isVictim && phase === "impact") ? "is-out" : "",
        !player.connected ? "is-offline" : "",
        player.id === me.playerId ? "is-me" : "",
        isVictim && phase === "impact" ? "is-hit" : ""
      ].join(" ");
      return `
        <div class="${classes}" style="left:${at.x}%;top:${at.y}%">
          <span class="pbb-seat-avatar">${avatar(shown)}</span>
          <strong>${esc(player.name)}</strong>
          ${hearts(shown)}
          ${shown.eliminated ? '<span class="pbb-out-tag">Éliminé</span>' : ""}
        </div>`;
    }).join("");

    const typed = typingFrom.playerId === holderId && typingFrom.bombId === state.bombId ? typingFrom.text : "";
    const waitingText = !holder
      ? (exploding ? "💥 BOUM !" : "La bombe arrive…")
      : mine ? "" : `${holder.name} cherche${typed ? ` : « ${typed} »` : "…"}`;

    const previousTurn = arrowTurn;
    const targetTurn = holderIndex >= 0 ? nextArrowTurn(seatAngle(holderIndex, count)) : arrowTurn;

    mount().innerHTML = `
      <main class="pbb-screen pbb-game ${mine ? "is-my-turn" : ""}">
        ${header()}
        <section class="pbb-arena" style="--seat:${size}%" aria-label="Joueurs">
          <div class="pbb-ring" aria-hidden="true"></div>
          ${seats}
          <div class="pbb-core" aria-hidden="true" style="--deco-t:${decoClock()}">
            <svg class="pbb-core-rings" viewBox="0 0 100 100">
              <defs>
                <radialGradient id="pbbCoreGlow" cx="50%" cy="50%" r="50%">
                  <stop offset="0" stop-color="#7b4dff" stop-opacity=".38"/>
                  <stop offset=".55" stop-color="#3a1f9e" stop-opacity=".16"/>
                  <stop offset="1" stop-color="#1a0d5a" stop-opacity="0"/>
                </radialGradient>
              </defs>
              <circle cx="50" cy="50" r="49" fill="url(#pbbCoreGlow)"/>
              <g class="pbb-deco-spin is-slow">
                <circle cx="50" cy="50" r="47" class="pbb-deco-ticks"/>
              </g>
              <circle cx="50" cy="50" r="42" class="pbb-deco-outer"/>
              <g class="pbb-deco-spin is-reverse">
                <circle cx="50" cy="50" r="36" class="pbb-deco-segments"/>
                <path d="M14 50a36 36 0 0 1 9-24" class="pbb-deco-arc is-pink"/>
                <path d="M86 50a36 36 0 0 1-9 24" class="pbb-deco-arc is-pink"/>
              </g>
              <g class="pbb-deco-spin">
                <path d="M50 20a30 30 0 0 1 26 15" class="pbb-deco-arc"/>
                <path d="M50 80a30 30 0 0 1-26-15" class="pbb-deco-arc"/>
              </g>
              <circle cx="50" cy="50" r="27.5" class="pbb-deco-inner"/>
              <g class="pbb-deco-dots">
                ${Array.from({ length: 12 }, (_, i) => {
                  const a = (i * 30 - 90) * Math.PI / 180;
                  return `<circle cx="${(50 + 42 * Math.cos(a)).toFixed(2)}" cy="${(50 + 42 * Math.sin(a)).toFixed(2)}" r="${i % 3 === 0 ? 1.1 : .7}" style="--o:${(i * 0.23).toFixed(2)}"/>`;
                }).join("")}
              </g>
              <g class="pbb-timer ${state.fuseEndsAt ? "" : "is-empty"} ${state.showTimer === false ? "is-hidden" : ""}">
                <circle cx="50" cy="50" r="${TIMER_RADIUS}" class="pbb-timer-track"/>
                <circle cx="50" cy="50" r="${TIMER_RADIUS}" class="pbb-timer-fill"
                  style="stroke-dasharray:${TIMER_LENGTH.toFixed(2)};stroke-dashoffset:${(TIMER_LENGTH * (1 - fuseFraction())).toFixed(2)}"
                  transform="rotate(-90 50 50)"/>
              </g>
            </svg>
            <span class="pbb-motes"><i></i><i></i><i></i><i></i><i></i><i></i></span>
          </div>
          <div class="pbb-orbit ${holder ? "" : "is-hidden"}" aria-hidden="true">
            <img class="pbb-arrow" src="/bombe-arrow.png" alt="">
          </div>
          <div style="--deco-t:${decoClock()}" class="pbb-bomb-wrap ${state.checking ? "is-checking" : ""} ${phase === "impact" ? "is-gone" : ""} ${state.fuseEndsAt || state.fuseLit ? "is-lit" : ""}">
            <img class="pbb-bomb" src="/bombe-bomb.png" alt="Bombe">
            <span class="pbb-fuse" aria-hidden="true">
              <i class="pbb-flame-outer"></i>
              <i class="pbb-flame"></i>
              <i class="pbb-flame-core"></i>
              ${Array.from({ length: 10 }, (_, i) => `<i class="pbb-spark" style="--a:${i * 36 - 70}deg;--r:${14 + (i * 7) % 12}px;--t:${(0.55 + (i * 0.13) % 0.5).toFixed(2)}s;--w:${(-(i * 0.17) % 0.9).toFixed(2)}s"></i>`).join("")}
              <i class="pbb-ember e1"></i><i class="pbb-ember e2"></i><i class="pbb-ember e3"></i>
            </span>
          </div>
        </section>

        <section class="pbb-prompt" aria-live="polite">
          <div class="pbb-prompt-cat">
            <small>Catégorie</small>
            <strong><span class="pbb-prompt-icon" aria-hidden="true">${state.category ? icon(state.category) : "…"}</span>${esc(state.category || "…")}</strong>
          </div>
          <span class="pbb-prompt-sep" aria-hidden="true"></span>
          <div class="pbb-prompt-letter">
            <small>Lettre</small>
            <b>${esc(state.letter || "?")}</b>
          </div>
        </section>

        <div class="pbb-feed" aria-live="polite">${eventLine()}</div>

        <form class="pbb-answer" id="pbbForm" autocomplete="off">
          <input id="pbbInput" maxlength="40" autocomplete="off" autocapitalize="words" spellcheck="false"
            placeholder="${mine ? "Écris ta réponse..." : esc(waitingText)}"
            value="${mine ? esc(draft) : ""}" ${mine && !state.checking ? "" : "disabled"} aria-label="Ta réponse">
          <button type="submit" id="pbbSend" ${mine && !state.checking ? "" : "disabled"} aria-label="Envoyer">
            ${state.checking && mine ? '<span class="pbb-spinner"></span>' : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21.6 2.4 2.9 10.1c-.8.3-.8 1.5.1 1.8l6.9 2.2 2.2 6.9c.3.9 1.5.9 1.8.1L21.6 2.4Z" fill="currentColor"/><path d="m21.6 2.4-11.7 11.7" stroke="#5b2bd9" stroke-width="1.6"/></svg>'}
          </button>
        </form>
      </main>`;

    startTimer();
    if (freshBlast) playExplosion();

    // Flèche : part de sa position précédente et tourne jusqu'au porteur.
    if (holderIndex >= 0) {
      animateArrow(root.querySelector(".pbb-orbit"), previousTurn, targetTurn);
      arrowTurn = targetTurn;
    } else if (arrowTurn !== null) {
      root.querySelector(".pbb-orbit").style.transform = `rotate(${arrowTurn}deg)`;
    }

    root.querySelector("#pbbBack").onclick = () => {
      if (confirm("Quitter la partie ? Tu seras éliminé.")) leave();
    };

    const input = root.querySelector("#pbbInput");
    const form = root.querySelector("#pbbForm");
    if (mine && !state.checking) {
      input.focus({ preventScroll: true });
      const end = input.value.length;
      try { input.setSelectionRange(end, end); } catch {}
      input.oninput = () => {
        draft = input.value;
        clearTimeout(typingTimer);
        typingTimer = setTimeout(() => emit("bomb:typing", { text: draft }, null), 90);
      };
    }
    form.onsubmit = event => {
      event.preventDefault();
      if (!mine || sending) return;
      const answer = input.value.trim();
      if (!answer) return;
      sending = true;
      emit("bomb:answer", { answer }, res => {
        sending = false;
        if (!res?.ok) say(res?.error || "Réponse non envoyée.");
      });
    };
  }

  function renderFinished() {
    const winner = state.players.find(player => player.id === state.winnerId);
    const isHost = state.hostId === me.playerId;
    const won = winner?.id === me.playerId;
    const ranking = [...state.players].sort((a, b) => (b.id === state.winnerId) - (a.id === state.winnerId) || b.lives - a.lives);

    mount().innerHTML = `
      <main class="pbb-screen pbb-finished">
        ${header()}
        <section class="pbb-winner">
          <span class="pbb-winner-crown" aria-hidden="true">♛</span>
          <span class="pbb-winner-avatar">${winner ? avatar(winner) : ""}</span>
          <h1>${won ? "Tu as gagné !" : winner ? `${esc(winner.name)} gagne !` : "Partie terminée"}</h1>
          <p>${won ? "Dernier survivant de la bombe 💣" : "La bombe a eu raison des autres joueurs."}</p>
        </section>
        <ol class="pbb-ranking">
          ${ranking.map((player, index) => `
            <li class="${player.id === me.playerId ? "is-me" : ""}">
              <b>${index + 1}</b>${avatar(player)}<strong>${esc(player.name)}</strong>${hearts(player)}
            </li>`).join("")}
        </ol>
        <section class="pbb-lobby-actions">
          ${state.mode === "quick"
            ? '<button class="pbb-primary" id="pbbAgain" type="button">Rejouer</button>'
            : isHost
              ? '<button class="pbb-primary" id="pbbRestart" type="button">Rejouer</button>'
              : '<div class="pbb-wait">L’hôte peut relancer une partie.</div>'}
          <button class="pbb-secondary" id="pbbQuit" type="button">Retour à l’accueil</button>
        </section>
      </main>`;

    root.querySelector("#pbbBack").onclick = leave;
    root.querySelector("#pbbQuit").onclick = leave;
    // Un seul envoi par appui : le bouton reste désactivé jusqu'à la réponse
    // (un 2e appui recevait « Action impossible. » alors que la revanche avait réussi).
    root.querySelector("#pbbRestart")?.addEventListener("click", event => {
      const button = event.currentTarget;
      if (button.disabled) return;
      button.disabled = true;
      emit("bomb:restart", {}, res => {
        if (res?.ok) return;
        button.disabled = false;
        say(res?.error || "Action impossible.");
      });
    });
    root.querySelector("#pbbAgain")?.addEventListener("click", event => {
      const button = event.currentTarget;
      if (button.disabled) return;
      button.disabled = true;
      quick(() => { if (button.isConnected) button.disabled = false; });
    });
  }

  function render() {
    if (!state) return unmount();
    if (state.phase === "lobby") return renderLobby();
    root?.classList.remove("has-plv4", "has-pubq");
    window.PtitBacPrivateLobby?.closeInvite?.();
    try { window.PtitBacRoomComms?.sync?.(); } catch {}
    clearInterval(countdownTimer);
    if (state.phase === "playing") return renderGame();
    return renderFinished();
  }

  /* ------------------------------------------------------------------ */
  /* Réseau                                                              */

  function emit(event, extra = {}, cb = res => { if (!res?.ok) say(res?.error || "Action impossible."); }) {
    socket.emit(event, { code: me.code, playerId: me.playerId, ...extra }, cb || undefined);
  }

  function enter(res) {
    if (!res?.ok) return say(res?.error || "Impossible de rejoindre le mode Bombe.");
    saveSession(res.code, res.playerId);
    state = res.state;
    render();
  }

  function requireProfile() {
    const p = profile();
    if (!p.name) {
      say("Choisis d’abord ton pseudo.");
      return null;
    }
    return p;
  }

  function create() {
    const p = requireProfile();
    if (!p) return;
    socket.emit("bomb:create", { name: p.name, avatar: p.avatar, walletToken: walletToken() }, enter);
  }

  function quick(onDone) {
    if (typeof onDone !== "function") onDone = () => {};
    const p = requireProfile();
    if (!p) return onDone();
    clearSession();
    socket.emit("bomb:quick", { name: p.name, avatar: p.avatar, walletToken: walletToken() }, res => {
      onDone();
      enter(res);
    });
  }

  /**
   * Essaie de rejoindre un salon Bombe privé avec ce code.
   * onMissing() est appelé si ce n'est pas un code Bombe (salon Classique).
   */
  function tryJoin(rawCode, onMissing = () => say("Salon introuvable."), { onJoined = null } = {}) {
    const p = requireProfile();
    if (!p) return;
    const code = String(rawCode || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (code.length !== 5) return say("Entre le code à 5 caractères.");
    socket.emit("bomb:join", { code, name: p.name, avatar: p.avatar, walletToken: walletToken() }, res => {
      if (!res?.ok && /introuvable/i.test(String(res?.error || ""))) return onMissing();
      if (res?.ok && typeof onJoined === "function") onJoined();
      enter(res);
    });
  }

  /** Choix du mode avant de créer un salon depuis l'accueil. */
  function chooseMode({ onClassic }) {
    document.getElementById("pbbModePicker")?.remove();
    const picker = document.createElement("div");
    picker.id = "pbbModePicker";
    picker.className = "pbb-picker";
    picker.innerHTML = `
      <section class="pbb-picker-sheet" role="dialog" aria-modal="true" aria-labelledby="pbbPickerTitle">
        <h2 id="pbbPickerTitle">Quel mode pour ton salon ?</h2>
        <button class="pbb-picker-choice is-classic" data-mode="classic" type="button">
          <span class="pbb-picker-art">ABC</span>
          <strong>Classique</strong>
          <small>Toutes les catégories, manche par manche</small>
        </button>
        <button class="pbb-picker-choice is-bomb" data-mode="bomb" type="button">
          <span class="pbb-picker-art"><img src="/bombe-bomb.png" alt=""></span>
          <strong>Bombe</strong>
          <small>Réponds vite pour passer la bombe</small>
        </button>
        <button class="pbb-picker-cancel" data-mode="" type="button">Annuler</button>
      </section>`;
    document.body.appendChild(picker);
    const closePicker = () => picker.remove();
    picker.addEventListener("click", event => {
      const button = event.target.closest("[data-mode]");
      if (!button && event.target !== picker) return;
      closePicker();
      if (button?.dataset.mode === "classic") onClassic?.();
      if (button?.dataset.mode === "bomb") create();
    });
  }

  function leave() {
    if (me.code) socket.emit("bomb:leave", { code: me.code, playerId: me.playerId }, () => {});
    clearSession();
    unmount();
  }

  function close() {
    if (me.code) return leave();
    unmount();
  }


  function onState(next) {
    if (!next || next.code !== me.code) return;
    const previous = state;
    state = next;
    syncClock(next.serverNow);
    const event = next.lastEvent;
    // Un événement = type + bombe + heure (une passe et une explosion peuvent
    // tomber à la même milliseconde).
    const eventKey = event ? `${event.type}:${event.bombId || 0}:${event.at}` : "";

    if (event && eventKey !== lastEventAt) {
      lastEventAt = eventKey;
      if (event.type === "pass") {
        sounds.pass();
        if (event.playerId === me.playerId) draft = "";
      } else if (event.type === "refused" && event.playerId === me.playerId) {
        sounds.refused();
        navigator.vibrate?.(60);
      } else if (event.type === "explode") {
        // Son et vibration au moment de l'impact (voir playExplosion).
      } else if (event.type === "bomb") {
        draft = "";
      } else if (event.type === "start") {
        arrowTurn = null;
      } else if (event.type === "finished" && next.winnerId === me.playerId) {
        sounds.win();
      }
    }

    if (previous?.holderId !== next.holderId) typingFrom = { playerId: "", text: "", bombId: 0 };
    if (root) render();

    // Petite secousse de l'écran quand une réponse est refusée.
    if (event?.type === "refused" && event.playerId === me.playerId && root) {
      root.querySelector(".pbb-answer")?.classList.add("is-refused");
    }
  }

  function onTyping(data) {
    if (!state || state.phase !== "playing" || data?.playerId !== state.holderId || data.playerId === me.playerId) return;
    typingFrom = { playerId: data.playerId, text: String(data.text || ""), bombId: data.bombId };
    const input = root?.querySelector("#pbbInput");
    const holder = state.players.find(player => player.id === data.playerId);
    if (input && holder) input.placeholder = `${holder.name} cherche${typingFrom.text ? ` : « ${typingFrom.text} »` : "…"}`;
  }

  function reconnect() {
    const saved = storedSession();
    if (!saved?.code || !saved?.playerId) return;
    me = saved;
    // Le siège est rattaché au portefeuille : le serveur refuse une reprise sans lui.
    socket.emit("bomb:reconnect", { ...saved, walletToken: walletToken() }, res => {
      if (!res?.ok) {
        clearSession();
        if (root && !state) unmount();
        return;
      }
      enter(res);
    });
  }

  function start() {
    if (typeof socket === "undefined") return;
    socket.on("bomb:state", onState);
    socket.on("bomb:typing", onTyping);
    socket.on("economy:update", () => setTimeout(refreshWallet, 0));
    socket.on("wallet:update", () => setTimeout(refreshWallet, 0));
    socket.on("game:takenOver", data => {
      if (data?.mode !== "bomb") return;
      clearSession();
      unmount();
      say("Ta partie Bombe a été reprise sur un autre appareil.");
    });
    socket.on("bomb:kicked", () => {
      say("Tu as été retiré du salon Bombe.");
      clearSession();
      unmount();
    });
    socket.on("connect", reconnect);
    if (socket.connected) reconnect();
  }

  /** Vocal / chat du salon privé Bombe (lu par ui-runtime-v1.js). */
  function commsContext() {
    if (!root?.isConnected || !state || state.mode !== "private" || state.phase !== "lobby" || !me.code) return null;
    const mine = state.players.find(player => player.id === me.playerId);
    if (!mine) return null;
    return {
      playerId: me.playerId,
      user: { id: mine.id, name: mine.name, avatar: mine.avatar },
      state: {
        mode: "private",
        phase: "lobby",
        code: state.code,
        players: state.players.map(player => ({ id: player.id, name: player.name, avatar: player.avatar }))
      }
    };
  }

  window.PtitBacBomb = {
    /** Bouton Bombe de l'accueil : recherche d'une partie publique. */
    open() {
      if (me.code && state) return render();
      quick();
    },
    quick,
    create,
    tryJoin,
    /** Reprise d'une partie Bombe en cours sur un autre appareil. */
    resume(code, playerId) {
      if (!code || !playerId) return;
      saveSession(code, playerId);
      reconnect();
    },
    chooseMode,
    close,
    commsContext
  };

  start();
})();
