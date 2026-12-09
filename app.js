/*
 * iPhone / iPad : Safari zoome sur un champ de saisie dont le texte fait moins
 * de 16 px (code de salon, chat, connexion), ce qui décale l'écran en pleine
 * partie. maximum-scale=1 supprime ce zoom automatique sans toucher au
 * design ; iOS garde le zoom manuel (pincement). Android n'est pas concerné.
 */
(() => {
  try {
    const ua = navigator.userAgent || "";
    const iOS = /iP(hone|ad|od)/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    const meta = document.querySelector('meta[name="viewport"]');
    if (iOS && meta && !/maximum-scale/.test(meta.content)) meta.content += ", maximum-scale=1";
  } catch {}
})();

const CLIENT_BUILD = "1.61.0";
const socket = io({ auth: callback => callback({ sessionToken:localStorage.getItem("ptitbac_account_session") || "" }) });
const app = document.getElementById("app");
const toastEl = document.getElementById("toast");

const session = {
  code: localStorage.getItem("petitbac_code") || "",
  playerId: localStorage.getItem("petitbac_playerId") || "",
  state: null,
  localAnswers: {},
  timerHandle: null,
  walletToken: localStorage.getItem("petitbac_walletToken") || "",
  walletBalance: Number(localStorage.getItem("petitbac_walletBalance") || "0"),
  serverTimeOffsetMs: 0,
};

function getProfile() {
  return {
    name: localStorage.getItem("petitbac_profile_name") || "",
    icon: localStorage.getItem("petitbac_profile_icon") || "🐼"
  };
}

function saveProfile(name, icon) {
  localStorage.setItem("petitbac_profile_name", String(name || "").trim().slice(0, 24));
  localStorage.setItem("petitbac_profile_icon", icon || "🐼");
}

function getCoins() {
  return Math.max(0, Math.floor(Number(session.walletBalance) || 0));
}

function setWalletState(token, balance) {
  if (token) {
    session.walletToken = token;
    localStorage.setItem("petitbac_walletToken", token);
  }
  if (Number.isFinite(Number(balance))) {
    session.walletBalance = Math.max(0, Math.floor(Number(balance)));
    localStorage.setItem("petitbac_walletBalance", String(session.walletBalance));
  }
}

function initWallet(cb = () => {}) {
  socket.emit("wallet:init", { token: session.walletToken }, res => {
    if (!res?.ok) return cb(false);
    setWalletState(res.token, res.balance);
    document.dispatchEvent(new CustomEvent("ptitbac:wallet-ready", {
      detail: {
        walletToken: session.walletToken,
        balance: session.walletBalance
      }
    }));
    cb(true);
  });
}

/*
 * Heure du serveur. Chaque état reçu donne un échantillon « serverNow - heure
 * locale » qui sous-estime le vrai décalage du temps de trajet du message.
 * On garde donc le plus grand échantillon récent (le message le plus rapide)
 * au lieu du dernier : un message lent ne fait plus reculer les comptes à
 * rebours. Un écart de plus de 5 s (horloge du téléphone changée) repart à zéro.
 */
const serverClockSamples = [];
const SERVER_CLOCK_WINDOW_MS = 60_000;

function syncServerClock(state) {
  const serverNow = Number(state?.serverNow);
  if (!Number.isFinite(serverNow) || serverNow <= 0) return;
  const localNow = Date.now();
  const sample = serverNow - localNow;
  const current = Number(session.serverTimeOffsetMs);
  if (serverClockSamples.length && Number.isFinite(current) && Math.abs(sample - current) > 5000) {
    serverClockSamples.length = 0;
  }
  serverClockSamples.push({ at: localNow, sample });
  while (serverClockSamples.length && localNow - serverClockSamples[0].at > SERVER_CLOCK_WINDOW_MS) {
    serverClockSamples.shift();
  }
  session.serverTimeOffsetMs = Math.max(...serverClockSamples.map(entry => entry.sample));
}

/*
 * Sons du jeu (roue de la lettre, compte à rebours 3-2-1, victoire).
 * Un seul élément audio préchargé par fichier. Au premier geste, chaque son
 * est déverrouillé EN SILENCE (muted, respecté par iOS, contrairement au
 * volume) pour pouvoir ensuite démarrer pile avec son animation, même chez
 * les joueurs qui n'ont pas touché l'écran à ce moment-là.
 */
const gameSounds = new Map();

function gameSound(src, volume = 0.8) {
  if (typeof Audio !== "function" || !src) return null;
  let entry = gameSounds.get(src);
  if (!entry) {
    const audio = new Audio(src);
    audio.preload = "auto";
    audio.setAttribute("playsinline", "");
    entry = { audio, volume, unlocked:false, playing:0 };
    gameSounds.set(src, entry);
  }
  entry.volume = volume;
  return entry.audio;
}

/*
 * Web Audio : pour les sons qui doivent tomber pile sur une animation
 * (tics de la roue). Le contexte est créé et réveillé pendant un geste
 * (obligatoire sur iOS) ; les fichiers sont décodés une seule fois.
 */
let gameAudioContext = null;
const gameAudioBuffers = new Map();
const gameAudioSources = new Set();
const gameAudioReady = new Map();

function gameAudioCtx() {
  if (gameAudioContext) return gameAudioContext;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  try { gameAudioContext = new Ctx(); } catch { return null; }
  return gameAudioContext;
}

function registerGameAudioBuffer(src, onReady) {
  if (!gameAudioBuffers.has(src)) gameAudioBuffers.set(src, null);
  if (onReady) gameAudioReady.set(src, onReady);
  if (gameAudioContext) loadGameAudioBuffer(src);
}

function loadGameAudioBuffer(src) {
  const current = gameAudioBuffers.get(src);
  if (current) return current;
  const ctx = gameAudioCtx();
  if (!ctx || typeof fetch !== "function") return Promise.resolve(null);
  const promise = fetch(src)
    .then(response => response.arrayBuffer())
    .then(bytes => new Promise((resolve, reject) => ctx.decodeAudioData(bytes, resolve, reject)))
    .then(buffer => {
      try { gameAudioReady.get(src)?.(buffer); } catch {}
      return buffer;
    })
    .catch(() => null);
  gameAudioBuffers.set(src, promise);
  return promise;
}

function unlockGameSounds() {
  const ctx = gameAudioCtx();
  if (ctx) {
    try {
      if (ctx.state !== "running") ctx.resume?.();
      // Un son vide joué pendant le geste déverrouille la sortie sur iOS.
      const silent = ctx.createBufferSource();
      silent.buffer = ctx.createBuffer(1, 1, 22050);
      silent.connect(ctx.destination);
      silent.start(0);
    } catch {}
    for (const src of gameAudioBuffers.keys()) loadGameAudioBuffer(src);
  }
  for (const entry of gameSounds.values()) {
    if (entry.unlocked || entry.unlocking) continue;
    const { audio } = entry;
    const token = entry.playing;
    entry.unlocking = true;
    try {
      audio.muted = true;
      const done = () => {
        entry.unlocking = false;
        entry.unlocked = true;
        // Un vrai son a pu démarrer entre-temps : on ne le coupe pas.
        if (entry.playing !== token) return;
        try { audio.pause(); audio.currentTime = 0; } catch {}
        audio.muted = false;
      };
      const promise = audio.play();
      if (promise?.then) promise.then(done, () => { entry.unlocking = false; audio.muted = false; });
      else done();
    } catch {
      entry.unlocking = false;
      audio.muted = false;
    }
  }
}

["touchend", "click", "keydown"].forEach(eventName => {
  window.addEventListener(eventName, unlockGameSounds, { capture:true, passive:true });
});

/** Joue un son depuis `offsetMs` (pour rester calé sur une animation déjà commencée). */
function playGameSound(src, { volume, offsetMs = 0 } = {}) {
  const audio = gameSound(src, volume);
  if (!audio) return;
  const entry = gameSounds.get(src);
  entry.playing += 1;
  try {
    audio.pause();
    audio.muted = false;
    audio.volume = Number.isFinite(volume) ? volume : entry.volume;
    const offset = Math.max(0, offsetMs) / 1000;
    audio.currentTime = Number.isFinite(audio.duration) ? Math.min(offset, Math.max(0, audio.duration - 0.05)) : offset;
    const promise = audio.play();
    if (promise?.catch) promise.catch(() => {});
  } catch {}
}

/*
 * Action d'une étape de préparation (catégories, roue, lettre), avec réponse
 * du serveur. Si le socket n'est pas encore rattaché à la partie (reconnexion
 * en cours), on se reconnecte puis on renvoie l'action une fois.
 */
function emitGameStep(event, payload, { onDone, onFail } = {}) {
  let retried = false;
  const fail = message => { if (typeof onFail === "function") onFail(message); };
  const send = () => {
    socket.timeout(8000).emit(event, payload, (err, res) => {
      if (!err && res?.ok) {
        if (typeof onDone === "function") onDone(res);
        return;
      }
      if (!err && res?.code === "not_member" && !retried && session.code && session.playerId && session.walletToken) {
        retried = true;
        socket.timeout(8000).emit("room:reconnect", {
          code: session.code,
          playerId: session.playerId,
          walletToken: session.walletToken
        }, (reconnectErr, reconnected) => {
          if (reconnectErr || !reconnected?.ok) return fail(reconnected?.error || "Connexion à la partie perdue. Réessaie.");
          syncServerClock(reconnected.state);
          session.state = reconnected.state;
          send();
        });
        return;
      }
      fail(err ? "Pas de réponse du serveur. Réessaie." : (res?.error || "Action non confirmée. Réessaie."));
    });
  };
  send();
}

/** Programme un extrait de son à une heure précise du contexte Web Audio. */
function scheduleGameAudio(buffer, when, volume = 1) {
  const ctx = gameAudioContext;
  if (!ctx || !buffer) return null;
  const source = ctx.createBufferSource();
  const gain = ctx.createGain();
  gain.gain.value = volume;
  source.buffer = buffer;
  source.connect(gain).connect(ctx.destination);
  source.onended = () => gameAudioSources.delete(source);
  gameAudioSources.add(source);
  source.start(Math.max(ctx.currentTime, when));
  return source;
}

function stopScheduledGameAudio() {
  for (const source of gameAudioSources) {
    try { source.stop(); } catch {}
  }
  gameAudioSources.clear();
}

function stopGameSound(src) {
  const entry = gameSounds.get(src);
  if (!entry) return;
  entry.playing += 1;
  try { entry.audio.pause(); entry.audio.currentTime = 0; } catch {}
}

function serverNowMs() {
  return Date.now() + (Number(session.serverTimeOffsetMs) || 0);
}

function syncLocalAnswersFromState(state, { overwrite = false } = {}) {
  if (!state || state.phase !== "round") return;
  if (!state.myAnswers || typeof state.myAnswers !== "object") return;

  for (const category of state.categories || []) {
    const key = `${Number(state.roundIndex || 0)}:${category}`;
    if (
      !overwrite &&
      Object.prototype.hasOwnProperty.call(session.localAnswers, key)
    ) {
      continue;
    }
    session.localAnswers[key] = String(state.myAnswers[category] || "");
  }
}

// Réponses à renvoyer après une reconnexion pendant une manche.
// Le serveur ne reçoit les réponses d'un joueur que de ce joueur : la copie
// locale est donc toujours la plus récente. Les frappes faites pendant une
// coupure sont envoyées avant que le serveur rattache le nouveau socket au
// joueur, il les ignore ; on renvoie donc chaque réponse locale qui diffère.
function pendingAnswerUpdates(state, localAnswers, playerId) {
  if (!state || state.phase !== "round") return [];
  const player = (state.players || []).find(p => p.id === playerId);
  if (!player || player.submitted) return [];
  const serverAnswers = state.myAnswers && typeof state.myAnswers === "object" ? state.myAnswers : {};
  const updates = [];
  for (const category of state.categories || []) {
    const key = `${Number(state.roundIndex || 0)}:${category}`;
    if (!Object.prototype.hasOwnProperty.call(localAnswers || {}, key)) continue;
    const value = String(localAnswers[key] ?? "");
    if (value !== String(serverAnswers[category] || "")) updates.push({ category, value });
  }
  return updates;
}

function toast(message) {
  toastEl.textContent = message;
  toastEl.classList.add("show");
  clearTimeout(toastEl._t);
  toastEl._t = setTimeout(() => toastEl.classList.remove("show"), 2200);
}

// Bandeau d'état de la connexion : visible quand la connexion au serveur est
// perdue (après une seconde, pour ignorer les micro-coupures), puis
// « rétablie » au retour. Les déconnexions demandées par l'app elle-même
// (changement de compte) ne l'affichent pas.
const connectionBanner = (() => {
  const LOST_DELAY_MS = 1000;
  const RESTORED_MS = 2500;
  let el = null;
  let lostTimer = null;
  let restoredTimer = null;
  let shown = false;
  let everConnected = false;

  function node() {
    if (el?.isConnected) return el;
    el = document.createElement("div");
    el.id = "connectionBanner";
    el.className = "ptb-connection";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.hidden = true;
    document.body.appendChild(el);
    return el;
  }

  function show(state, text) {
    const banner = node();
    banner.dataset.state = state;
    banner.textContent = text;
    banner.hidden = false;
  }

  function lost(text = "Connexion perdue. Reconnexion en cours…") {
    clearTimeout(restoredTimer);
    shown = true;
    show("lost", text);
  }

  return {
    connected() {
      clearTimeout(lostTimer);
      lostTimer = null;
      everConnected = true;
      if (!shown) return;
      shown = false;
      show("restored", "Connexion rétablie");
      clearTimeout(restoredTimer);
      restoredTimer = setTimeout(() => { if (el) el.hidden = true; }, RESTORED_MS);
    },
    disconnected(reason) {
      if (!everConnected || reason === "io client disconnect") return;
      clearTimeout(lostTimer);
      lostTimer = setTimeout(() => {
        if (!socket.connected) lost();
      }, LOST_DELAY_MS);
    },
    offline() {
      if (everConnected) lost("Pas de réseau. Reconnexion dès son retour…");
    }
  };
})();

socket.on("connect", () => connectionBanner.connected());
socket.on("disconnect", reason => connectionBanner.disconnected(reason));
window.addEventListener("offline", () => connectionBanner.offline());

socket.on("toast", toast);
socket.on("wallet:update", ({ balance } = {}) => {
  setWalletState(session.walletToken, balance);
  if (!session.state) renderHome();
});
socket.on("room:kicked", () => {
  toast("Tu as été retiré du salon.");
  clearSession();
  renderHome();
});
socket.on("room:closed", payload => {
  if (payload?.reason !== "pre_game_cancelled") return;

  clearSession();

  const finish = () => {
    renderHome();
    toast(
      payload?.message ||
      "La partie a été annulée avant la première manche."
    );
  };

  if (typeof initWallet === "function") {
    initWallet(finish);
  } else {
    finish();
  }
});
socket.on("room:state", state => {
  const previous = session.state;
  syncServerClock(state);
  syncLocalAnswersFromState(state, {
    overwrite: previous?.phase !== "round"
  });
  session.state = state;
  // Keep the actual input nodes (and the mobile keyboard) during peer updates.
  if (state.phase === "round" && previous?.phase === "round" &&
      state.code === previous.code && state.roundEndsAt === previous.roundEndsAt &&
      !me()?.submitted && document.querySelector(".asv1-input")) return;
  render();
});

function continueConnectedSession() {
  if (session.code && session.playerId && session.walletToken) {
    socket.emit("room:reconnect", { code: session.code, playerId: session.playerId, walletToken: session.walletToken }, res => {
      if (res?.ok) {
        setWalletState(session.walletToken, res.balance);
        syncServerClock(res.state);
        // Les réponses déjà saisies sur cet appareil priment : on ne reprend
        // celles du serveur que pour les catégories inconnues localement
        // (rechargement de la page, nouvel appareil).
        const resend = pendingAnswerUpdates(res.state, session.localAnswers, session.playerId);
        syncLocalAnswersFromState(res.state, { overwrite:false });
        session.state = res.state;
        for (const { category, value } of resend) {
          socket.emit("answer:update", { code: session.code, playerId: session.playerId, category, value });
        }
        render();
      } else {
        clearSession();
        renderHome();
      }
    });
    return;
  }

  if ((session.code || session.playerId) && !session.walletToken) {
    clearSession();
  }
  renderHome();
  offerActiveGame();
}

/*
 * Reprise d'une partie depuis un autre appareil : un joueur n'a qu'une partie
 * active (Classique ou Bombe). Si elle tourne ailleurs, on propose de la
 * reprendre ici ; l'ancien appareil est alors détaché par le serveur.
 */
let activeGameOffered = "";
let activeGameCheckedAt = 0;
function offerActiveGame() {
  if (session.code || !session.walletToken || !socket.connected) return;
  if (Date.now() - activeGameCheckedAt < 3000) return;
  activeGameCheckedAt = Date.now();
  socket.timeout(6000).emit("game:active", { walletToken: session.walletToken }, (err, res) => {
    const game = !err && res?.ok ? res.game : null;
    if (!game || session.code) return;
    if (game.mode === "bomb") {
      // Même appareil : le module Bombe se reconnecte déjà tout seul.
      try {
        const local = JSON.parse(sessionStorage.getItem("ptitbac_bomb_session") || "null");
        if (local?.code === game.code) return;
      } catch {}
    }
    const key = `${game.mode}:${game.code}:${game.playerId}`;
    if (activeGameOffered === key) return;
    activeGameOffered = key;
    showResumeGameModal(game);
  });
}

function showResumeGameModal(game) {
  document.querySelector(".ptb-resume-backdrop")?.remove();
  const label = game.mode === "bomb" ? "Bombe" : "Classique";
  const overlay = document.createElement("div");
  overlay.className = "ptb-resume-backdrop ptb-exit-backdrop";
  overlay.innerHTML = `
    <section class="ptb-exit-modal" role="dialog" aria-modal="true" aria-labelledby="ptbResumeTitle">
      <h2 id="ptbResumeTitle">Partie en cours</h2>
      <p class="ptb-exit-text">Tu as une partie ${escapeHtml(label)} en cours sur un autre appareil. Tu peux la reprendre ici.</p>
      <div class="ptb-exit-actions">
        <button type="button" data-action="later">Plus tard</button>
        <button type="button" data-action="resume">Reprendre ici</button>
      </div>
    </section>`;
  overlay.addEventListener("click", event => {
    const action = event.target?.dataset?.action;
    if (event.target === overlay || action === "later") {
      overlay.remove();
      return;
    }
    if (action !== "resume") return;
    overlay.remove();
    if (game.mode === "bomb") {
      window.PtitBacBomb?.resume?.(game.code, game.playerId);
      return;
    }
    saveSession(game.code, game.playerId);
    continueConnectedSession();
  });
  document.body.appendChild(overlay);
  overlay.querySelector('[data-action="resume"]')?.focus({ preventScroll:true });
}
window.PtitBacActiveGame = { check: offerActiveGame };
// Entrée refusée car une partie est déjà active : on propose de la reprendre.
socket.on("game:activeHint", () => {
  activeGameOffered = "";
  activeGameCheckedAt = 0;
  setTimeout(offerActiveGame, 300);
});

socket.on("game:takenOver", data => {
  if (data?.mode !== "classic") return;
  clearSession();
  renderHome();
  toast("Ta partie a été reprise sur un autre appareil.");
});

socket.on("connect", () => {
  const explicitGuest = localStorage.getItem("ptitbac_guest_mode") === "1";

  // Ne crée plus de portefeuille anonyme avant que le joueur ait choisi
  // « invité » ou qu'une identité existante soit connue. Un compte déjà
  // enregistré sera repris par account-v1.js, qui installera ensuite son
  // portefeuille permanent avant de reconnecter le socket.
  if (!session.walletToken && !explicitGuest) {
    continueConnectedSession();
    return;
  }

  initWallet(() => continueConnectedSession());
});

function saveSession(code, playerId) {
  session.code = code;
  session.playerId = playerId;
  localStorage.setItem("petitbac_code", code);
  localStorage.setItem("petitbac_playerId", playerId);
}

function clearSession() {
  clearInterval(session.timerHandle);
  session.timerHandle = null;
  session.code = "";
  session.playerId = "";
  session.state = null;
  session.localAnswers = {};
  localStorage.removeItem("petitbac_code");
  localStorage.removeItem("petitbac_playerId");
}

function me() {
  return session.state?.players.find(p => p.id === session.playerId);
}

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, c => ({
    "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#039;"
  }[c]));
}

const CATEGORY_ICONS = {
  "Prénom":"👤", "Animal":"🐾", "Lieu":"📍", "Métier":"💼", "Nourriture":"🍽️",
  "Marque":"🏷️", "Fruit / Légume":"🍏", "Objet":"🧊", "Sport":"🏆", "Mot":"🔤",
  "Vêtement":"👕", "Cadeau":"🎁", "Chose orange":"🟠", "Chose verte":"🍃",
  "Chose jaune":"🟡", "Cuisine":"🍳", "Maison":"🏠", "Salle de bain":"🚿",
  "Animal marin":"🐠", "Petit-déjeuner":"🥐", "Cinéma":"🎬", "Jeu vidéo":"🎮",
  "Personnage fictif":"🦸", "Dessert":"🍰", "Mobile":"📱",
  "Application / Réseau social":"📲", "Artiste / Chanteur":"🎤",
  "Chose dans une chambre":"🛏️", "Chose au supermarché":"🛒", "Vacances":"🧳",
  "Restaurant":"🍴", "Célébrité":"⭐", "Chose du frigo":"🧊",
  "Mot de 4 lettres":"🔡", "Chose qu’on achète sur Internet":"🛍️",
  "Chose qui fait peur":"😱", "Chose chère":"💰", "Chose à l’école":"🏫",
  "Plage":"🏖️", "Mode / Beauté":"💄", "Couleur":"🎨", "Ciel":"☁️", "Mythes":"🏛️"
};

function categoryIcon(category) {
  return CATEGORY_ICONS[category] || "✨";
}

function isImageAvatar(value) {
  return typeof value === "string" && /^data:image\/(?:png|jpeg|webp);base64,/i.test(value);
}

function avatarMarkup(player, index = 0, extra = "") {
    const raw = String(player?.avatar || "");
    const safeExtra = String(extra || "").replace(/[^a-zA-Z0-9 _-]/g, "");

    if (isImageAvatar(raw)) {
      return `
        <div class="avatar avatar-${index % 6} ptb-avatar-photo ${safeExtra}">
          <img src="${raw}" alt="" draggable="false">
        </div>`;
    }

    const fallback = raw || String(player?.name || "?").charAt(0).toUpperCase();
    return `
      <div class="avatar avatar-${index % 6} ${raw ? "avatar-emoji" : ""} ${safeExtra}">
        ${typeof escapeHtml === "function" ? escapeHtml(fallback) : fallback}
      </div>`;
  }

function updateGameViewport() {
  const viewport = window.visualViewport;
  if (viewport && viewport.scale !== 1) return; // Preserve pinch zoom.
  document.documentElement.style.setProperty("--game-height", (viewport?.height || window.innerHeight) + "px");
  document.documentElement.style.setProperty("--game-top", (viewport?.offsetTop || 0) + "px");
  window.requestAnimationFrame(() => {
    const input = document.activeElement;
    if (!input?.matches(".asv1-input")) return;
    const list = input.closest(".asv1-list");
    if (!list) return;
    const field = input.getBoundingClientRect(), area = list.getBoundingClientRect();
    if (field.bottom > area.bottom - 8) list.scrollTop += field.bottom - area.bottom + 8;
    else if (field.top < area.top + 8) list.scrollTop -= area.top - field.top + 8;
  });
}
window.visualViewport?.addEventListener("resize", updateGameViewport);
window.visualViewport?.addEventListener("scroll", updateGameViewport);
window.addEventListener("resize", updateGameViewport);

function setScreen(html) {
  const old = app.querySelector("main");
  const previousScreen = old?.className.replace(" flow-enter", "");
  const previousScroll = window.scrollY;
  const scrollers = [...app.querySelectorAll(".flow-content,.asv1-list,.catv3-grid,.ws2-list,.pri-categories-panel")].map(el => [el.className, el.scrollTop]);
  app.innerHTML = html;
  const screen = app.querySelector("main");
  const gameplay = !!screen?.matches(".catv3,.pbw1-screen,.pri-screen,.asv1-screen,.wsv1-screen,.vsv1-screen,.ssv1-screen,.fsv1-screen");
  document.documentElement.classList.toggle("gameplay-flow", gameplay);
  updateGameViewport();
  if (gameplay) {
    screen.classList.add("flow-screen");
    screen.dataset.mode = session.state?.mode || "private";
    const footerImage = screen.querySelector("footer > img");
    if (footerImage) {
      footerImage.src = "/ptitbac.logo.png";
      footerImage.width = 44;
      footerImage.height = 36;
    }
    if (previousScreen !== screen.className) screen.classList.add("flow-enter");
  }
  window.scrollTo({ top: previousScreen === screen?.className.replace(" flow-enter", "") ? previousScroll : 0, behavior: "instant" });
  if (previousScreen === screen?.className.replace(" flow-enter", "")) {
    for (const [className, scrollTop] of scrollers) {
      const node = [...screen.querySelectorAll(".flow-content,.asv1-list,.catv3-grid,.ws2-list,.pri-categories-panel")].find(el => el.className === className);
      if (node) node.scrollTop = scrollTop;
    }
  }

  // E4: signal unique après chaque rendu d'écran.
  queueMicrotask(() => {
    document.dispatchEvent(new CustomEvent("ptitbac:screen-rendered", {
      detail: {
        phase: session.state?.phase || "",
        mode: session.state?.mode || "",
        screenClass: screen?.className || ""
      }
    }));
  });
}

// E4: un seul MutationObserver partagé pour les composants qui ajoutent
// du DOM en dehors de setScreen() (amis, chat, dialogues, etc.).
let ptbDomUpdateScheduled = false;

function schedulePtbDomUpdated() {
  if (ptbDomUpdateScheduled) return;
  ptbDomUpdateScheduled = true;

  requestAnimationFrame(() => {
    ptbDomUpdateScheduled = false;
    document.dispatchEvent(new CustomEvent("ptitbac:dom-updated"));
  });
}

const ptbSharedDomObserver = new MutationObserver(records => {
  const hasAddedElement = records.some(record =>
    [...record.addedNodes].some(node => node.nodeType === Node.ELEMENT_NODE)
  );

  if (hasAddedElement) schedulePtbDomUpdated();
});

ptbSharedDomObserver.observe(document.documentElement, {
  childList: true,
  subtree: true
});


function uiIcon(name, extraClass = "") {
  const icons = {
    settings: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8.2a3.8 3.8 0 1 0 0 7.6 3.8 3.8 0 0 0 0-7.6Z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M19.1 13.2c.05-.4.05-.8 0-1.2l2-1.55-2-3.45-2.45.98a7.4 7.4 0 0 0-1.05-.6L15.25 4h-4.5l-.35 3.38c-.37.17-.72.37-1.05.6L6.9 7l-2 3.45L6.9 12a6.7 6.7 0 0 0 0 1.2l-2 1.55 2 3.45 2.45-.98c.33.23.68.43 1.05.6l.35 3.38h4.5l.35-3.38c.37-.17.72-.37 1.05-.6l2.45.98 2-3.45-2-1.55Z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>`,
    plus: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>`,
    shop: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 8.5h14l-1 11H6l-1-11Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M9 9V7a3 3 0 0 1 6 0v2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
    gift: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10h16v10H4V10Zm-1-4h18v4H3V6Z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 6v14M12 6c-1.3 0-4.2-.4-4.2-2.2C7.8 2.6 9 2 10 2c1.4 0 2 1.1 2 4Zm0 0c1.3 0 4.2-.4 4.2-2.2C16.2 2.6 15 2 14 2c-1.4 0-2 1.1-2 4Z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`,
    users: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="8" r="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="17" cy="9" r="2.4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M15.7 14.7a4.7 4.7 0 0 1 4.8 4.3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>`,
    bulb: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.5 15.5c-1.7-1.2-2.7-3-2.7-5a6.2 6.2 0 1 1 12.4 0c0 2-1 3.8-2.7 5-.7.5-1 1-1 1.7h-5c0-.7-.3-1.2-1-1.7Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M9.5 20h5M10 17.3h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>`,
    home: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 11 8-7 8 7v9h-5v-6H9v6H4v-9Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`,
    game: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 8h9a5.5 5.5 0 0 1 5.1 7.55l-.9 2.2a2.8 2.8 0 0 1-4.45 1.03L14.5 17h-5l-1.75 1.78a2.8 2.8 0 0 1-4.45-1.03l-.9-2.2A5.5 5.5 0 0 1 7.5 8Z" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M7 11v4M5 13h4M16.5 12.2h.01M18.6 14.1h.01" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>`,
    trophy: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4h8v3.5c0 3.7-1.7 6.2-4 6.2s-4-2.5-4-6.2V4Z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 6H4v1.5c0 3 1.7 4.6 4.5 4.6M16 6h4v1.5c0 3-1.7 4.6-4.5 4.6M12 14v4M8 20h8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
    info: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 10v6M12 7.2h.01" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>`,
    chart: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 19V11M12 19V5M19 19v-9" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/></svg>`,
    save: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3h11l3 3v15H5V3Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M8 3v6h8V4M9 21v-7h6v7" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`,
    chevron: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 5 7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`
  };
  return `<span class="ui-icon ${extraClass}">${icons[name] || icons.chevron}</span>`;
}

function homeCoin(sizeClass = "") {
  return `<span class="home-coin ${sizeClass}" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" fill="currentColor" opacity=".18"/><path d="M8.1 13.7h7.8M8.7 10.6l1.8 1.4 1.5-3 1.5 3 1.8-1.4-.8 5H9.5l-.8-5Z" fill="currentColor" stroke="currentColor" stroke-width=".7" stroke-linejoin="round"/></svg></span>`;
}

function renderHome() {
  setScreen('<main class="screen center-screen"><p role="status">Chargement…</p></main>');
}

function renderProfile() {
  return renderHome();
}

function renderShop() {
  return renderHome();
}

function render() {
  if (!session.state) return renderHome();
  clearInterval(session.timerHandle);
  session.timerHandle = null;

  switch (session.state.phase) {
    case "lobby": return renderLobby();
    case "category_selection": return renderCategorySelection();
    case "letter_selection": return renderLetterSelection();
    case "round": return me()?.submitted ? renderRoundWaiting() : renderRound();
    case "validation": return renderValidation();
    case "scoreboard": return renderScoreboard();
    case "finished": return renderFinished();
    // Phase inconnue (client plus ancien que le serveur) : ne pas renvoyer vers
    // renderHome(), qui rappelle render() tant qu'un état existe (boucle infinie).
    default: return setScreen('<main class="screen center-screen"><p role="status">Chargement de la partie…</p></main>');
  }
}

function statIcon(type) {
  const icons = {
    player: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4" fill="currentColor"/><path d="M4.5 21a7.5 7.5 0 0 1 15 0H4.5Z" fill="currentColor"/></svg>`,
    round: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3v18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><path d="M7 4h10l-2.3 4L17 12H7V4Z" fill="currentColor"/></svg>`,
    timer: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="13" r="7" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M12 13V8.5M9 3h6M16.8 6.2l1.5-1.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>`
  };
  return icons[type] || "";
}

function renderLobby() {
  setScreen('<main class="screen center-screen"><p role="status">Chargement de la partie…</p></main>');
}

function difficultyLabel(value) {
  return value === "hard" ? "Difficile" : value === "medium" ? "Moyen" : "Facile";
}

function renderCategorySelection() {
  setScreen('<main class="screen center-screen"><p role="status">Chargement de la partie…</p></main>');
}


function renderLetterSelection() {
  setScreen('<main class="screen center-screen"><p role="status">Chargement de la partie…</p></main>');
}

function answerKey(category) {
  return `${session.state.roundIndex}:${category}`;
}

function renderRound() {
  setScreen('<main class="screen center-screen"><p role="status">Chargement de la partie…</p></main>');
}

function renderRoundWaiting() {
  setScreen('<main class="screen center-screen"><p role="status">Chargement de la partie…</p></main>');
}

function renderValidation() {
  setScreen('<main class="screen center-screen"><p role="status">Chargement de la partie…</p></main>');
}

function renderScoreboard() {
  setScreen('<main class="screen center-screen"><p role="status">Chargement de la partie…</p></main>');
}

function renderFinished() {
  setScreen('<main class="screen center-screen"><p role="status">Chargement de la partie…</p></main>');
}

window.addEventListener("beforeunload", () => {
  clearInterval(session.timerHandle);
});

// Shared by all six in-game exit buttons. Prefix keeps each screen’s CSS.
/*
 * Fenêtre « Quitter la partie ? » des écrans de partie (même apparence
 * partout : game-exit-modal.css). `copy` (facultatif) ne change que les
 * textes. Les actions restent cancel / lobby (hôte) / home.
 */
const GAME_EXIT_COPY = Object.freeze({
  text: "Tu es sur le point de quitter la partie en cours.",
  stay: "Rester dans la partie",
  leave: "Quitter la partie"
});

function gameExitModal(state, user, prefix, copy = {}) {
  copy = { ...GAME_EXIT_COPY, ...copy };
  document.querySelector(`.${prefix}-modal-backdrop`)?.remove();
  const overlay = document.createElement("div");
  overlay.className = `${prefix}-modal-backdrop ptb-exit-backdrop`;
  overlay.innerHTML = `
    <section class="${prefix}-modal ptb-exit-modal" role="dialog" aria-modal="true" aria-labelledby="${prefix}-modal-title">
      <h2 id="${prefix}-modal-title">Quitter la partie ?</h2>
      <p class="ptb-exit-text">${escapeHtml(copy.text)}</p>
      <div class="${prefix}-modal-actions ptb-exit-actions">
        <button type="button" data-action="cancel">${escapeHtml(copy.stay)}</button>
        ${user?.isHost ? '<button type="button" data-action="lobby">Revenir au salon</button>' : ""}
        <button type="button" class="danger" data-action="home">${escapeHtml(copy.leave)}</button>
      </div>
    </section>
  `;

  overlay.addEventListener("click", e => {
    const action = e.target?.dataset?.action;
    if (e.target === overlay || action === "cancel") {
      overlay.remove();
      return;
    }
    if (action === "lobby") {
      socket.emit("game:returnLobby", { code: state.code, playerId: session.playerId });
      overlay.remove();
      return;
    }
    if (action === "home") {
      const buttons = overlay.querySelectorAll("button");
      buttons.forEach(button => { button.disabled = true; });

      socket.timeout(8000).emit(
        "game:leave",
        { code:state.code, playerId:session.playerId },
        (err, res) => {
          if (err || !res?.ok) {
            buttons.forEach(button => { button.disabled = false; });
            return toast(
              res?.error ||
              "Impossible de quitter la partie pour le moment."
            );
          }

          clearSession();
          overlay.remove();

          if (typeof initWallet === "function") {
            initWallet(() => renderHome());
          } else {
            renderHome();
          }

          if (res?.message) toast(res.message);
        }
      );
    }
  });
  document.body.appendChild(overlay);
  overlay.querySelector('[data-action="cancel"]')?.focus({ preventScroll:true });
}
