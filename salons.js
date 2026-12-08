/*
 * P'tit Bac — salons (privé, public, rapide) et choix des catégories
 * Fichier source unique (les anciens modules séparés y sont regroupés,
 * dans leur ordre de chargement d'origine). Les sections restent repérables
 * par leur en-tête « ==== nom ==== ».
 */

/* ==== lobby-screen-v4.js ==== */
(() => {
  "use strict";

  const LOBBY_MAX_PLAYERS = 6;
  const DIFFICULTY_ICON_URLS = {
    beginner: "/difficulty.png",
    medium: "/difficulty.png",
    hard: "/difficulty.png"
  };

  let lobbyOpenedPlayerId = "";
  let lobbyDifficultyLockUntil = 0;
  let lobbyCountdownTimer = null;
  let lobbyCountdownActive = false;
  // Son du 3-2-1 : préchargé et déverrouillé au premier geste (app.js).
  const COUNTDOWN_SOUND = "/ptitbac-countdown-neon.mp3";
  const COUNTDOWN_VOLUME = 0.78;
  if (typeof gameSound === "function") gameSound(COUNTDOWN_SOUND, COUNTDOWN_VOLUME);
  let lobbyCountdownLastValue = "";
  let lobbyInventoryReturnToLobby = false;

  Object.values(DIFFICULTY_ICON_URLS).forEach(src => {
    const img = new Image();
    img.decoding = "async";
    img.src = src;
  });

  function lobbyNow() {
    try {
      return typeof serverNowMs === "function" ? serverNowMs() : Date.now();
    } catch {
      return Date.now();
    }
  }

  function clearLobbyCountdown() {
    clearInterval(lobbyCountdownTimer);
    lobbyCountdownTimer = null;
    lobbyCountdownActive = false;
    lobbyCountdownLastValue = "";

    if (typeof stopGameSound === "function") stopGameSound(COUNTDOWN_SOUND);

    document.getElementById("lobbyStartCountdown")?.remove();
  }

  function ensureLobbyCountdownOverlay() {
    let overlay = document.getElementById("lobbyStartCountdown");
    if (overlay) return overlay;

    overlay = document.createElement("div");
    overlay.id = "lobbyStartCountdown";
    overlay.className = "lobby-start-countdown";
    overlay.setAttribute("role", "status");
    overlay.setAttribute("aria-live", "assertive");
    overlay.innerHTML = `
      <div class="lobby-start-countdown-card">
        <div class="lobby-countdown-rocket" aria-hidden="true">🚀</div>
        <h2>La partie commence dans</h2>

        <div class="lobby-countdown-ring" aria-hidden="true">
          <div class="lobby-countdown-ring-track"></div>
          <div class="lobby-countdown-ring-glow"></div>
          <strong id="lobbyCountdownNumber">3</strong>
          <i class="spark s1"></i>
          <i class="spark s2"></i>
          <i class="spark s3"></i>
          <i class="spark s4"></i>
        </div>

        <p>Préparez-vous !</p>
      </div>
    `;

    document.body.appendChild(overlay);
    return overlay;
  }

  function startLobbyCountdown(payload = {}) {
    const activeCode = String(session?.state?.code || session?.code || "");
    if (!payload.code || String(payload.code) !== activeCode) return;

    clearLobbyCountdown();
    lobbyCountdownActive = true;

    const overlay = ensureLobbyCountdownOverlay();
    const number = overlay.querySelector("#lobbyCountdownNumber");
    const card = overlay.querySelector(".lobby-start-countdown-card");
    const ring = overlay.querySelector(".lobby-countdown-ring");

    const startedAt = Number(payload.startedAt || lobbyNow());
    const durationMs = Math.max(3000, Number(payload.durationMs || 3200));
    const deadline = startedAt + durationMs;

    // Son calé sur le compte à rebours, même si l'annonce arrive en retard.
    const elapsed = Math.max(0, lobbyNow() - startedAt);
    if (elapsed < durationMs && typeof playGameSound === "function") {
      playGameSound(COUNTDOWN_SOUND, { volume:COUNTDOWN_VOLUME, offsetMs:elapsed });
    }

    const update = () => {
      const remaining = deadline - lobbyNow();
      let nextValue = "3";

      if (remaining > 2200) nextValue = "3";
      else if (remaining > 1200) nextValue = "2";
      else if (remaining > 250) nextValue = "1";
      else nextValue = "!";

      if (number && nextValue !== lobbyCountdownLastValue) {
        number.textContent = nextValue;
        lobbyCountdownLastValue = nextValue;
        ring?.classList.remove("pulse");
        void ring?.offsetWidth;
        ring?.classList.add("pulse");
      }

      if (nextValue === "!") card?.classList.add("is-go");
    };

    update();
    lobbyCountdownTimer = setInterval(update, 70);

    setTimeout(() => {
      if (document.querySelector("main.plv4")) clearLobbyCountdown();
    }, durationMs + 1800);
  }

  function isImageAvatar(value) {
    return (
      window.PtitBacProfilePhoto?.isImageAvatar?.(value) ||
      /^data:image\//i.test(String(value || ""))
    );
  }

  function avatarMarkup(player) {
    const raw = String(player?.avatar || "");
    if (isImageAvatar(raw)) {
      return `<img src="${raw}" alt="" draggable="false">`;
    }
    return `<span>${escapeHtml(raw || String(player?.name || "?").charAt(0).toUpperCase())}</span>`;
  }

  function friendCodeFor(player) {
    if (!player) return "";
    if (String(player.id) === String(session.playerId)) {
      const local = String(localStorage.getItem("petitbac_friendCode") || "").trim();
      if (/^\d{5}$/.test(local)) return local;
    }
    const remote = String(player.friendCode || "").trim();
    return /^\d{5}$/.test(remote) ? remote : "";
  }

  function playerProfileModal(state) {
    if (!lobbyOpenedPlayerId) return "";

    const player = state.players.find(p => String(p.id) === String(lobbyOpenedPlayerId));
    if (!player) {
      lobbyOpenedPlayerId = "";
      return "";
    }

    const self = String(player.id) === String(session.playerId);
    const quickMode = state.mode === "quick";
    const code = friendCodeFor(player);
    const canSocial = !self && !player.isBot && !!code;
    return `
      <div class="lobby-v5-profile-backdrop pl-profile-v2-backdrop" id="lobbyPlayerProfileBackdrop">
        <section class="lobby-v5-profile-modal pl-profile-v2-modal" role="dialog" aria-modal="true" aria-label="Profil de ${escapeHtml(player.name || "Joueur")}">
          <button id="lobbyPlayerProfileClose" class="lobby-v5-profile-close pl-profile-v2-close" type="button" aria-label="Fermer">×</button>

          <div class="pl-profile-v2-card ${!quickMode && player.isHost ? "is-host" : ""} ${self ? "is-self" : ""}">
            <div class="pl-profile-v2-avatar-shell">
              <div class="lobby-v5-profile-avatar pl-profile-v2-avatar">${avatarMarkup(player)}</div>
            </div>

            <div class="pl-profile-v2-copy">
              <div class="pl-profile-v2-name-row">
                <strong>${escapeHtml(player.name || "Joueur")}</strong>
                ${!player.isBot && code
                  ? `<span class="pl-profile-v2-player-code">#${escapeHtml(code)}</span>`
                  : ""}
              </div>
              <div class="pl-profile-v2-title-row">
                ${privateLobbyTagMarkup(player)}
                ${!quickMode && player.isHost
                  ? `<img class="pl-host-crown-inline" src="/admin-crown.png" alt="Hôte">`
                  : ""}
              </div>
            </div>
          </div>

          ${self
            ? `<button id="lobbyPlayerInventory" class="pl-profile-v2-inventory" type="button">
                <img src="/inventaire.png" alt="">
                <span>Inventaire</span>
                <small>Modifier mon apparence</small>
              </button>`
            : player.isBot
              ? `<div class="pl-profile-v2-note">Les joueurs test n’ont pas de profil personnalisable.</div>`
              : `<div class="lobby-v5-profile-actions pl-profile-v2-actions">
                  <button id="lobbyPlayerAddFriend" type="button" ${canSocial ? "" : "disabled"}>Ajouter en ami</button>
                  <button id="lobbyPlayerReport" class="danger" type="button" ${code ? "" : "disabled"}>Signaler</button>
                </div>`}
        </section>
      </div>`;
  }


  function privateLobbyTagInfo(player) {
    let id = String(player?.tagId || "").trim();

    if (!id && String(player?.id || "") === String(session?.playerId || "")) {
      try {
        id = String(window.PtitBacInventory?.state?.()?.equipped?.tag || "").trim();
      } catch {}
    }

    if (!id) return null;

    const known = {
      tag_debutant: { label:"Débutant", icon:"★" }
    };

    if (known[id]) return known[id];

    const label = id
      .replace(/^tag[_-]?/i, "")
      .replace(/[_-]+/g, " ")
      .replace(/\b\w/g, char => char.toUpperCase())
      .trim();

    return label ? { label, icon:"★" } : null;
  }

  function privateLobbyTagMarkup(player) {
    const tag = privateLobbyTagInfo(player);
    if (!tag) return "";

    return `
      <span class="pl-player-title" title="Titre équipé">
        <strong>${escapeHtml(tag.label)}</strong>
      </span>`;
  }

  /* ---------- Salon privé V4 (composant commun, voir private-lobby-v4.js) ---------- */

  const CLASSIC_DIFFICULTY_LABELS = { beginner: "Débutant", medium: "Moyen", hard: "Difficile" };

  function classicAllReady(state) {
    return state.players.length >= 2 &&
      state.players.every(player => player.isBot || (player.connected && player.lobbyReady));
  }

  function classicPrivateConfig(state, user) {
    const isHost = user?.isHost === true;
    const difficulty = ["beginner", "medium", "hard"].includes(state.categoryDifficulty)
      ? state.categoryDifficulty
      : "beginner";
    const canStart = classicAllReady(state);
    const startHint = state.players.length < 2
      ? "Il faut au moins 2 joueurs pour lancer la partie."
      : !canStart
        ? "Tous les joueurs doivent être prêts."
        : isHost
          ? "Tout le monde est prêt : tu peux lancer la partie !"
          : "Tout le monde est prêt : l’hôte va lancer la partie.";

    return {
      variant: "classic",
      code: state.code,
      title: "Salon Privé",
      modeLabel: "CLASSIQUE",
      privacy: { label: "Privé" },
      isHost,
      settings: [
        { key: "rounds", label: "Manches", desc: "Nombre de manches", icon: "/lightning.png", value: String(Number(state.rounds || 1)), editable: isHost },
        { key: "categoryCount", label: "Catégories", desc: "Par manche", icon: "/lobby-categories.png", value: String(Number(state.categoryCount || state.categories?.length || 6)), editable: isHost },
        { key: "duration", label: "Temps", desc: "Par manche", icon: "/lobby-clock.png", value: `${Number(state.duration || 60)} s`, editable: isHost },
        { key: "categoryDifficulty", label: "Difficulté", desc: "Répartition des catégories", icon: "/difficulty.png", value: CLASSIC_DIFFICULTY_LABELS[difficulty], valueClass: `is-difficulty is-${difficulty}`, editable: isHost }
      ],
      infoLines: [
        "<b>Manches</b> : 1, 3 ou 5. <b>Catégories</b> : 6, 8 ou 10 par manche. <b>Temps</b> : 30, 60, 90 ou 120 s.",
        "<b>Difficulté</b> — Débutant : 100 % de catégories faciles. Moyen : 30 % faciles, 70 % moyennes. Difficile : 20 % faciles, 30 % moyennes, 50 % difficiles.",
        "Changer un paramètre remet tous les joueurs en « Pas prêt »."
      ],
      players: state.players.map(player => ({
        id: player.id,
        name: player.name || "Joueur",
        avatarHtml: avatarMarkup(player),
        frameId: player.frameId || "",
        level: Number(player.level) || 0,
        isHost: player.isHost === true,
        isSelf: String(player.id) === String(session.playerId),
        isBot: player.isBot === true,
        ready: player.isBot || (player.connected && player.lobbyReady === true),
        offline: !player.isBot && !player.connected,
        canKick: isHost && !player.isHost,
        kickAttr: "data-kick-id",
        profileAttr: "data-lobby-player-profile"
      })),
      maxPlayers: LOBBY_MAX_PLAYERS,
      ready: user?.lobbyReady === true,
      canStart,
      startHint,
      // Même bouton que le salon privé Bombe (composant commun), hôte uniquement.
      extraActions: isHost
        ? `<button class="plv4-addbot" data-add-bot="0" type="button" ${state.players.length >= LOBBY_MAX_PLAYERS ? 'disabled aria-label="Salon complet"' : ""}>+ Ajouter un bot</button>`
        : "",
      extraHtml: playerProfileModal(state)
    };
  }

  // Salon privé Classique : composant commun (private-lobby-v4.js), chargé
  // avant ce fichier. Les parties publiques ont leur propre écran de
  // recherche (public-search-v1.js) : l'ancien rendu commun a été retiré.
  function privateMarkup(state, user) {
    return window.PtitBacPrivateLobby.markup(classicPrivateConfig(state, user));
  }

  let publicSearchGroup = { code: "", deadline: 0, starting: false };

  function classicPublicConfig(state, user) {
    const difficulty = CLASSIC_DIFFICULTY_LABELS[state.categoryDifficulty] || "Débutant";
    const sameGroup = publicSearchGroup.code === state.code;
    return {
      variant: "classic",
      code: state.code,
      modeLabel: "CLASSIQUE",
      maxPlayers: LOBBY_MAX_PLAYERS,
      serverOffsetMs: Number(session.serverTimeOffsetMs) || 0,
      searchStartedAt: Number(state.searchStartedAt) || 0,
      searchMinMs: Number(state.searchMinMs) || 0,
      countdownEndsAt: sameGroup && publicSearchGroup.starting ? Number(publicSearchGroup.deadline) || 0 : 0,
      players: state.players.map(player => ({
        id: player.id,
        name: player.name || "Joueur",
        avatarHtml: avatarMarkup(player),
        avatarKey: player.avatar || "",
        frameId: player.frameId || "",
        isSelf: String(player.id) === String(session.playerId),
        connected: player.isBot || player.connected !== false
      })),
      settings: [
        { key: "rounds", label: "Manches", icon: "/lightning.png", value: String(Number(state.rounds || 1)) },
        { key: "categoryCount", label: "Catégories", icon: "/lobby-categories.png", value: String(Number(state.categoryCount || state.categories?.length || 6)) },
        { key: "duration", label: "Temps", icon: "/lobby-clock.png", value: `${Number(state.duration || 60)} secondes` },
        { key: "categoryDifficulty", label: "Difficulté", icon: "/difficulty.png", value: difficulty, valueClass: "is-green" }
      ],
      chat: {
        code: state.code,
        playerId: session.playerId,
        name: user?.name || "Joueur",
        avatar: user?.avatar || ""
      }
    };
  }

  let publicSearchLeaving = false;
  function leavePublicSearch() {
    const state = session.state;
    if (!state || publicSearchLeaving) return;
    publicSearchLeaving = true;
    socket.timeout(8000).emit("room:leave", { code: state.code, playerId: session.playerId }, (err, res) => {
      publicSearchLeaving = false;
      if (err || !res?.ok) {
        return toast(res?.error || "Impossible de quitter la recherche pour le moment.");
      }
      window.PtitBacPublicSearch?.destroy?.();
      clearSession();
      if (typeof initWallet === "function") initWallet(() => renderHome());
      else renderHome();
    });
  }

  function renderClassicPublicSearch(state, user) {
    const search = window.PtitBacPublicSearch;
    const cfg = classicPublicConfig(state, user);
    // Mise à jour en place : les animations ne repartent pas de zéro.
    if (search.isMounted("classic", state.code)) {
      search.update(cfg);
      return;
    }
    setScreen(search.markup(cfg));
    search.mount(document.querySelector("main.pubq"), cfg, { onBack: leavePublicSearch });
  }

  try {
    socket.on("quick:ready-state", payload => {
      const state = session?.state;
      if (!state || state.mode !== "quick" || state.phase !== "lobby") return;
      publicSearchGroup = {
        code: state.code,
        deadline: Number(payload?.deadline) || 0,
        starting: payload?.starting === true
      };
      if (window.PtitBacPublicSearch?.isMounted("classic", state.code)) {
        window.PtitBacPublicSearch.update(classicPublicConfig(state, me()));
      }
    });
    socket.on("quick:error", () => {
      publicSearchGroup = { code: "", deadline: 0, starting: false };
    });
  } catch {}

  function renderLobbyV5() {
    clearInterval(session.timerHandle);
    session.localAnswers = {};

    const state = session.state;
    const user = me();
    if (!state || state.phase !== "lobby") return render();

    // Partie publique : écran de recherche (public-search-v1.js).
    if (state.mode === "quick") return renderClassicPublicSearch(state, user);

    const categoryCount = Number(
      state.categoryCount || state.categories?.length || 6
    );

    setScreen(privateMarkup(state, user));

    document.getElementById("plShare")?.addEventListener("click", async () => {
      try {
        if (navigator.share) await navigator.share({title:"P’tit Bac", text:"Rejoins mon salon P’tit Bac avec le code "+state.code});
        else document.getElementById("copyCode")?.click();
      } catch (err) { if (err.name !== "AbortError") toast("Partage indisponible. Copie le code du salon."); }
    });
    {
      document.getElementById("plReady")?.addEventListener("click", event => {
        const button = event.currentTarget;
        button.disabled = true;
        socket.timeout(8000).emit("lobby:setReady", {code:state.code,playerId:session.playerId,ready:!user?.lobbyReady}, (err,res) => {
          button.disabled = false;
          if (err || !res?.ok) toast(res?.error || "Connexion interrompue. Réessaie.");
        });
      });
    }
    const leave = () => {
      const button = document.getElementById("lobbyV5Leave");
      if (button) button.disabled = true;

      socket.timeout(8000).emit(
        "room:leave",
        { code:state.code, playerId:session.playerId },
        (err, res) => {
          if (err || !res?.ok) {
            if (button) button.disabled = false;
            return toast(
              res?.error ||
              "Impossible de quitter le salon pour le moment."
            );
          }

          clearSession();
          if (typeof initWallet === "function") {
            initWallet(() => renderHome());
          } else {
            renderHome();
          }
        }
      );
    };

    document.getElementById("lobbyV5Leave")?.addEventListener("click", leave);

    document.getElementById("copyCode")?.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(state.code);
        toast("Code copié !");
      } catch {
        toast(`Code : ${state.code}`);
      }
    });

    const updateInlineSetting = (setting, dir) => {
      if (!user?.isHost) return;

      if (setting === "categoryDifficulty") {
        const now = Date.now();
        if (now < lobbyDifficultyLockUntil) return;
        lobbyDifficultyLockUntil = now + 260;
      }

      const rounds = [1, 3, 5];
      const durations = [30, 60, 90, 120];
      const difficulties = ["beginner", "medium", "hard"];

      let nextRounds = Number(state.rounds || 1);
      let nextDuration = Number(state.duration || 60);
      let nextDifficulty = state.categoryDifficulty || "beginner";
      let nextCategoryCount = categoryCount;
      const categoryCounts = [6, 8, 10];

      const cycle = (arr, current, direction) => {
        let i = arr.indexOf(current);
        if (i < 0) i = 0;
        return arr[(i + direction + arr.length) % arr.length];
      };

      if (setting === "rounds") nextRounds = cycle(rounds, nextRounds, dir);
      if (setting === "duration") nextDuration = cycle(durations, nextDuration, dir);
      if (setting === "categoryDifficulty") nextDifficulty = cycle(difficulties, nextDifficulty, dir);
      if (setting === "categoryCount") {
        const normalizedCount = categoryCounts.includes(nextCategoryCount) ? nextCategoryCount : 6;
        nextCategoryCount = cycle(categoryCounts, normalizedCount, dir);
      }

      document.querySelectorAll("[data-plv4-step]").forEach(button => {
        button.disabled = true;
      });

      socket.emit("room:updateSettings", {
        code: state.code,
        playerId: session.playerId,
        rounds: nextRounds,
        duration: nextDuration,
        categoryCount: nextCategoryCount,
        categoryDifficulty: nextDifficulty
      }, res => {
        if (!res?.ok) {
          lobbyDifficultyLockUntil = 0;
          document.querySelectorAll("[data-plv4-step]").forEach(button => {
            button.disabled = false;
          });
          return toast(res?.error || "Impossible de modifier ce paramètre.");
        }

        if (res.state) session.state = res.state;
        // La room:state va rerendre le salon ; garder l'overlay ouvert.
      });
    };

    // Composant commun : paramètres en ligne et invitation d'amis.
    // Les autres boutons gardent leurs écouteurs ci-dessous.
    window.PtitBacPrivateLobby.bind(
      document.querySelector("main.plv4"),
      classicPrivateConfig(state, user),
      {
        onStep: (setting, dir) => updateInlineSetting(setting, dir),
        onCopy: null,
        onShare: null
      }
    );

    document.querySelectorAll("[data-add-bot]").forEach(btn => {
      btn.addEventListener("click", () => {
        if (!user?.isHost || btn.disabled) return;
        if (state.players.length >= LOBBY_MAX_PLAYERS) return toast("Salon complet.");
        btn.disabled = true;
        socket.timeout(8000).emit("room:addBot", { code: state.code, playerId: session.playerId }, (err, res) => {
          // Succès : le salon est redessiné par room:state (bot visible chez tous).
          if (err || !res?.ok) {
            if (btn.isConnected) btn.disabled = false;
            toast(res?.error || "Bot non ajouté. Réessaie.");
          }
        });
      });
    });

    const openProfile = playerId => {
      lobbyOpenedPlayerId = String(playerId || "");
      renderLobbyV5();
    };

    document.querySelectorAll("[data-lobby-player-profile]").forEach(card => {
      card.addEventListener("click", event => {
        if (event.target.closest("[data-kick-id]")) return;
        openProfile(card.dataset.lobbyPlayerProfile);
      });
      card.addEventListener("keydown", event => {
        if (!["Enter", " "].includes(event.key)) return;
        event.preventDefault();
        openProfile(card.dataset.lobbyPlayerProfile);
      });
    });

    const closeProfile = () => {
      lobbyOpenedPlayerId = "";
      renderLobbyV5();
    };

    document.getElementById("lobbyPlayerProfileClose")?.addEventListener("click", closeProfile);
    document.getElementById("lobbyPlayerProfileBackdrop")?.addEventListener("click", event => {
      if (event.target.id === "lobbyPlayerProfileBackdrop") closeProfile();
    });

    document.getElementById("lobbyPlayerInventory")?.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();

      if (!window.PtitBacInventory?.open) {
        return toast("Inventaire indisponible pour le moment.");
      }

      lobbyInventoryReturnToLobby = true;
      lobbyOpenedPlayerId = "";
      window.PtitBacInventory.open();
    });

    document.getElementById("lobbyPlayerAddFriend")?.addEventListener("click", () => {
      const target = state.players.find(p => String(p.id) === String(lobbyOpenedPlayerId));
      const code = friendCodeFor(target);
      if (!code) return toast("Code ami indisponible.");
      if (!window.PtitBacFriends?.sendRequestByCode) return toast("Le système d’amis n’est pas encore prêt.");

      window.PtitBacFriends.sendRequestByCode(code, res => {
        if (!res?.ok) return toast(res?.error || "Demande impossible.");
        toast(`Demande envoyée à ${target?.name || "ce joueur"} !`);
      });
    });

    document.getElementById("lobbyPlayerReport")?.addEventListener("click", () => {
      const target = state.players.find(p => String(p.id) === String(lobbyOpenedPlayerId));
      const code = friendCodeFor(target);
      if (!target || !code) return toast("Ce joueur ne peut pas être signalé.");

      socket.emit("players:report", {
        walletToken: session.walletToken || localStorage.getItem("petitbac_walletToken") || "",
        roomCode: state.code,
        targetPlayerId: target.id,
        targetFriendCode: code,
        targetName: target.name || ""
      }, res => {
        if (!res?.ok) return toast(res?.error || "Signalement impossible.");
        toast("Signalement envoyé.");
        closeProfile();
      });
    });

    if (user?.isHost) {
      document.querySelectorAll("[data-kick-id]").forEach(btn => {
        btn.addEventListener("click", event => {
          event.stopPropagation();
          socket.emit("room:kick", {
            code: state.code,
            playerId: session.playerId,
            targetPlayerId: btn.dataset.kickId
          });
        });
      });

      document.getElementById("startBtn")?.addEventListener("click", event => {
        const button = event.currentTarget;
        if (button.disabled || lobbyCountdownActive) return;

        button.disabled = true;
        button.classList.add("is-counting-down");

        socket.emit("lobby:startCountdown", {
          code: state.code,
          playerId: session.playerId
        }, res => {
          if (res?.ok) return;

          lobbyCountdownActive = false;
          button.disabled = false;
          button.classList.remove("is-counting-down");
          toast(res?.error || "Impossible de lancer le compte à rebours.");
        });
      });
    }
  }

  document.addEventListener("click", event => {
    if (!lobbyInventoryReturnToLobby) return;
    if (!event.target.closest?.("#inventoryV2Back")) return;

    event.preventDefault();
    event.stopPropagation();
    lobbyInventoryReturnToLobby = false;

    try {
      window.PtitBacInventory?.close?.();
    } catch {}

    if (session?.state?.phase === "lobby") {
      renderLobbyV5();
    }
  }, true);

  socket.on("lobby:countdown", startLobbyCountdown);

  socket.on("room:state", state => {
    if (state?.phase !== "lobby") clearLobbyCountdown();
  });

  window.renderLobby = renderLobbyV5;
  try { renderLobby = renderLobbyV5; } catch {}
})();

/* ==== quick-lobby-v1.js ==== */
(() => {
  "use strict";

  /*
   * Partie rapide : le salon, les catégories et la roue sont rendus par les
   * écrans communs (salon V3, catégories V3, roue de la lettre), relances
   * comprises. Ce fichier ne garde que la classe html.ptb-quick-game,
   * utilisée par les feuilles de style pendant une partie rapide.
   */
  let scheduled = false;

  function stateNow() {
    try {
      if (typeof session !== "undefined" && session) return session.state || null;
    } catch {}
    return null;
  }

  function syncQuickModeClass() {
    document.documentElement.classList.toggle("ptb-quick-game", stateNow()?.mode === "quick");
  }

  function enhance() {
    scheduled = false;
    syncQuickModeClass();
  }

  function scheduleEnhance() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(enhance);
  }

  function start() {
    document.addEventListener("ptitbac:screen-rendered", scheduleEnhance);
    try {
      socket?.on?.("room:state", scheduleEnhance);
    } catch {}
    scheduleEnhance();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once:true });
  } else {
    start();
  }
})();

/* ==== category-selection-v2.js ==== */
(() => {
  "use strict";

  let categoryExitMenuOpen = false;
  let pendingCategoryReroll = null;
  let pendingCategoryConfirm = null;

  function categoryRequestId(prefix = "category") {
    try {
      if (globalThis.crypto?.randomUUID) {
        return `${prefix}:${globalThis.crypto.randomUUID()}`;
      }
    } catch {}
    return `${prefix}:${Date.now()}:${Math.random().toString(16).slice(2)}`;
  }

  function renderForfeitWinScreen(payload = {}) {
    if (Number.isFinite(Number(payload.balance))) {
      setWalletState(session.walletToken, Number(payload.balance));
    }

    const reward = Math.max(0, Math.floor(Number(payload.reward || 0)));
    const quitterName = String(payload.quitterName || "L’autre joueur");
    const winnerName = String(payload.winnerName || getProfile()?.name || "Joueur");

    categoryExitMenuOpen = false;
    clearSession();

    setScreen(`
      <main class="screen ptb-forfeit-screen">
        <section class="ptb-forfeit-card">
          <div class="ptb-forfeit-trophy">🏆</div>
          <small>PARTIE TERMINÉE</small>
          <h1>Victoire par forfait</h1>
          <p><strong>${escapeHtml(quitterName)}</strong> a quitté la partie.</p>
          <div class="ptb-forfeit-winner">${escapeHtml(winnerName)} remporte la partie</div>

          ${reward > 0 ? `
            <div class="ptb-forfeit-reward">
              <img src="/coin.png" alt="">
              <strong>+${reward}</strong>
              <span>pièces</span>
            </div>
          ` : ""}

          <button id="forfeitHomeBtn" type="button">Retour à l’accueil</button>
        </section>

        <footer class="ptb-shared-footer" aria-hidden="true">
          <img src="/shared-footer-v1.png" alt="">
        </footer>
      </main>
    `);

    document.getElementById("forfeitHomeBtn")?.addEventListener("click", () => {
      renderHome();
    });
  }

  socket.on("room:closed", payload => {
    if (!payload || payload.reason !== "forfeit_win") return;
    renderForfeitWinScreen(payload);
  });

  function categoryExitMenu() {
    if (!categoryExitMenuOpen) return "";

    return `
      <div class="ptb-exit-backdrop" id="categoryExitBackdrop">
        <section class="ptb-exit-modal" role="dialog" aria-modal="true" aria-labelledby="categoryExitTitle">
          <h2 id="categoryExitTitle">Quitter la partie ?</h2>
          <p class="ptb-exit-text">Tu es sur le point de quitter la partie en cours.</p>

          <div class="ptb-exit-actions">
            <button id="categoryExitNo" data-action="cancel" type="button">Rester dans la partie</button>

            ${me()?.isHost && Number(session.state?.roundIndex ?? -1) < 0 && session.state?.mode !== "quick" ? `<button id="categoryExitLobby" data-action="lobby" type="button">Revenir au salon</button>` : ""}

            <button id="categoryExitHome" data-action="home" type="button">Quitter la partie</button>
          </div>
        </section>
      </div>`;
  }

  function categoryChooserAvatar(player) {
    const raw = String(player?.avatar || "").trim();
    const seed = player?.id || player?.name || raw || "category-chooser";

    if (window.PtitBacAvatars?.normalize) {
      return window.PtitBacAvatars.normalize(raw, seed);
    }

    return "/a1.webp";
  }

  let lastDraw = "";
  function renderCategorySelectionV2() {
    if (!session?.state || session.state.phase !== "category_selection") return;

    clearInterval(session.timerHandle);

    const state = session.state;
    session.localAnswers = {};
    const user = me();
    const categories = Array.isArray(state.categories) ? state.categories : [];
    const categoryRerollCost = Number(state.categoryRerollCost || 20);
    const balance = getCoins();
    const chooser = state.players.find(p => p.id === state.categoryChooserPlayerId);
    const host = !!user && user.id === state.categoryChooserPlayerId;
    const insufficient = balance < categoryRerollCost;
    const missingCoins = Math.max(0, categoryRerollCost - balance);
    const drawKey = JSON.stringify([state.code, state.gameSessionId, state.roundIndex, categories]);
    if (pendingCategoryReroll?.drawKey !== drawKey) {
      pendingCategoryReroll = null;
    }
    const reveal = drawKey !== lastDraw;
    lastDraw = drawKey;

    const rows = Math.max(1, Math.ceil(categories.length / 3));
    const chooserName = chooser ? String(chooser.name || "Un joueur") : "un joueur";

    setScreen(`
      <main class="screen catv3 ${reveal ? "is-reveal" : ""} ${pendingCategoryConfirm === drawKey ? "is-confirming" : ""}" style="--rows:${rows}" data-count="${categories.length}">
        <div class="catv3-decor" aria-hidden="true">
          <span class="catv3-halo is-violet"></span><span class="catv3-halo is-magenta"></span>
          <span class="catv3-tile is-a">A</span><span class="catv3-tile is-b">B</span><span class="catv3-tile is-c">C</span>
          <i class="catv3-ray is-1"></i><i class="catv3-ray is-2"></i><i class="catv3-ray is-3"></i><i class="catv3-ray is-4"></i>
          <span class="catv3-sheet"></span>
          <span class="catv3-sparkles"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>
        </div>

        <header class="catv3-header">
          ${user
            ? `<button class="catv3-back" id="returnLobbyCategoriesBtn" type="button" aria-label="Quitter la partie">
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H6m5-6-6 6 6 6" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
              </button>`
            : `<span class="catv3-back-spacer"></span>`}
          <div class="catv3-brand">
            <img src="/ptitbac.logo.png" alt="P’tit Bac" draggable="false">
            <span class="catv3-mode">CLASSIQUE</span>
          </div>
          <span class="catv3-coins" aria-label="${balance} pièces">
            <img src="/coin.png" alt="" draggable="false"><strong>${balance}</strong>
          </span>
        </header>

        <ol class="catv3-steps" aria-label="Étapes de préparation">
          <li class="is-current" aria-current="step"><b>1</b><span>Catégories</span></li>
          <li><b>2</b><span>Lettre</span></li>
          <li><b>3</b><span>Manche</span></li>
        </ol>

        <section class="catv3-title">
          <h1>Choix des catégories</h1>
          <p>${categories.length} catégories tirées</p>
        </section>

        <section class="catv3-chooser ${host ? "is-me" : ""}" data-chooser-id="${escapeHtml(String(chooser?.id || ""))}" role="status">
          <div class="catv3-chooser-figure">
            <div class="catv3-chooser-avatar cat-existing-chooser-avatar">
              <img src="${escapeHtml(categoryChooserAvatar(chooser))}" alt="" draggable="false">
            </div>
            <img class="catv3-crown" src="/admin-crown.png" alt="" draggable="false">
          </div>
          <div class="catv3-chooser-copy">
            <small>C’est à</small>
            <strong>${escapeHtml(chooserName)}</strong>
            <span>de décider !</span>
          </div>
        </section>

        <section class="catv3-grid" aria-label="Catégories tirées">
          ${categories.map((category, index) => `
            <article class="catv3-card" style="--i:${index}">
              <span class="catv3-icon" aria-hidden="true">${categoryIcon(category)}</span>
              <strong>${escapeHtml(category)}</strong>
            </article>`).join("")}
        </section>

        ${host ? `
          <section class="catv3-actions">
            <button class="catv3-reroll" id="rerollCategoriesBtn" type="button" ${insufficient ? "disabled" : ""}
              aria-label="Relancer le tirage pour ${categoryRerollCost} pièces">
              <span class="catv3-reroll-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>
              </span>
              <span class="catv3-reroll-label">Relancer le tirage</span>
              <span class="catv3-reroll-cost"><img src="/coin.png" alt="" draggable="false"><b>${categoryRerollCost}</b></span>
            </button>
            <button class="catv3-confirm" id="confirmCategoriesBtn" type="button">
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4.5 12.5 5 5 10-11" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <span>Garder ces catégories</span>
            </button>
            ${insufficient
              ? `<p class="catv3-cost-note" role="status">Il te manque ${missingCoins} pièce${missingCoins > 1 ? "s" : ""} pour relancer le tirage.</p>`
              : ""}
          </section>
        ` : `
          <section class="catv3-wait" role="status">
            <span class="catv3-spinner" aria-hidden="true"></span>
            <span>
              <strong>${chooser ? "En attente de " + escapeHtml(chooser.name) + "…" : "En attente d’un joueur…"}</strong>
              <small>${chooser ? escapeHtml(chooser.name) + " garde ces catégories ou relance le tirage." : "Le joueur désigné valide le tirage avant la lettre."}</small>
            </span>
          </section>
        `}

        ${categoryExitMenu()}
      </main>
    `);

    const backBtn = document.getElementById("returnLobbyCategoriesBtn");
    if (backBtn) {
      backBtn.onclick = () => {
        categoryExitMenuOpen = true;
        renderCategorySelectionV2();
      };
    }

    const closeExitMenu = () => {
      categoryExitMenuOpen = false;
      renderCategorySelectionV2();
    };

    document.getElementById("categoryExitNo")?.addEventListener("click", closeExitMenu);

    document.getElementById("categoryExitBackdrop")?.addEventListener("click", event => {
      if (event.target.id === "categoryExitBackdrop") closeExitMenu();
    });

    document.getElementById("categoryExitLobby")?.addEventListener("click", () => {
      const buttons = document.querySelectorAll("#categoryExitBackdrop .ptb-exit-actions button");
      buttons.forEach(button => { button.disabled = true; });

      if (!socket.connected) {
        buttons.forEach(button => { button.disabled = false; });
        categoryExitMenuOpen = true;
        return toast("Connexion interrompue. Attends la reconnexion.");
      }

      categoryExitMenuOpen = false;

      socket.emit(
        "game:returnLobby",
        {
          code: state.code,
          playerId: session.playerId
        }
      );

      setTimeout(() => {
        const current = session.state;
        const stillInPreparation =
          current?.phase === "category_selection" &&
          String(current?.code || "") === String(state.code || "");

        if (socket.connected && stillInPreparation) {
          buttons.forEach(button => { button.disabled = false; });
          categoryExitMenuOpen = true;
          toast("Le retour au salon n’a pas été confirmé. Réessaie.");
        }
      }, 8000);
    });

    document.getElementById("categoryExitHome")?.addEventListener("click", () => {
      const buttons = document.querySelectorAll("#categoryExitBackdrop .ptb-exit-actions button");
      buttons.forEach(button => { button.disabled = true; });

      socket.emit("game:leave", {
        code: state.code,
        playerId: session.playerId
      }, res => {
        if (!res?.ok) {
          buttons.forEach(button => { button.disabled = false; });
          return toast(res?.error || "Impossible de quitter la partie.");
        }

        categoryExitMenuOpen = false;
        clearSession();

        if (typeof initWallet === "function") {
          initWallet(() => {
            renderHome();
            if (res?.message) toast(res.message);
          });
        } else {
          renderHome();
          if (res?.message) toast(res.message);
        }
      });
    });

    if (host) {
      const rerollBtn = document.getElementById("rerollCategoriesBtn");
      const confirmBtn = document.getElementById("confirmCategoriesBtn");

      if (rerollBtn) {
        rerollBtn.onclick = () => {
          if (rerollBtn.disabled) return;
          if (!socket.connected) {
            return toast("Connexion interrompue. Attends la reconnexion.");
          }

          const requestedDrawKey = drawKey;
          const requestId =
            pendingCategoryReroll?.drawKey === requestedDrawKey
              ? pendingCategoryReroll.requestId
              : categoryRequestId("category-reroll");
          pendingCategoryReroll = { drawKey: requestedDrawKey, requestId };

          rerollBtn.classList.add("is-loading");
          rerollBtn.disabled = true;
          if (confirmBtn) confirmBtn.disabled = true;

          socket.emit(
            "game:rerollCategories",
            {
              code: state.code,
              playerId: session.playerId,
              requestId
            }
          );

          setTimeout(() => {
            const current = session.state;
            const currentDrawKey = current
              ? JSON.stringify([
                  current.code,
                  current.gameSessionId,
                  current.roundIndex,
                  Array.isArray(current.categories) ? current.categories : []
                ])
              : "";

            const stillSameDraw =
              current?.phase === "category_selection" &&
              String(current?.categoryChooserPlayerId || "") ===
                String(session.playerId || "") &&
              currentDrawKey === requestedDrawKey;

            if (socket.connected && rerollBtn.isConnected && stillSameDraw) {
              rerollBtn.classList.remove("is-loading");
              rerollBtn.disabled = getCoins() < categoryRerollCost;
              if (confirmBtn?.isConnected) confirmBtn.disabled = false;
              toast("La relance n’a pas été confirmée. Réessaie.");
            }
          }, 8000);
        };
      }

      if (confirmBtn) {
        if (pendingCategoryConfirm === drawKey) {
          confirmBtn.disabled = true;
          if (rerollBtn) rerollBtn.disabled = true;
        }

        confirmBtn.onclick = () => {
          if (pendingCategoryConfirm === drawKey) return;
          if (!socket.connected) {
            return toast("Connexion interrompue. Attends la reconnexion.");
          }

          // L'état « en cours » survit aux nouveaux rendus de l'écran : un
          // deuxième appui ne renvoie rien et l'animation reste affichée.
          pendingCategoryConfirm = drawKey;
          document.querySelector("main.catv3")?.classList.add("is-confirming");
          confirmBtn.disabled = true;
          if (rerollBtn) rerollBtn.disabled = true;

          emitGameStep("game:confirmCategories", { code: state.code, playerId: session.playerId }, {
            onFail: message => {
              if (pendingCategoryConfirm !== drawKey) return;
              pendingCategoryConfirm = null;
              if (session.state?.phase === "category_selection") renderCategorySelectionV2();
              toast(message);
            }
          });
        };
      }
    }
  }

  // Remplace uniquement l'écran de sélection des catégories.
  // Le reste de la logique de partie reste dans app.js.
  window.renderCategorySelection = renderCategorySelectionV2;

  // Dans les scripts classiques, le binding global et window partagent la fonction.
  // Cette affectation couvre aussi les navigateurs qui gardent la référence globale.
  try {
    renderCategorySelection = renderCategorySelectionV2;
  } catch (_) {}
})();

