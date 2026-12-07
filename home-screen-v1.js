(() => {
  "use strict";

  let homeTimer = null;

  function economyState() {
    try {
      const live = window.PtitBacEconomy?.state?.();
      if (live) return live;
    } catch {}

    return {
      coins: Number(localStorage.getItem("petitbac_walletBalance") || 0),
      lives: 5,
      maxLives: 5,
      secondsToNext: 0,
      gems: 0
    };
  }

  function formatRecharge(seconds) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const min = Math.floor(total / 60);
    const sec = total % 60;
    if (min >= 1) return `${min} min`;
    return `${sec}s`;
  }

  function safeAvatar(value) {
    if (window.PtitBacAvatars?.normalize) {
      return window.PtitBacAvatars.normalize(value);
    }

    return "/avatar-base-01.webp";
  }

  function homeAvatarMarkup(value) {
    const avatar = safeAvatar(value);

    if (window.PtitBacAvatars?.isBaseAvatar?.(avatar)) {
      return `<img src="${avatar}" alt="" draggable="false">`;
    }

    return escapeHtml(avatar);
  }

  function refreshHomeResources() {
    const state = economyState();
    const coin = document.getElementById("homePlaqueCoins");
    const lives = document.getElementById("homePlaqueLives");
    const gems = document.getElementById("homeGems");
    const quickLives = document.getElementById("homeQuickLives");

    if (coin) coin.textContent = String(Math.max(0, Number(state.coins) || 0));
    if (lives) {
      lives.textContent =
        `${Math.max(0, Number(state.lives) || 0)}/${Math.max(1, Number(state.maxLives) || 5)}`;
    }
    if (gems) gems.textContent = String(Math.max(0, Number(state.gems) || 0));
    if (quickLives) quickLives.textContent = String(Math.max(0, Number(state.lives) || 0));

    // Les vies sont un compteur unique (en-tête). La carte Classique ne
    // l'affiche pas en double : elle prévient seulement quand il est vide.
    const quickStatus = document.getElementById("homeQuickStatus");
    if (quickStatus) {
      const empty = Number(state.lives) < 1;
      const text = empty ? `Recharge dans ${formatRecharge(state.secondsToNext)}` : "";
      quickStatus.hidden = !empty;
      if (quickStatus.textContent !== text) quickStatus.textContent = text;
    }

    refreshHomeProgress();

    refreshResourcePopup();

    const quick = document.getElementById("homePlaqueQuick");
    if (quick) {
      const disabled = Number(state.lives) < 1;
      quick.disabled = disabled;
      quick.setAttribute("aria-disabled", disabled ? "true" : "false");
    }
  }

  function closeResourcePopup() {
    document.getElementById("homeResourcePopover")?.remove();
  }

  function resourcePopupContent(type) {
    const state = economyState();
    const lives = Math.max(0, Number(state.lives) || 0);
    const maxLives = Math.max(1, Number(state.maxLives) || 5);
    const isFull = lives >= maxLives;

    if (type === "coins") {
      return `
        <div class="home-resource-popup-card home-resource-popup-info" role="dialog" aria-label="À quoi servent les pièces ?">
          <p>
            Les <span class="hm-resource-word is-coins">pièces</span> servent à acheter des cosmétiques.
            Récupérez des <span class="hm-resource-word is-coins">pièces</span> via le pass,
            les évents ou le magasin.
          </p>
        </div>`;
    }

    if (type === "gems") {
      return `
        <div class="home-resource-popup-card home-resource-popup-info" role="dialog" aria-label="À quoi servent les gemmes ?">
          <p>
            Les <span class="hm-resource-word is-gems">gemmes</span> servent à acheter des ressources
            et des cosmétiques. Obtenez des <span class="hm-resource-word is-gems">gemmes</span>
            dans le pass, les évents ou dans le magasin.
          </p>
        </div>`;
    }

    return `
      <div class="home-resource-popup-card home-resource-popup-lives ${isFull ? "is-full" : ""}" role="dialog" aria-label="Mes vies">
        <strong class="home-resource-popup-value">
          <img src="/heart.png" alt="">
          <span>${lives}/${maxLives}</span>
        </strong>

        ${isFull
          ? ""
          : `<small>Prochaine vie : ${formatRecharge(state.secondsToNext)}</small>`}
      </div>`;
  }

  function positionResourcePopup(layer, anchor) {
    const home = document.querySelector(".home-mobile");
    if (!home || !layer || !anchor) return;

    const homeRect = home.getBoundingClientRect();
    const anchorRect = anchor.getBoundingClientRect();
    const popupWidth = 80;

    const center =
      anchorRect.left -
      homeRect.left +
      (anchorRect.width / 2);

    const left =
      Math.max(
        6,
        Math.min(
          homeRect.width - popupWidth - 6,
          center - (popupWidth / 2)
        )
      );

    const top =
      anchorRect.bottom -
      homeRect.top +
      6;

    layer.style.left = `${left}px`;
    layer.style.top = `${top}px`;
  }

  function openResourcePopup(type, anchor) {
    const current = document.getElementById("homeResourcePopover");

    if (current?.dataset.type === type) {
      current.remove();
      return;
    }

    current?.remove();

    const layer = document.createElement("div");
    layer.id = "homeResourcePopover";
    layer.className = "home-resource-popover";
    layer.dataset.type = type;
    layer.dataset.anchorId = anchor?.id || "";
    layer.innerHTML = resourcePopupContent(type);

    document.querySelector(".home-mobile")?.appendChild(layer);
    positionResourcePopup(layer, anchor);

    layer.addEventListener("click", event => {
      event.stopPropagation();
    });

    bindResourcePopupActions();
  }

  function bindResourcePopupActions() {
    // Les mini-fenêtres sont désormais purement informatives.
  }

  function refreshResourcePopup() {
    const popup = document.getElementById("homeResourcePopover");
    if (!popup) return;

    const oldCard = popup.querySelector(".home-resource-popup-card");
    if (!oldCard) return;

    const wrapper = document.createElement("div");
    wrapper.innerHTML = resourcePopupContent(popup.dataset.type);
    oldCard.replaceWith(wrapper.firstElementChild);

    const anchor =
      document.getElementById(
        popup.dataset.anchorId || ""
      );

    positionResourcePopup(popup, anchor);
    bindResourcePopupActions();
  }

  function bindHomeGameActions() {
    let staleRoomCleanupPending = false;

    const runAfterOldRoomCleanup = action => {
      if (typeof action !== "function") return;

      const code = String(
        session?.code ||
        localStorage.getItem("petitbac_code") ||
        ""
      ).trim().toUpperCase();
      const playerId = String(
        session?.playerId ||
        localStorage.getItem("petitbac_playerId") ||
        ""
      ).trim();

      // Aucun ancien salon connu : on peut continuer immédiatement.
      if (!code || !playerId) {
        action();
        return;
      }

      if (staleRoomCleanupPending) return;
      if (!socket?.connected) {
        toast("Connexion interrompue. Attends la reconnexion.");
        return;
      }

      staleRoomCleanupPending = true;

      const finishWithoutOldRoom = () => {
        staleRoomCleanupPending = false;
        clearSession();
        action();
      };

      const leaveOldRoom = () => {
        socket.timeout(4500).emit(
          "game:leave",
          { code, playerId },
          (leaveError, leaveResponse) => {
            if (leaveError) {
              staleRoomCleanupPending = false;
              toast("Impossible de fermer l’ancienne partie. Réessaie.");
              return;
            }

            // Si le salon/joueur a déjà disparu, la session locale était
            // simplement périmée : elle ne doit pas empêcher une nouvelle partie.
            if (!leaveResponse?.ok) {
              const message = String(leaveResponse?.error || "").toLowerCase();
              const alreadyGone =
                message.includes("introuvable") ||
                message.includes("invalide") ||
                message.includes("session");

              if (!alreadyGone) {
                staleRoomCleanupPending = false;
                toast(leaveResponse?.error || "Impossible de quitter l’ancienne partie.");
                return;
              }
            }

            finishWithoutOldRoom();
          }
        );
      };

      // Après une coupure/rechargement, le serveur conserve volontairement
      // la place quelques secondes pour permettre une reconnexion. On reprend
      // d'abord cette place avec le même portefeuille, puis on la quitte
      // explicitement afin que le serveur retire réellement le joueur.
      socket.timeout(4500).emit(
        "room:reconnect",
        {
          code,
          playerId,
          walletToken:session.walletToken
        },
        (reconnectError, reconnectResponse) => {
          if (!reconnectError && reconnectResponse?.ok) {
            leaveOldRoom();
            return;
          }

          // Le serveur ne connaît plus cette ancienne session : nettoyage local.
          finishWithoutOldRoom();
        }
      );
    };

    const ensureProfile = () => {
      const profile = getProfile();

      if (!String(profile.name || "").trim()) {
        toast("Choisis d’abord ton pseudo.");
        renderProfile();
        return null;
      }

      return {
        ...profile,
        icon: safeAvatar(profile.icon)
      };
    };

    // Avatar / pseudo → profil ; badge niveau / barre XP → page Niveaux.
    document.getElementById("homePlaqueAvatar")?.addEventListener("click", event => {
      if (event.target?.closest?.(".hm-level, .ptb-home-xp-bar")) {
        if (window.PtitBacProgression?.openLevels) {
          window.PtitBacProgression.openLevels(event.currentTarget);
          return;
        }
        toast("Page des niveaux indisponible pour le moment.");
        return;
      }
      renderProfile();
    });

    document.getElementById("homePlaqueCoinsBtn")?.addEventListener("click", event => {
      event.stopPropagation();
      openResourcePopup("coins", event.currentTarget);
    });

    document.getElementById("homePlaqueLivesBtn")?.addEventListener("click", event => {
      event.stopPropagation();
      openResourcePopup("lives", event.currentTarget);
    });

    document.getElementById("homePlaqueQuick")?.addEventListener("click", () => {
      const profile = ensureProfile();
      if (!profile) return;

      const eco = economyState();

      if (Number(eco.lives) < 1) {
        return toast(`Plus de vie. Recharge dans ${formatRecharge(eco.secondsToNext)}.`);
      }

      runAfterOldRoomCleanup(() => {
        window.startQuickPlay(profile);
      });
    });

    const createClassicRoom = profile => {
      runAfterOldRoomCleanup(() => {
        socket.emit("room:create", {
          name: profile.name.trim(),
          rounds: 1,
          categoryCount: 6,
          categoryDifficulty: "medium",
          duration: 60,
          avatar: profile.icon,
          friendCode: String(localStorage.getItem("petitbac_friendCode") || "").trim(),
          walletToken: session.walletToken
        }, response => {
          if (!response?.ok) {
            return toast(response?.error || "Impossible de créer le salon.");
          }

          if (response.walletToken) {
            setWalletState(response.walletToken, response.balance);
          }

          saveSession(response.code, response.playerId);
          session.state = response.state;
          render();
        });
      });
    };

    // « Créer un salon » : choix du mode (Classique ou Bombe), puis salon privé.
    document.getElementById("homePlaqueCreate")?.addEventListener("click", () => {
      const profile = ensureProfile();
      if (!profile) return;

      if (!window.PtitBacBomb?.chooseMode) return createClassicRoom(profile);
      window.PtitBacBomb.chooseMode({ onClassic: () => createClassicRoom(profile) });
    });

    const codeInput = document.getElementById("homePlaqueCode");

    if (codeInput) {
      codeInput.addEventListener("input", () => {
        codeInput.value = codeInput.value
          .toUpperCase()
          .replace(/[^A-Z0-9]/g, "")
          .slice(0, 5);
      });

      codeInput.addEventListener("keydown", event => {
        if (event.key === "Enter") {
          event.preventDefault();
          document.getElementById("homePlaqueJoin")?.click();
        }
      });
    }

    document.getElementById("homePlaqueJoin")?.addEventListener("click", () => {
      const profile = ensureProfile();
      if (!profile) return;

      const code = String(codeInput?.value || "").trim();

      if (code.length !== 5) {
        return toast("Entre le code à 5 caractères du salon.");
      }

      // Le même champ sert aux salons Classique et Bombe.
      const joinClassic = () => runAfterOldRoomCleanup(() => {
        socket.emit("room:join", {
          code,
          name: profile.name.trim(),
          avatar: profile.icon,
          friendCode: String(localStorage.getItem("petitbac_friendCode") || "").trim(),
          walletToken: session.walletToken
        }, response => {
          if (!response?.ok) {
            return toast(response?.error || "Impossible de rejoindre.");
          }

          if (response.walletToken) {
            setWalletState(response.walletToken, response.balance);
          }

          saveSession(response.code, response.playerId);
          session.state = response.state;
          render();
        });
      });

      if (window.PtitBacBomb?.tryJoin) window.PtitBacBomb.tryJoin(code, joinClassic);
      else joinClassic();
    });

    document.getElementById("homePlaqueShop")?.addEventListener("click", renderShop);

    // E3: ancien déclencheur admin caché supprimé.
    // L’administration passe uniquement par le menu admin authentifié.
  }

  function lockIcon() {
    return `
      <svg class="hm-lock-icon" viewBox="0 0 64 72" aria-hidden="true">
        <defs>
          <linearGradient id="hmLockBody" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#eadcff"/><stop offset=".55" stop-color="#b79cf2"/><stop offset="1" stop-color="#8b69d8"/>
          </linearGradient>
          <linearGradient id="hmLockShackle" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stop-color="#a98ce6"/><stop offset=".5" stop-color="#efe6ff"/><stop offset="1" stop-color="#9b7ce0"/>
          </linearGradient>
        </defs>
        <path d="M17 32V22a15 15 0 0 1 30 0v10" fill="none" stroke="url(#hmLockShackle)" stroke-width="7" stroke-linecap="round"/>
        <rect x="7" y="29" width="50" height="38" rx="10" fill="url(#hmLockBody)" stroke="#f3ecff" stroke-opacity=".7" stroke-width="1.5"/>
        <rect x="11" y="32" width="42" height="6" rx="3" fill="#fff" opacity=".35"/>
        <circle cx="32" cy="46" r="5.5" fill="#3f2a78"/>
        <path d="M29.5 49h5l1.2 9h-7.4z" fill="#3f2a78"/>
      </svg>`;
  }

  // Exactement la bombe du gameplay (bombe.js) : même image, même lueur
  // pulsée et même mèche animée (styles de bombe.css).
  function gameplayBombMarkup() {
    return `
      <span class="hm-bomb-art pbb-bomb-wrap is-lit">
        <img class="pbb-bomb" src="/bombe-bomb.png" alt="" draggable="false">
        <span class="pbb-fuse" aria-hidden="true">
          <i class="pbb-flame-outer"></i>
          <i class="pbb-flame"></i>
          <i class="pbb-flame-core"></i>
          ${Array.from({ length: 10 }, (_, i) => `<i class="pbb-spark" style="--a:${i * 36 - 70}deg;--r:${14 + (i * 7) % 12}px;--t:${(0.55 + (i * 0.13) % 0.5).toFixed(2)}s;--w:${(-(i * 0.17) % 0.9).toFixed(2)}s"></i>`).join("")}
          <i class="pbb-ember e1"></i><i class="pbb-ember e2"></i><i class="pbb-ember e3"></i>
        </span>
      </span>`;
  }

  function bookMarkup() {
    return `
      <svg class="hm-book-art" viewBox="0 0 400 140" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="hmBookCover" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#b35cff"/><stop offset="1" stop-color="#5a1fb8"/>
          </linearGradient>
          <linearGradient id="hmBookPageL" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0" stop-color="#d9c6ff"/><stop offset=".55" stop-color="#f4eeff"/><stop offset=".92" stop-color="#e6dbff"/><stop offset="1" stop-color="#b9a3ee"/>
          </linearGradient>
          <linearGradient id="hmBookPageR" x1="1" y1="0" x2="0" y2="0">
            <stop offset="0" stop-color="#d9c6ff"/><stop offset=".55" stop-color="#f4eeff"/><stop offset=".92" stop-color="#e6dbff"/><stop offset="1" stop-color="#b9a3ee"/>
          </linearGradient>
          <linearGradient id="hmBookEdge" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#c8b4f5"/>
          </linearGradient>
        </defs>
        <path d="M4 124 L40 30 Q120 22 200 40 Q280 22 360 30 L396 124 Q300 116 214 128 L200 136 L186 128 Q100 116 4 124Z" fill="url(#hmBookCover)" stroke="#e7b6ff" stroke-width="2.5"/>
        <path d="M16 114 L50 24 Q125 16 200 33 L200 126 Q110 108 16 114Z" fill="url(#hmBookEdge)" opacity=".9"/>
        <path d="M384 114 L350 24 Q275 16 200 33 L200 126 Q290 108 384 114Z" fill="url(#hmBookEdge)" opacity=".9"/>
        <path d="M24 106 L56 18 Q128 8 200 26 L200 120 Q112 101 24 106Z" fill="url(#hmBookPageL)"/>
        <path d="M376 106 L344 18 Q272 8 200 26 L200 120 Q288 101 376 106Z" fill="url(#hmBookPageR)"/>
        <path d="M200 26 L200 120" stroke="#9a7fdc" stroke-width="2" opacity=".7"/>
        <path d="M20 110 Q110 104 200 124 Q290 104 380 110" fill="none" stroke="#a98ae6" stroke-width="1.4" opacity=".75"/>
        <path d="M17 114 Q108 108 200 128 Q292 108 383 114" fill="none" stroke="#a98ae6" stroke-width="1.2" opacity=".6"/>
      </svg>`;
  }

  const NEXT_LEVEL_SLOTS = 4;

  function levelReward(level) {
    try {
      return window.PtitBacProgression?.rewardForLevel?.(level) || null;
    } catch {
      return null;
    }
  }

  // Même source que le badge et la barre XP de l'en-tête : PtitBacProgression.state().
  function levelsCardMarkup(progress) {
    if (!progress) {
      return `
        <span class="hm-levels-row">
          <i class="hm-levels-pill">Niv. —</i>
          <span class="hm-levels-bar"><i style="width:0%"></i></span>
        </span>
        <small class="hm-levels-xp">Progression en cours de chargement…</small>`;
    }

    const level = progress.level;
    const percent = progress.maxLevel ? 100 : progress.progressPercent;
    const xpText = progress.maxLevel
      ? "Niveau maximum atteint"
      : `${progress.xpIntoLevel} / ${progress.xpForNext} XP`;

    const next = [];
    for (let n = level + 1; n <= Math.min(50, level + NEXT_LEVEL_SLOTS); n += 1) next.push(n);

    return `
      <span class="hm-levels-row">
        <i class="hm-levels-pill">Niv. ${level}</i>
        <span class="hm-levels-bar" role="progressbar" aria-label="Progression vers le niveau ${level + 1}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(percent)}"><i style="width:${percent}%"></i></span>
        <small class="hm-levels-xp">${xpText}</small>
      </span>
      <span class="hm-levels-next">
        ${next.map(n => {
          const reward = levelReward(n);
          return `
            <span class="hm-level-slot ${n === level + 1 ? "is-next" : ""}" title="Niveau ${n}${reward ? ` : ${escapeHtml(reward.label)}` : ""}">
              <span class="hm-level-slot-icon">${reward?.asset
                ? `<img src="${escapeHtml(reward.asset)}" alt="" draggable="false">`
                : `<img src="/rewards.png" alt="" draggable="false">`}</span>
              <small>Niv. ${n}</small>
            </span>`;
        }).join("")}
      </span>`;
  }

  function progressionState() {
    try {
      return window.PtitBacProgression?.state?.() || null;
    } catch {
      return null;
    }
  }

  function refreshHomeProgress() {
    const progress = progressionState();
    if (!progress) return;

    const level = document.querySelector(".home-mobile .hm-level");
    const label = `Niv. ${progress.level}`;
    if (level && level.textContent !== label) level.textContent = label;
    level?.setAttribute("aria-label", `Niveau ${progress.level}`);

    const fill = document.querySelector(".home-mobile .ptb-home-xp-fill");
    if (fill) fill.style.width = `${progress.progressPercent}%`;

    const card = document.getElementById("homeLevelsProgress");
    if (card) {
      const key = [progress.level, progress.xpIntoLevel, progress.xpForNext, progress.maxLevel].join(":");
      if (card.dataset.key !== key) {
        card.dataset.key = key;
        card.innerHTML = levelsCardMarkup(progress);
      }
    }
  }

  function chevronIcon() {
    return `
      <span class="hm-chevron" aria-hidden="true">
        <svg viewBox="0 0 24 24">
          <path d="m9 5 7 7-7 7"></path>
        </svg>
      </span>`;
  }

  function refreshHomeAdminEntry() {
    const button = document.getElementById("homeAdminMenu");
    if (!button) return;

    const walletToken = String(
      session?.walletToken ||
      localStorage.getItem("petitbac_walletToken") ||
      ""
    );

    socket.emit("admin:status", { walletToken }, response => {
      if (!button.isConnected) return;
      button.hidden = response?.admin !== true;
    });
  }

  function openHomeAdminMenu() {
    if (window.PtitBacAdmin?.open) {
      window.PtitBacAdmin.open("tools");
      return;
    }

    toast("Menu admin indisponible pour le moment.");
  }

  function renderPlaquetteHome() {
    if (session.state) return render();

    clearInterval(homeTimer);

    const profile = getProfile();
    const coins = getCoins();
    const eco = economyState();
    const lives = Math.max(0, Number(eco.lives) || 0);
    const maxLives = Math.max(1, Number(eco.maxLives) || 5);
    const avatar = safeAvatar(profile.icon);

    const img = file =>
      `<img src="/${file}.png" alt="" draggable="false">`;

    const side = (id, file, label, soon = false) => `
      <button
        type="button"
        id="${id}"
        ${soon ? `data-soon="${label}"` : ""}
        aria-label="${label}${soon ? ", bientôt disponible" : ""}"
      >
        ${img(file)}
        <b>${label}</b>
      </button>`;

    const progress = progressionState();
    const levelLabel = progress ? `Niv. ${progress.level}` : "Niv. —";
    const xpPercent = progress ? progress.progressPercent : 0;

    setScreen(`
      <main class="home-mobile hm-v4">
        <header class="hm-header">
          <button id="homePlaqueAvatar" class="hm-profile" type="button" aria-label="Mon profil">
            <span class="hm-avatar">${homeAvatarMarkup(avatar)}</span>
            <span class="hm-profile-copy">
              <b>${escapeHtml(profile.name || "Mon profil")}</b>
              <small class="hm-level" aria-label="Niveau">${levelLabel}</small>
              <span class="ptb-home-xp-bar" role="progressbar" aria-label="Progression du niveau" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(xpPercent)}"><i class="ptb-home-xp-fill" style="width:${xpPercent}%"></i></span>
            </span>
          </button>

          <div class="hm-resources" aria-label="Mes ressources">
            <button id="homePlaqueLivesBtn" type="button" aria-label="Mes vies">
              ${img("heart")}
              <b id="homePlaqueLives">${lives}/${maxLives}</b>
            </button>

            <button id="homePlaqueCoinsBtn" type="button" aria-label="Mes pièces">
              ${img("coin")}
              <b id="homePlaqueCoins">${coins}</b>
            </button>

            <button id="homeGemButton" type="button" aria-label="Mes gemmes">
              ${img("gem")}
              <b id="homeGems">${Math.max(0, Number(eco.gems) || 0)}</b>
            </button>
          </div>

          <button
            id="homeMenuButton"
            class="hm-menu-button"
            type="button"
            aria-label="Ouvrir le menu"
            aria-expanded="false"
            aria-controls="homeMenu"
          >
            <span></span><span></span><span></span>
            <i
              id="homeMenuInboxBadge"
              class="hm-menu-button-badge"
              hidden
              aria-label="Messages non lus"
            >0</i>
          </button>

          <nav id="homeMenu" class="hm-menu" aria-label="Menu" hidden>
            <button id="homeSettings" type="button">${img("settings")}<span>Paramètres</span></button>
            <button id="homeGameJournal" type="button">${img("task")}<span>Journal de partie</span></button>
            <button id="homeInbox" type="button">
              ${img("info")}
              <span>Boîte de réception</span>
              <i id="homeInboxBadge" class="hm-menu-inbox-badge" hidden>0</i>
            </button>
            <button id="homeFeedback" type="button">${img("create")}<span>Signaler un bug / Mon avis</span></button>
            <button id="homeAdminMenu" class="hm-menu-admin" type="button" hidden>
              ${img("admin-crown")}
              <span>Menu admin</span>
            </button>
            <button id="homeMenuClose" class="hm-menu-close" type="button">Fermer</button>
          </nav>
        </header>

        <section class="hm-hero" aria-label="P’tit Bac">
          <div class="hm-letters" aria-hidden="true">
            <span>A</span><span>C</span><span>B</span><span>E</span>
          </div>

          <div class="hm-stage">
          <nav class="hm-side hm-left" aria-label="Activités">
            ${side("homeQuests", "task", "Quêtes", true)}
            ${side("homePlaqueShop", "shop", "Magasin")}
          </nav>

          <nav class="hm-side hm-right" aria-label="Communauté">
            ${side("homeInfo", "info", "Info", true)}
            ${side("homeFriends", "friends", "Amis")}
          </nav>

          <div class="hm-brand">
            <div class="hm-brand-glow" aria-hidden="true"></div>
            <img
              id="homeBrandLogo"
              class="hm-logo"
              src="/ptitbac.logo.png"
              alt="P’tit Bac"
              fetchpriority="high"
              draggable="false"
            >
          </div>

          <div class="hm-book" aria-hidden="true">
            ${bookMarkup()}
            <span class="hm-book-page is-left">ANIMAL<br>PAYS<br>PRÉNOM</span>
            <span class="hm-book-page is-right">OBJET<br>MÉTIER<br>COULEUR</span>
          </div>
          </div>
        </section>

        <section class="hm-modes" aria-labelledby="homeModesTitle">
          <h1 id="homeModesTitle"><span aria-hidden="true">✦</span>Choisis ton mode de jeu<span aria-hidden="true">✦</span></h1>
          <div class="hm-mode-grid">
            <button id="homePlaqueQuick" class="hm-mode hm-quick" type="button">
              <span class="hm-mode-icon">${img("lightning")}</span>
              <b>Classique</b>
              <small id="homeQuickStatus" hidden></small>
            </button>
            <button id="homeBomb" class="hm-mode hm-bomb" type="button" aria-label="Mode Bombe">
              <span class="hm-mode-icon">${gameplayBombMarkup()}</span>
              <b>Bombe</b>
            </button>
            <button class="hm-mode hm-coming" type="button" disabled aria-label="Nouveau mode à venir">
              <span class="hm-mode-icon">${lockIcon()}</span>
              <b>À venir</b>
            </button>
          </div>
          <div class="hm-room-actions">
            <button id="homePlaqueCreate" class="hm-room-create" type="button">
              ${img("create")}<b>Créer un salon</b>
            </button>
            <div class="hm-room-join" role="group" aria-label="Rejoindre un salon">
              ${img("join")}
              <input id="homePlaqueCode" aria-label="Code du salon" maxlength="5" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Code du salon…">
              <button id="homePlaqueJoin" type="button">Rejoindre</button>
            </div>
          </div>
        </section>

        <section class="hm-bottom" aria-label="Progression et inventaire">
          <button id="homeLevelsCard" class="hm-levels" type="button" aria-label="Progression des niveaux">
            <b class="hm-levels-title">
              ${img("level-badge-v1")}
              <span>Progression des niveaux</span>
            </b>
            <span id="homeLevelsProgress" class="hm-levels-body">
              ${levelsCardMarkup(progress)}
            </span>
          </button>

          <button id="homeInventory" class="hm-inventory" type="button" aria-label="Inventaire">
            ${img("inventaire")}
            <b>Inventaire</b>
            ${chevronIcon()}
          </button>
        </section>

        <dialog id="homeDetailDialog" class="hm-dialog">
          <form method="dialog">
            <button class="hm-close" aria-label="Fermer">×</button>
          </form>
          <div id="homeDetailContent"></div>
        </dialog>
      </main>
    `);

    bindHomeGameActions();

    const menu = document.getElementById("homeMenu");
    const trigger = document.getElementById("homeMenuButton");
    const screen = document.querySelector(".home-mobile");

    const closeMenu = () => {
      if (!menu || !trigger) return;
      menu.hidden = true;
      trigger.setAttribute("aria-expanded", "false");
    };

    trigger?.addEventListener("click", event => {
      event.stopPropagation();
      menu.hidden = !menu.hidden;
      trigger.setAttribute("aria-expanded", String(!menu.hidden));

      if (!menu.hidden) {
        refreshHomeAdminEntry();
      }
    });

    document.getElementById("homeMenuClose")?.addEventListener("click", () => {
      closeMenu();
      trigger?.focus();
    });

    screen?.addEventListener("click", event => {
      if (!menu?.contains(event.target) && !trigger?.contains(event.target)) {
        closeMenu();
      }

      const resourcePopup =
        document.getElementById("homeResourcePopover");

      if (
        resourcePopup &&
        !resourcePopup.contains(event.target) &&
        !event.target.closest?.(".hm-resources")
      ) {
        closeResourcePopup();
      }
    });

    screen?.addEventListener("keydown", event => {
      if (event.key === "Escape") closeMenu();
    });

    const showDetails = html => {
      closeMenu();
      const content = document.getElementById("homeDetailContent");
      const dialog = document.getElementById("homeDetailDialog");
      if (!content || !dialog) return;

      content.innerHTML = html;
      dialog.showModal();
    };

    document.getElementById("homeGemButton")?.addEventListener("click", event => {
      event.stopPropagation();
      openResourcePopup("gems", event.currentTarget);
    });

    document.getElementById("homeLevelsCard")?.addEventListener("click", event => {
      if (window.PtitBacProgression?.openLevels) {
        window.PtitBacProgression.openLevels(event.currentTarget);
        return;
      }
      toast("Page des niveaux indisponible pour le moment.");
    });

    document.getElementById("homeBomb")?.addEventListener("click", () => {
      if (window.PtitBacBomb?.open) window.PtitBacBomb.open();
      else toast("Mode Bombe en cours de chargement…");
    });

    document.querySelectorAll("[data-soon]").forEach(button => {
      button.addEventListener("click", () => {
        toast(`${button.dataset.soon} : bientôt disponible.`);
      });
    });

    document.getElementById("homeFriends")?.addEventListener("click", () => {
      window.PtitBacFriends?.open?.();
    });

    document.getElementById("homeGameJournal")?.addEventListener("click", () => {
      showDetails(`
        <h2>Journal de partie</h2>
        <p>Ton historique de parties apparaîtra ici prochainement.</p>
      `);
    });

    document.getElementById("homeInbox")?.addEventListener("click", () => {
      closeMenu();

      if (window.PtitBacInbox?.open) {
        window.PtitBacInbox.open();
        return;
      }

      toast("Boîte de réception indisponible.");
    });

    document.getElementById("homeAdminMenu")?.addEventListener("click", () => {
      closeMenu();
      openHomeAdminMenu();
    });

    refreshHomeAdminEntry();
    window.PtitBacInbox?.refreshCount?.();

    document.getElementById("homeFeedback")?.addEventListener("click", () => {
      closeMenu();
      if (typeof window.PtitBacAdmin?.feedback === "function") {
        window.PtitBacAdmin.feedback("report-avis");
      } else {
        toast("Le formulaire d’avis n’est pas disponible pour le moment.");
      }
    });

    document.getElementById("homeSettings")?.addEventListener("click", () => {
      showDetails(`
        <h2>Paramètres</h2>
        <p>Les réglages du jeu arrivent bientôt.</p>
      `);
    });

    document.getElementById("homeInventory")?.addEventListener("click", () => {
      if (window.PtitBacInventory?.open) {
        window.PtitBacInventory.open();
        return;
      }

      toast("Inventaire indisponible pour le moment.");
    });

    window.PtitBacEconomy?.refresh?.();
    refreshHomeResources();

    homeTimer = setInterval(() => {
      if (!document.querySelector(".home-mobile")) {
        clearInterval(homeTimer);
        return;
      }

      refreshHomeResources();
    }, 1000);
  }

  window.renderHome = renderPlaquetteHome;

  try {
    renderHome = renderPlaquetteHome;
  } catch {}

  if (!session.state && document.getElementById("app")?.children.length) {
    renderPlaquetteHome();
  }
})();
