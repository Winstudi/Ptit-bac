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
    root?.remove();
    root = null;
    document.documentElement.classList.remove("ptb-bomb-open");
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

  function renderQuickLobby() {
    const offset = Number(state.serverNow || Date.now()) - Date.now();
    const seconds = () => Math.max(0, Math.ceil((Number(state.quickStartsAt || 0) - (Date.now() + offset)) / 1000));
    const slots = Array.from({ length: 6 }, (_, index) => state.players[index]);

    mount().innerHTML = `
      <main class="pbb-screen pbb-lobby pbb-quick">
        ${header()}
        <section class="pbb-search">
          <div class="pbb-search-bomb">
            <img src="/bombe-bomb.png" alt="">
            <span class="pbb-search-ring" aria-hidden="true"></span>
          </div>
          <h1>Recherche de joueurs…</h1>
          <p id="pbbQuickTimer">La partie commence dans <b>${seconds()}</b> s</p>
        </section>
        <ul class="pbb-lobby-list pbb-quick-list">
          ${slots.map(player => player ? `
            <li class="pbb-lobby-player is-in">
              <span class="pbb-lobby-avatar">${avatar(player)}</span>
              <strong>${esc(player.name)}${player.id === me.playerId ? " <small>Toi</small>" : ""}</strong>
            </li>` : `
            <li class="pbb-lobby-player is-empty is-searching">
              <span class="pbb-lobby-avatar"><span class="pbb-spinner"></span></span>
              <strong>Recherche…</strong>
            </li>`).join("")}
        </ul>
        <ol class="pbb-rules pbb-rules-compact">
          <li><b>💣</b><span>Réponds avec la lettre et la catégorie pour passer la bombe.</span></li>
          <li><b>❤️</b><span>3 vies : la mèche est secrète, ne garde pas la bombe trop longtemps !</span></li>
        </ol>
        <section class="pbb-lobby-actions">
          <button class="pbb-secondary" id="pbbCancel" type="button">Annuler la recherche</button>
        </section>
      </main>`;

    root.querySelector("#pbbBack").onclick = leave;
    root.querySelector("#pbbCancel").onclick = leave;
    clearInterval(countdownTimer);
    countdownTimer = setInterval(() => {
      const label = root?.querySelector("#pbbQuickTimer b");
      if (!label || state?.phase !== "lobby") return clearInterval(countdownTimer);
      label.textContent = String(seconds());
    }, 250);
  }

  function renderLobby() {
    if (state.mode === "quick") return renderQuickLobby();
    const isHost = state.hostId === me.playerId;
    const players = state.players.map(player => `
      <li class="pbb-lobby-player ${player.id === state.hostId ? "is-host" : ""}">
        <span class="pbb-lobby-avatar">${avatar(player)}</span>
        <strong>${esc(player.name)}${player.id === me.playerId ? " <small>Toi</small>" : ""}</strong>
        <span class="pbb-lobby-state">${player.isBot ? "Bot" : player.connected ? (player.id === state.hostId ? "Hôte" : "Prêt") : "Déconnecté"}</span>
        ${isHost && player.id !== me.playerId ? `<button class="pbb-kick" data-kick="${esc(player.id)}" type="button" aria-label="Retirer ${esc(player.name)}">×</button>` : ""}
      </li>`).join("");
    const empty = Math.max(0, Math.min(state.maxPlayers, 8) - state.players.length);

    mount().innerHTML = `
      <main class="pbb-screen pbb-lobby">
        ${header()}
        <section class="pbb-lobby-head">
          <h1>Salon Bombe</h1>
          <button class="pbb-code" id="pbbCopy" type="button" aria-label="Copier le code ${esc(state.code)}">${esc(state.code)}<small>Copier</small></button>
          <p>Partage ce code à tes amis · ${state.players.length}/${state.maxPlayers} joueurs</p>
        </section>
        <ul class="pbb-lobby-list">
          ${players}
          ${Array.from({ length: empty }, () => '<li class="pbb-lobby-player is-empty"><span class="pbb-lobby-avatar"></span><strong>Place libre</strong></li>').join("")}
        </ul>
        <section class="pbb-lobby-actions">
          ${isHost ? `
            <button class="pbb-secondary" id="pbbBot" type="button" ${state.players.length >= state.maxPlayers ? "disabled" : ""}>+ Ajouter un bot</button>
            <button class="pbb-primary" id="pbbStart" type="button" ${state.players.length < 2 ? "disabled" : ""}>
              ${state.players.length < 2 ? "En attente d’un 2ᵉ joueur…" : "Lancer la partie"}
            </button>` : `
            <div class="pbb-wait"><span class="pbb-spinner"></span>En attente de l’hôte…</div>`}
        </section>
      </main>`;

    root.querySelector("#pbbBack").onclick = leave;
    root.querySelector("#pbbCopy").onclick = async () => {
      try { await navigator.clipboard.writeText(state.code); say("Code copié !"); } catch { say(`Code : ${state.code}`); }
    };
    root.querySelector("#pbbBot")?.addEventListener("click", () => emit("bomb:addBot"));
    root.querySelector("#pbbStart")?.addEventListener("click", () => emit("bomb:start"));
    root.querySelectorAll("[data-kick]").forEach(button => {
      button.onclick = () => emit("bomb:kick", { targetId: button.dataset.kick });
    });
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

  function renderGame() {
    const count = state.players.length;
    const holder = state.players.find(player => player.id === state.holderId);
    const holderIndex = state.players.findIndex(player => player.id === state.holderId);
    const mine = state.holderId === me.playerId;
    const event = state.lastEvent || {};
    const exploding = event.type === "explode" && !state.holderId;
    const size = seatSize(count);

    const seats = state.players.map((player, index) => {
      const at = seatPosition(index, count);
      const classes = [
        "pbb-seat",
        player.id === state.holderId ? "is-holder" : "",
        player.eliminated ? "is-out" : "",
        !player.connected ? "is-offline" : "",
        player.id === me.playerId ? "is-me" : "",
        exploding && event.playerId === player.id ? "is-hit" : ""
      ].join(" ");
      return `
        <div class="${classes}" style="left:${at.x}%;top:${at.y}%">
          <span class="pbb-seat-avatar">${avatar(player)}</span>
          <strong>${esc(player.name)}</strong>
          ${hearts(player)}
        </div>`;
    }).join("");

    const typed = typingFrom.playerId === state.holderId && typingFrom.bombId === state.bombId ? typingFrom.text : "";
    const waitingText = !holder
      ? (exploding ? "💥 BOUM !" : "La bombe arrive…")
      : mine ? "" : `${holder.name} cherche${typed ? ` : « ${typed} »` : "…"}`;

    const previousTurn = arrowTurn;
    const targetTurn = holderIndex >= 0 ? nextArrowTurn(seatAngle(holderIndex, count)) : arrowTurn;

    mount().innerHTML = `
      <main class="pbb-screen pbb-game ${mine ? "is-my-turn" : ""} ${exploding ? "is-exploding" : ""}">
        ${header()}
        <section class="pbb-arena" style="--seat:${size}%" aria-label="Joueurs">
          <div class="pbb-ring" aria-hidden="true"></div>
          ${seats}
          <div class="pbb-core" aria-hidden="true">
            <svg class="pbb-core-rings" viewBox="0 0 100 100">
              <circle cx="50" cy="50" r="48" class="pbb-core-outer"/>
              <circle cx="50" cy="50" r="33" class="pbb-core-inner"/>
              <path d="M17 50a33 33 0 0 0 33 33" class="pbb-core-arc"/>
              <path d="M76 26a33 33 0 0 1 7 20" class="pbb-core-arc is-small"/>
            </svg>
          </div>
          <div class="pbb-orbit ${holder ? "" : "is-hidden"}" aria-hidden="true">
            <img class="pbb-arrow" src="/bombe-arrow.png" alt="">
          </div>
          <div class="pbb-bomb-wrap ${state.checking ? "is-checking" : ""}">
            <img class="pbb-bomb" src="/bombe-bomb.png" alt="Bombe">
            <span class="pbb-fuse" aria-hidden="true">
              <i class="pbb-flame"></i>
              <i class="pbb-spark s1"></i><i class="pbb-spark s2"></i><i class="pbb-spark s3"></i>
              <i class="pbb-spark s4"></i><i class="pbb-spark s5"></i><i class="pbb-spark s6"></i>
            </span>
            ${exploding ? '<span class="pbb-blast"></span>' : ""}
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
    root.querySelector("#pbbRestart")?.addEventListener("click", () => emit("bomb:restart"));
    root.querySelector("#pbbAgain")?.addEventListener("click", quick);
  }

  function render() {
    if (!state) return unmount();
    if (state.phase === "lobby") return renderLobby();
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

  function quick() {
    const p = requireProfile();
    if (!p) return;
    clearSession();
    socket.emit("bomb:quick", { name: p.name, avatar: p.avatar, walletToken: walletToken() }, enter);
  }

  /**
   * Essaie de rejoindre un salon Bombe privé avec ce code.
   * onMissing() est appelé si ce n'est pas un code Bombe (salon Classique).
   */
  function tryJoin(rawCode, onMissing = () => say("Salon introuvable.")) {
    const p = requireProfile();
    if (!p) return;
    const code = String(rawCode || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (code.length !== 5) return say("Entre le code à 5 caractères.");
    socket.emit("bomb:join", { code, name: p.name, avatar: p.avatar, walletToken: walletToken() }, res => {
      if (!res?.ok && /introuvable/i.test(String(res?.error || ""))) return onMissing();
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
    const event = next.lastEvent;

    if (event && event.at !== lastEventAt) {
      lastEventAt = event.at;
      if (event.type === "pass") {
        sounds.pass();
        if (event.playerId === me.playerId) draft = "";
      } else if (event.type === "refused" && event.playerId === me.playerId) {
        sounds.refused();
        navigator.vibrate?.(60);
      } else if (event.type === "explode") {
        sounds.boom();
        if (event.playerId === me.playerId) navigator.vibrate?.([120, 60, 220]);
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
    socket.emit("bomb:reconnect", saved, res => {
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
    socket.on("bomb:kicked", () => {
      say("Tu as été retiré du salon Bombe.");
      clearSession();
      unmount();
    });
    socket.on("connect", reconnect);
    if (socket.connected) reconnect();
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
    chooseMode,
    close
  };

  start();
})();
