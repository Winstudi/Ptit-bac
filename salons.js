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
  let lobbySettingsOpen = false;
  let lobbyInviteOpen = false;
  let lobbyInviteFriends = [];
  let lobbyInviteLoading = false;
  let lobbyCountdownTimer = null;
  let lobbyCountdownActive = false;
  let lobbyCountdownAudio = null;
  let lobbyCountdownLastValue = "";
  let lobbyModeSwitching = false;
  let lobbyInventoryReturnToLobby = false;
  const lobbyInviteSocket = socket;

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

    if (lobbyCountdownAudio) {
      try {
        lobbyCountdownAudio.pause();
        lobbyCountdownAudio.currentTime = 0;
      } catch {}
      lobbyCountdownAudio = null;
    }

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

    try {
      lobbyCountdownAudio = new Audio("/ptitbac-countdown-neon.mp3");
      lobbyCountdownAudio.preload = "auto";
      lobbyCountdownAudio.volume = 0.78;
      lobbyCountdownAudio.currentTime = 0;
      const playPromise = lobbyCountdownAudio.play();
      if (playPromise?.catch) playPromise.catch(() => {});
    } catch {}

    const startedAt = Number(payload.startedAt || lobbyNow());
    const durationMs = Math.max(3000, Number(payload.durationMs || 3200));
    const deadline = startedAt + durationMs;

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
      if (document.querySelector(".lobby-v5")) clearLobbyCountdown();
    }, durationMs + 1800);
  }

  function roomModeToggleMarkup(state, user) {
    const publicMode = state.mode === "public";
    const host = user?.isHost === true;
    const label = publicMode ? "Public" : "Privé";
    const nextLabel = publicMode ? "privé" : "public";

    return `
      <div class="pl-title-mode">
        <h1>Salon ${publicMode ? "public" : "privé"}</h1>
        <button
          id="plModeToggle"
          class="pl-mode-toggle ${publicMode ? "is-public" : ""}"
          type="button"
          aria-pressed="${publicMode ? "true" : "false"}"
          aria-label="${host ? `Passer le salon en mode ${nextLabel}` : `Salon ${label.toLowerCase()}`}"
          title="${publicMode ? "Public : 1 vie, XP activée, visible en recherche rapide" : "Privé : gratuit, sans XP, accès par code ou invitation"}"
          ${host && !lobbyModeSwitching ? "" : "disabled"}
        >
          <span class="pl-mode-toggle-dot" aria-hidden="true"></span>
          <strong>${label}</strong>
        </button>
      </div>
    `;
  }

  function changeRoomMode(state, user) {
    if (!user?.isHost || lobbyModeSwitching || state.mode === "quick") return;

    const nextMode = state.mode === "public" ? "private" : "public";
    lobbyModeSwitching = true;
    renderLobbyV5();

    socket.timeout(8000).emit(
      "room:setMode",
      {
        code: state.code,
        playerId: session.playerId,
        mode: nextMode
      },
      (err, res) => {
        lobbyModeSwitching = false;

        if (err || !res?.ok) {
          renderLobbyV5();
          return toast(res?.error || "Impossible de modifier le type du salon.");
        }

        if (res.state) session.state = res.state;
        renderLobbyV5();
      }
    );
  }

  function isImageAvatar(value) {
    return (
      window.PtitBacProfilePhoto?.isImageAvatar?.(value) ||
      /^data:image\//i.test(String(value || ""))
    );
  }

  function difficultyInfo(value) {
    if (value === "hard") return { label: "Difficile", icon: DIFFICULTY_ICON_URLS.hard };
    if (value === "medium") return { label: "Moyen", icon: DIFFICULTY_ICON_URLS.medium };
    return { label: "Facile", icon: DIFFICULTY_ICON_URLS.beginner };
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

  function settingCard({ key, label, value, icon, difficulty = false }) {
    return `
      <article class="lobby-v5-setting-card ${difficulty ? "is-difficulty" : ""}">
        <img class="lobby-v5-setting-icon" src="${icon}" alt="">
        <small>${label}</small>
        <div class="lobby-v5-setting-value">
          <strong>${value}</strong>
        </div>
      </article>`;
  }

  function playerRow(player, index, user) {
    const online = player.connected || player.isBot;

    return `
      <article class="lobby-v5-player quick-player-card"
        data-lobby-player-profile="${player.id}" tabindex="0" role="button"
        aria-label="Profil de ${escapeHtml(player.name || "Joueur")}">
        <div class="lobby-v5-avatar">${avatarMarkup(player)}</div>

        <div class="lobby-v5-player-copy">
          <div class="lobby-v5-player-name-row">
            <strong>${escapeHtml(player.name || "Joueur")}</strong>
            ${online
              ? `<span class="ready-badge">Pas prêt</span>`
              : `<span class="offline-badge">Hors ligne</span>`}
          </div>

          <div class="quick-player-title-row">
            ${privateLobbyTagMarkup(player)}
          </div>
        </div>
      </article>`;
  }

  function emptyPlayerRow(host, slot) {
    if (host) {
      return `
        <button class="lobby-v5-empty-player" data-add-bot="${slot}" type="button">
          <span class="lobby-v5-empty-plus">＋</span>
          <span>En attente d’un joueur…</span>
        </button>`;
    }
    return `
      <div class="lobby-v5-empty-player readonly">
        <span class="lobby-v5-empty-plus">＋</span>
        <span>En attente d’un joueur…</span>
      </div>`;
  }

  function lobbySettingsOverlay(state, user) {
    if (!lobbySettingsOpen || !user?.isHost || state.mode === "quick") return "";

    const difficulty = difficultyInfo(state.categoryDifficulty);
    const categoryCount = Number(state.categoryCount || state.categories?.length || 6);

    const card = ({ key, label, value, icon, difficultyClass = "" }) => `
      <article class="lobby-v5-edit-card ${difficultyClass}">
        <img src="${icon}" alt="">
        <small>${label}</small>
        <div class="lobby-v5-edit-stepper">
          <button type="button" data-lobby-inline-step="${key}" data-dir="-1" aria-label="Diminuer">
            <img src="/lobby-minus.png" alt="">
          </button>
          <strong>${value}</strong>
          <button type="button" data-lobby-inline-step="${key}" data-dir="1" aria-label="Augmenter">
            <img src="/lobby-plus.png" alt="">
          </button>
        </div>
      </article>
    `;

    return `
      <div class="lobby-v5-settings-overlay" id="lobbySettingsOverlay">
        <section class="lobby-v5-settings-sheet" role="dialog" aria-modal="true" aria-label="Modifier les paramètres">
          <header class="lobby-v5-settings-sheet-header">
            <div>
              <small>PARAMÈTRES DU SALON</small>
              <h2>Modifier la partie</h2>
            </div>
            <button id="lobbySettingsClose" type="button" aria-label="Fermer">×</button>
          </header>

          <div class="lobby-v5-edit-grid">
            ${card({
              key: "rounds",
              label: "Manches",
              value: state.rounds,
              icon: "/lightning.png"
            })}
            ${card({
              key: "categoryCount",
              label: "Catégories",
              value: categoryCount,
              icon: "/lobby-categories.png"
            })}
            ${card({
              key: "duration",
              label: "Temps",
              value: `${Number(state.duration || 60)}s`,
              icon: "/lobby-clock.png"
            })}
            ${card({
              key: "categoryDifficulty",
              label: "Difficulté",
              value: difficulty.label,
              icon: difficulty.icon,
              difficultyClass: "difficulty"
            })}
          </div>

          <button id="lobbySettingsApply" class="lobby-v5-settings-apply" type="button">
            Terminé
          </button>
        </section>
      </div>
    `;
  }

  function lobbyInviteIdentity(extra = {}) {
    return {
      walletToken: localStorage.getItem("petitbac_walletToken") || "",
      username: localStorage.getItem("petitbac_profile_name") || "Joueur",
      avatar: localStorage.getItem("petitbac_profile_icon") || "🐼",
      ...extra
    };
  }

  function lobbyInviteAvatar(user) {
    const raw = String(user?.avatar || "");
    if (isImageAvatar(raw)) {
      return `<img src="${raw}" alt="" draggable="false">`;
    }
    return `<span>${escapeHtml(raw || String(user?.username || "?").charAt(0).toUpperCase())}</span>`;
  }

  function lobbyInviteOverlay(state) {
    if (!lobbyInviteOpen) return "";

    const rows = lobbyInviteLoading
      ? `<div class="lobby-v5-invite-loading">
          <span class="spinner small-spinner"></span>
          Chargement des amis…
        </div>`
      : lobbyInviteFriends.length
        ? lobbyInviteFriends.map(friend => `
            <article class="lobby-v5-invite-friend">
              <div class="lobby-v5-invite-friend-avatar">
                ${lobbyInviteAvatar(friend)}
              </div>

              <div class="lobby-v5-invite-friend-copy">
                <strong>${escapeHtml(friend.username || "Joueur")}</strong>
                <small class="${friend.online ? "online" : ""}">
                  ${friend.online ? "En ligne" : "Hors ligne"}
                </small>
              </div>

              <button
                type="button"
                class="lobby-v5-invite-friend-btn"
                data-lobby-invite-friend="${escapeHtml(friend.id)}"
              >
                <img src="/friends.png" alt="">
                <span>Inviter</span>
              </button>
            </article>
          `).join("")
        : `<div class="lobby-v5-invite-empty">
            <img src="/friends.png" alt="">
            <strong>Aucun ami disponible</strong>
            <small>Ajoute des amis depuis ton profil pour les inviter ici.</small>
          </div>`;

    return `
      <div class="lobby-v5-invite-overlay" id="lobbyInviteOverlay">
        <section class="lobby-v5-invite-sheet" role="dialog" aria-modal="true" aria-label="Inviter des amis">
          <header class="lobby-v5-invite-sheet-header">
            <div>
              <small>SALON ${escapeHtml(state.code)}</small>
              <h2>Inviter des amis</h2>
            </div>

            <button id="lobbyInviteClose" type="button" aria-label="Fermer">×</button>
          </header>

          <div class="lobby-v5-invite-list">
            ${rows}
          </div>
        </section>
      </div>
    `;
  }

  function loadLobbyInviteFriends() {
    lobbyInviteLoading = true;
    renderLobbyV5();

    lobbyInviteSocket.emit("friends:list", lobbyInviteIdentity(), res => {
      lobbyInviteLoading = false;

      if (!res?.ok) {
        lobbyInviteFriends = [];
        toast(res?.error || "Impossible de charger tes amis.");
        return renderLobbyV5();
      }

      lobbyInviteFriends = Array.isArray(res.friends) ? res.friends : [];
      renderLobbyV5();
    });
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

  function privateLobbyShareIcon() {
    return `
      <svg class="pl-share-icon" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="18" cy="5" r="2.5"></circle>
        <circle cx="6" cy="12" r="2.5"></circle>
        <circle cx="18" cy="19" r="2.5"></circle>
        <path d="m8.2 10.8 7.5-4.4M8.2 13.2l7.5 4.4"></path>
      </svg>`;
  }

  function ensurePrivateLobbyV2Styles() {
    if (document.getElementById("ptbPrivateLobbyV2Styles")) return;

    const style = document.createElement("style");
    style.id = "ptbPrivateLobbyV2Styles";
    style.textContent = `
      /* =====================================================
         Salon privé/public V2 — identité joueur mise en avant — avatar x1,6
         Styles volontairement scopés à .pl-private.
         ===================================================== */
      html body .pl-private {
        --pl-v2-line:#526ea4;
        --pl-v2-violet:#b04cff;
        --pl-v2-violet-soft:#7f56ff;
        --pl-v2-panel:#0d2147;
        --pl-v2-panel-2:#131f4b;
      }

      html body .pl-private .pl-settings {
        padding:8px 9px 9px !important;
        border-color:#38548a !important;
        background:linear-gradient(145deg,rgba(18,34,78,.94),rgba(9,23,61,.96));
        box-shadow:inset 0 0 18px rgba(94,69,216,.05);
      }

      html body .pl-private .pl-settings h2 {
        min-height:30px;
        margin-bottom:6px !important;
        font-size:14px !important;
      }

      html body .pl-private .pl-settings h2 > img {
        width:24px !important;
        height:24px !important;
        filter:drop-shadow(0 0 5px rgba(192,75,255,.42));
      }

      html body .pl-private .pl-settings h2 .pl-settings-edit {
        width:auto !important;
        min-width:0 !important;
        height:28px !important;
        margin-left:auto !important;
        padding:2px 3px 2px 8px !important;
        display:inline-flex !important;
        align-items:center !important;
        gap:4px !important;
        border:0 !important;
        background:transparent !important;
        color:#b5c4ef !important;
        font-size:11px !important;
        font-weight:700 !important;
      }

      html body .pl-private .pl-settings h2 .pl-settings-edit b {
        font-size:22px;
        line-height:1;
        font-weight:400;
      }

      html body .pl-private .pl-setting-grid {
        gap:7px !important;
      }

      html body .pl-private .pl-setting-grid .lobby-v5-setting-card {
        height:72px !important;
        border-color:#3e5f98 !important;
        background:linear-gradient(180deg,#0b254f,#0b1e43) !important;
        box-shadow:inset 0 0 12px rgba(70,146,255,.035) !important;
      }

      html body .pl-private .pl-setting-grid .lobby-v5-setting-icon {
        width:29px !important;
        height:29px !important;
        filter:drop-shadow(0 0 5px rgba(187,64,255,.34));
      }

      html body .pl-private .pl-players h2 {
        margin-bottom:7px !important;
        font-size:21px !important;
        line-height:25px !important;
      }

      html body .pl-private .pl-players h2 span {
        color:#b8c5ef !important;
        font-size:16px !important;
        font-weight:800;
      }

      html body .pl-private .pl-grid {
        grid-template-columns:repeat(2,minmax(0,1fr)) !important;
        grid-template-rows:repeat(3,minmax(132px,1fr)) !important;
        gap:8px !important;
        overflow:visible !important;
      }

      html body .pl-private .pl-player,
      html body .pl-private .pl-empty {
        min-width:0;
        min-height:132px !important;
        height:100%;
        border-radius:15px !important;
      }

      html body .pl-private .pl-player {
        position:relative;
        padding:8px 9px !important;
        display:grid !important;
        grid-template-columns:clamp(106px,28vw,124px) minmax(0,1fr) !important;
        align-items:center !important;
        gap:10px !important;
        overflow:visible;
        border:1px solid #405b91 !important;
        background:
          radial-gradient(circle at 18% 38%,rgba(121,55,255,.10),transparent 42%),
          linear-gradient(145deg,#11264d,#0c1d42 78%) !important;
        box-shadow:inset 0 0 14px rgba(99,74,229,.035);
        transition:border-color .18s ease,box-shadow .18s ease,transform .18s ease;
      }

      html body .pl-private .pl-player.is-host,
      html body .pl-private .pl-player.is-self {
        border-color:rgba(177,76,255,.50) !important;
        box-shadow:
          inset 0 0 20px rgba(138,62,255,.08),
          0 0 11px rgba(166,54,255,.16);
      }

      html body .pl-private .pl-player.is-host::after {
        content:"";
        position:absolute;
        right:9px;
        bottom:7px;
        width:40px;
        height:30px;
        opacity:.06;
        pointer-events:none;
        border:4px solid #c06cff;
        border-top:0;
        border-radius:0 0 12px 12px;
        transform:rotate(-9deg);
      }

      html body .pl-private .pl-avatar-shell {
        position:relative;
        width:clamp(106px,28vw,124px);
        height:clamp(106px,28vw,124px);
        display:grid;
        place-items:center;
        overflow:visible;
        align-self:center;
      }

      html body .pl-private .pl-avatar {
        position:relative !important;
        width:100% !important;
        height:100% !important;
        min-width:0 !important;
        min-height:0 !important;
        margin:0 !important;
        flex:none !important;
        border:1.5px solid #a657ff !important;
        border-radius:13px !important;
        background:#181953 !important;
        box-shadow:0 0 9px rgba(163,66,255,.28) !important;
        overflow:hidden !important;
      }

      html body .pl-private .pl-avatar > img:not(.ptb-equipped-frame-overlay) {
        width:100% !important;
        height:100% !important;
        max-width:none !important;
        max-height:none !important;
        object-fit:cover !important;
      }

      html body .pl-private .pl-avatar.ptb-has-equipped-frame {
        overflow:visible !important;
        border:0 !important;
        border-radius:0 !important;
        background:transparent !important;
        box-shadow:none !important;
      }

      html body .pl-private .pl-avatar.ptb-has-equipped-frame > img:not(.ptb-equipped-frame-overlay) {
        width:85% !important;
        height:85% !important;
        max-width:85% !important;
        max-height:85% !important;
        object-fit:cover !important;
        object-position:center center !important;
        border-radius:0 !important;
      }

      html body .pl-private .pl-avatar.ptb-has-equipped-frame > .ptb-equipped-frame-overlay {
        left:50% !important;
        top:50% !important;
        right:auto !important;
        bottom:auto !important;
        width:118% !important;
        height:118% !important;
        max-width:none !important;
        max-height:none !important;
        margin:0 !important;
        padding:0 !important;
        object-fit:contain !important;
        object-position:center center !important;
        transform:translate3d(-50%,-50%,0) !important;
        transform-origin:center center !important;
      }

      html body .pl-private .pl-player-copy {
        position:relative;
        z-index:2;
        min-width:0;
        display:grid;
        align-content:center;
        justify-items:start;
        gap:3px;
      }

      html body .pl-private .pl-player-head {
        width:100%;
        display:flex;
        align-items:center;
        justify-content:space-between;
        gap:8px;
      }

      html body .pl-private .pl-player-copy > strong,
      html body .pl-private .pl-player-head > strong {
        display:block;
        min-width:0;
        flex:1 1 auto;
        overflow:hidden;
        text-overflow:ellipsis;
        white-space:nowrap;
        color:#fff;
        font-size:clamp(14px,3.7vw,17px) !important;
        line-height:1.05 !important;
        font-weight:900;
      }

      html body .pl-private .pl-tags {
        width:100%;
        margin:0 !important;
        display:flex !important;
        flex-wrap:nowrap !important;
        gap:3px !important;
        overflow:hidden;
      }

      html body .pl-private .pl-tags span {
        min-width:0;
        padding:2px 5px !important;
        border:1px solid #7356ce !important;
        border-radius:999px !important;
        background:rgba(48,35,105,.72);
        color:#ded7ff !important;
        font-size:8.5px !important;
        line-height:1.15;
        font-weight:800;
        white-space:nowrap;
      }

      html body .pl-private .pl-tags .is-host {
        border-color:#c24eff !important;
        color:#f0c9ff !important;
      }

      html body .pl-private .pl-player-title {
        max-width:100%;
        min-height:20px;
        padding:2px 7px;
        display:inline-flex;
        align-items:center;
        gap:4px;
        border:1px solid #8e61ff;
        border-radius:999px;
        background:linear-gradient(90deg,rgba(105,42,202,.76),rgba(37,54,151,.74));
        color:#fff;
        box-shadow:0 0 8px rgba(172,65,255,.22);
        font-size:9px;
        line-height:1;
        overflow:hidden;
      }

      html body .pl-private .pl-player-title > span {
        flex:none;
        color:#fff;
        font-size:11px;
        text-shadow:0 0 6px rgba(214,142,255,.55);
      }

      html body .pl-private .pl-player-title strong {
        overflow:hidden;
        text-overflow:ellipsis;
        white-space:nowrap;
        font-size:9px;
        font-weight:900;
      }

      html body .pl-private .pl-player-title-row {
        max-width:100%;
        display:inline-flex;
        align-items:center;
        gap:5px;
      }

      html body .pl-private .pl-host-crown-inline {
        width:18px !important;
        height:18px !important;
        flex:none;
        display:block;
        object-fit:contain;
        filter:drop-shadow(0 0 5px rgba(255,196,64,.30));
      }

      html body .pl-private .pl-status {
        margin-top:0;
        display:inline-flex;
        align-items:center;
        justify-content:flex-end;
        gap:4px;
        color:#aab7d9 !important;
        font-size:9px !important;
        line-height:1.1;
        white-space:nowrap;
        flex:none;
      }

      html body .pl-private .pl-card-status {
        position:absolute;
        z-index:5;
        right:8px;
        bottom:7px;
        padding:3px 5px;
        border-radius:999px;
        background:rgba(7,18,50,.55);
        backdrop-filter:blur(4px);
      }

      html body .pl-private .pl-status i {
        width:6px;
        height:6px;
        flex:none;
        border-radius:50%;
        background:#8c83ae;
        box-shadow:0 0 5px rgba(145,130,188,.35);
      }

      html body .pl-private .pl-status.is-ready {
        color:#67e3ba !important;
      }

      html body .pl-private .pl-status.is-ready i {
        background:#55e7b6;
        box-shadow:0 0 7px rgba(85,231,182,.55);
      }

      html body .pl-private .pl-status.is-offline i {
        background:#69738f;
        box-shadow:none;
      }

      html body .pl-private .pl-kick {
        z-index:12;
        right:1px !important;
        top:0 !important;
        width:22px;
        height:22px;
        padding:0 !important;
        display:grid;
        place-items:center;
        border:0 !important;
        border-radius:50%;
        background:rgba(9,17,53,.65) !important;
        color:#aeb7d5 !important;
        font-size:15px !important;
        line-height:1;
      }

      html body .pl-private .pl-empty {
        padding:7px !important;
        display:flex !important;
        flex-direction:column !important;
        align-items:center !important;
        justify-content:center !important;
        gap:6px !important;
        border:1px dashed #5a78b0 !important;
        background:linear-gradient(145deg,rgba(10,27,66,.54),rgba(10,20,55,.42));
        color:#a7b8e4 !important;
      }

      html body .pl-private .pl-empty b {
        width:36px !important;
        height:36px !important;
        display:grid !important;
        place-items:center !important;
        border:1px solid #6988c7 !important;
        border-radius:50% !important;
        background:rgba(19,39,84,.55);
        color:#adc1f5;
        font-size:25px !important;
        line-height:1 !important;
        font-weight:300 !important;
      }

      html body .pl-private .pl-empty span {
        font-size:10.5px !important;
        font-weight:600;
      }

      /* ---------- Profil joueur V2 ---------- */
      html body .pl-private .pl-profile-v2-backdrop {
        position:fixed !important;
        inset:0 !important;
        z-index:100020 !important;
        padding:18px !important;
        display:grid !important;
        place-items:center !important;
        background:rgba(3,8,31,.76) !important;
        backdrop-filter:blur(10px);
      }

      html body .pl-private .pl-profile-v2-modal {
        position:relative;
        width:min(100%,360px) !important;
        max-width:360px !important;
        padding:18px !important;
        display:grid !important;
        gap:14px !important;
        border:1px solid rgba(165,83,255,.72) !important;
        border-radius:22px !important;
        background:
          radial-gradient(circle at 18% 6%,rgba(140,58,255,.22),transparent 38%),
          linear-gradient(155deg,#111b50,#09153c 75%) !important;
        box-shadow:0 22px 65px rgba(0,0,0,.48),0 0 28px rgba(142,56,255,.18) !important;
        color:#fff !important;
        overflow:visible !important;
      }

      html body .pl-private .pl-profile-v2-close {
        position:absolute !important;
        z-index:20;
        right:10px !important;
        top:9px !important;
        width:32px !important;
        height:32px !important;
        padding:0 !important;
        display:grid !important;
        place-items:center !important;
        border:1px solid rgba(130,104,212,.46) !important;
        border-radius:50% !important;
        background:rgba(12,23,65,.84) !important;
        color:#d8d3ee !important;
        font-size:23px !important;
        line-height:1 !important;
      }

      html body .pl-private .pl-profile-v2-card {
        position:relative;
        min-height:142px;
        padding:12px 12px 12px 10px;
        display:grid;
        grid-template-columns:126px minmax(0,1fr);
        align-items:center;
        gap:12px;
        border:1px solid rgba(83,111,166,.66);
        border-radius:18px;
        background:
          radial-gradient(circle at 19% 44%,rgba(131,58,255,.13),transparent 42%),
          linear-gradient(145deg,#11264d,#0b1c42 78%);
        box-shadow:inset 0 0 16px rgba(110,83,245,.055);
        overflow:visible;
      }

      html body .pl-private .pl-profile-v2-card.is-host,
      html body .pl-private .pl-profile-v2-card.is-self {
        border-color:rgba(177,76,255,.50);
        box-shadow:inset 0 0 22px rgba(138,62,255,.08),0 0 13px rgba(166,54,255,.16);
      }

      html body .pl-private .pl-profile-v2-avatar-shell {
        position:relative;
        width:126px;
        height:126px;
        display:grid;
        place-items:center;
        overflow:visible;
      }

      html body .pl-private .pl-profile-v2-avatar {
        position:relative !important;
        width:100% !important;
        height:100% !important;
        display:grid !important;
        place-items:center !important;
        overflow:hidden !important;
        border:1.5px solid #a657ff !important;
        border-radius:15px !important;
        background:#181953 !important;
        box-shadow:0 0 10px rgba(163,66,255,.27) !important;
      }

      html body .pl-private .pl-profile-v2-avatar > img:not(.ptb-equipped-frame-overlay) {
        width:100% !important;
        height:100% !important;
        max-width:none !important;
        max-height:none !important;
        object-fit:cover !important;
      }

      html body .pl-private .pl-profile-v2-avatar.ptb-has-equipped-frame {
        overflow:visible !important;
        border:0 !important;
        border-radius:0 !important;
        background:transparent !important;
        box-shadow:none !important;
      }

      html body .pl-private .pl-profile-v2-avatar.ptb-has-equipped-frame > img:not(.ptb-equipped-frame-overlay) {
        width:85% !important;
        height:85% !important;
        max-width:85% !important;
        max-height:85% !important;
        border-radius:0 !important;
      }

      html body .pl-private .pl-profile-v2-avatar.ptb-has-equipped-frame > .ptb-equipped-frame-overlay {
        left:50% !important;
        top:50% !important;
        width:118% !important;
        height:118% !important;
        max-width:none !important;
        max-height:none !important;
        transform:translate3d(-50%,-50%,0) !important;
      }

      html body .pl-private .pl-profile-v2-copy {
        min-width:0;
        min-height:104px;
        display:flex;
        flex-direction:column;
        align-items:center;
        justify-content:center;
        gap:8px;
        text-align:center;
      }

      html body .pl-private .pl-profile-v2-name-row {
        width:100%;
        min-width:0;
        display:flex;
        align-items:baseline;
        justify-content:center;
        gap:6px;
      }

      html body .pl-private .pl-profile-v2-name-row > strong {
        min-width:0;
        overflow:hidden;
        text-overflow:ellipsis;
        white-space:nowrap;
        font-size:22px !important;
        line-height:1.05;
        font-weight:900;
      }

      html body .pl-private .pl-profile-v2-player-code {
        flex:none;
        color:#b25cff;
        font-size:11px;
        line-height:1;
        font-weight:900;
        white-space:nowrap;
        text-shadow:0 0 7px rgba(178,92,255,.26);
      }

      html body .pl-private .pl-profile-v2-title-row {
        max-width:100%;
        display:inline-flex;
        align-items:center;
        justify-content:center;
        gap:6px;
      }

      html body .pl-private .pl-profile-v2-copy .pl-player-title {
        min-height:25px;
        padding:4px 10px;
        font-size:11px;
      }

      html body .pl-private .pl-profile-v2-copy .pl-player-title strong {
        font-size:11px;
      }

      html body .pl-private .pl-profile-v2-title-row .pl-host-crown-inline {
        width:20px !important;
        height:20px !important;
      }

      html body .pl-private .pl-profile-v2-status {
        display:inline-flex;
        align-items:center;
        gap:5px;
        color:#aab7d9;
        font-size:11px;
        font-weight:700;
        white-space:nowrap;
      }

      html body .pl-private .pl-profile-v2-status i {
        width:7px;
        height:7px;
        border-radius:50%;
        background:#8c83ae;
        box-shadow:0 0 5px rgba(145,130,188,.35);
      }

      html body .pl-private .pl-profile-v2-status.is-ready {
        color:#67e3ba;
      }

      html body .pl-private .pl-profile-v2-status.is-ready i {
        background:#55e7b6;
        box-shadow:0 0 7px rgba(85,231,182,.55);
      }

      html body .pl-private .pl-profile-v2-status.is-offline i {
        background:#69738f;
        box-shadow:none;
      }

      html body .pl-private .pl-profile-v2-inventory {
        width:100%;
        min-height:58px;
        padding:8px 12px;
        display:grid;
        grid-template-columns:38px minmax(0,1fr);
        grid-template-rows:auto auto;
        align-items:center;
        column-gap:10px;
        border:1px solid #8e61ff;
        border-radius:14px;
        background:linear-gradient(135deg,rgba(91,48,171,.90),rgba(48,35,122,.94));
        box-shadow:inset 0 0 13px rgba(189,127,255,.10),0 0 11px rgba(137,64,246,.15);
        text-align:left;
      }

      html body .pl-private .pl-profile-v2-inventory img {
        grid-row:1 / 3;
        width:36px !important;
        height:36px !important;
      }

      html body .pl-private .pl-profile-v2-inventory span {
        align-self:end;
        font-size:14px;
        font-weight:900;
      }

      html body .pl-private .pl-profile-v2-inventory small {
        align-self:start;
        color:#c3b6ed;
        font-size:9px;
        font-weight:700;
      }

      html body .pl-private .pl-profile-v2-actions {
        display:grid !important;
        grid-template-columns:1fr 1fr;
        gap:8px !important;
      }

      html body .pl-private .pl-profile-v2-actions button {
        min-height:46px !important;
        border-radius:13px !important;
      }

      html body .pl-private .pl-profile-v2-note {
        padding:10px 12px;
        border:1px solid rgba(63,83,137,.55);
        border-radius:12px;
        background:rgba(10,27,66,.58);
        color:#a9b4d3;
        text-align:center;
        font-size:10px;
        line-height:1.35;
      }

      html body .pl-private .pl-actions {
        gap:7px !important;
      }

      html body .pl-private .pl-social {
        gap:7px !important;
      }

      html body .pl-private .pl-invite,
      html body .pl-private .pl-share {
        min-height:43px !important;
        border-radius:13px !important;
      }

      html body .pl-private .pl-invite {
        border-color:#859bff !important;
        background:linear-gradient(145deg,#152853,#102044) !important;
        font-size:13px !important;
        font-weight:900 !important;
      }

      html body .pl-private .pl-invite img {
        width:26px !important;
        height:26px !important;
      }

      html body .pl-private .pl-share {
        min-width:94px;
        padding:6px 10px !important;
        display:inline-flex;
        align-items:center;
        justify-content:center;
        gap:6px;
        border-color:#8255cf !important;
        background:linear-gradient(145deg,#241552,#171a49) !important;
        color:#f1ecff;
        font-size:11px !important;
      }

      html body .pl-private .pl-share-icon {
        width:18px;
        height:18px;
        flex:none;
        fill:none;
        stroke:currentColor;
        stroke-width:1.8;
        stroke-linecap:round;
        stroke-linejoin:round;
      }

      html body .pl-private .pl-launch {
        gap:8px !important;
      }

      html body .pl-private .pl-launch button {
        min-height:45px !important;
        border-radius:13px !important;
      }

      html body .pl-private .pl-launch #plReady {
        border-color:#b36cff !important;
        background:linear-gradient(145deg,#5c388f,#432b79) !important;
        font-size:15px !important;
      }

      html body .pl-private .pl-launch #plReady.selected {
        border-color:#59ddb4 !important;
        background:linear-gradient(145deg,#15594c,#18493f) !important;
      }

      html body .pl-private .pl-launch #startBtn {
        background:linear-gradient(135deg,#783ee7,#5226bc) !important;
        box-shadow:inset 0 0 13px rgba(211,159,255,.10);
      }

      html body .pl-private .pl-launch #startBtn:disabled {
        filter:saturate(.45);
        opacity:.42;
      }

      html body .pl-private .pl-test {
        margin-top:-1px;
        font-size:9px !important;
      }

      @media (max-width:370px) {
        html body .pl-private .pl-grid {
          gap:6px !important;
        }

        html body .pl-private .pl-player {
          grid-template-columns:92px minmax(0,1fr) !important;
          padding:6px !important;
          gap:6px !important;
        }

        html body .pl-private .pl-avatar-shell {
          width:92px;
          height:92px;
        }

        html body .pl-private .pl-player-copy > strong {
          font-size:13px !important;
        }

        html body .pl-private .pl-player-title,
        html body .pl-private .pl-player-title strong {
          font-size:8px !important;
        }

        html body .pl-private .pl-tags span {
          padding-inline:4px !important;
          font-size:7.7px !important;
        }
      }

      @media (max-height:690px) {
        html body .pl-private .pl-setting-grid .lobby-v5-setting-card {
          height:60px !important;
        }

        html body .pl-private .pl-setting-grid .lobby-v5-setting-icon {
          width:22px !important;
          height:22px !important;
        }

        html body .pl-private .pl-grid {
          grid-template-rows:repeat(3,minmax(102px,1fr)) !important;
          gap:6px !important;
          overflow-y:auto !important;
          overscroll-behavior:contain;
        }

        html body .pl-private .pl-player,
        html body .pl-private .pl-empty {
          min-height:102px !important;
        }

        html body .pl-private .pl-player {
          grid-template-columns:86px minmax(0,1fr) !important;
          padding:5px 6px !important;
          gap:6px !important;
        }

        html body .pl-private .pl-avatar-shell {
          width:86px;
          height:86px;
        }

        html body .pl-private .pl-player-copy {
          gap:2px;
        }

        html body .pl-private .pl-player-copy > strong {
          font-size:12px !important;
        }

        html body .pl-private .pl-player-title {
          min-height:16px;
          padding:1px 5px;
        }

        html body .pl-private .pl-player-title strong,
        html body .pl-private .pl-status {
          font-size:7.5px !important;
        }

        html body .pl-private .pl-empty b {
          width:30px !important;
          height:30px !important;
          font-size:21px !important;
        }

        html body .pl-private .pl-invite,
        html body .pl-private .pl-share,
        html body .pl-private .pl-launch button {
          min-height:39px !important;
        }
      }
    `;

    document.head.appendChild(style);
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
      privacy: { label: "Privé", toggleable: isHost, busy: lobbyModeSwitching },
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

  function privateMarkup(state, user) {
    if (state.mode === "private" && window.PtitBacPrivateLobby) {
      return window.PtitBacPrivateLobby.markup(classicPrivateConfig(state, user));
    }

    ensurePrivateLobbyV2Styles();

    const quickMode = state.mode === "quick";
    const publicMode = state.mode === "public";
    const difficulty = difficultyInfo(state.categoryDifficulty);

    const allReady =
      !quickMode &&
      state.players.length >= 2 &&
      state.players.every(
        player => player.isBot || (player.connected && player.lobbyReady)
      );

    const cards = state.players.map(player => {
      const self = String(player.id) === String(session.playerId);
      const hostVisual = !quickMode && player.isHost;
      const ready =
        !quickMode &&
        (player.isBot || (player.connected && player.lobbyReady));
      const offline = !player.isBot && !player.connected;
      const canKick =
        !quickMode &&
        user?.isHost &&
        !player.isHost;

      return `
        <article
          class="pl-player pl-player-v2 ${hostVisual ? "is-host" : ""} ${self ? "is-self" : ""} ${ready ? "is-ready" : ""}"
          data-lobby-player-profile="${escapeHtml(player.id)}"
          role="button"
          tabindex="0"
          aria-label="Profil de ${escapeHtml(player.name || "Joueur")}"
        >
          <div class="pl-avatar-shell">
            <div class="pl-avatar">${avatarMarkup(player)}</div>
          </div>

          <div class="pl-player-copy">
            <div class="pl-player-head">
              <strong>${escapeHtml(player.name || "Joueur")}</strong>
            </div>

            <div class="pl-player-title-row">
              ${privateLobbyTagMarkup(player)}
              ${hostVisual
                ? `<img class="pl-host-crown-inline" src="/admin-crown.png" alt="Hôte">`
                : ""}
            </div>

            ${player.isBot
              ? `<div class="pl-tags"><span>Bot</span></div>`
              : ""}
          </div>

          <small class="pl-status pl-card-status ${ready ? "is-ready" : ""} ${offline ? "is-offline" : ""}">
            <i aria-hidden="true"></i>
            ${ready ? "Prêt" : offline ? "Hors ligne" : "Pas prêt"}
          </small>

          ${canKick
            ? `<button class="pl-kick" data-kick-id="${escapeHtml(player.id)}" type="button" aria-label="Retirer ce joueur">×</button>`
            : ""}
        </article>`;
    }).join("");

    const emptySlots = Array.from(
      { length:Math.max(0, LOBBY_MAX_PLAYERS - state.players.length) },
      () => `
        <div class="pl-empty" aria-label="Place libre">
          <b aria-hidden="true">＋</b>
          <span>Place libre</span>
        </div>`
    ).join("");

    const rootClasses = [
      "screen",
      "lobby-v5",
      "pl-private",
      publicMode ? "pl-public-mode" : "",
      quickMode ? "pl-private-v3" : "",
      quickMode ? "pl-quick-v3" : ""
    ].filter(Boolean).join(" ");

    // Le mode Quick garde sa logique serveur via state.mode === "quick"
    // et sa classe .pl-quick-v3, mais utilise exactement la même peau
    // DOM que le salon Privé. Cela évite de maintenir un second jeu de
    // styles et garde inactifs les anciens scripts [data-mode="quick"].
    const domMode = quickMode
      ? "private"
      : publicMode
        ? "public"
        : "private";

    return `
      <main
        class="${rootClasses}"
        data-mode="${domMode}"
        data-lobby-kind="${quickMode ? "quick" : publicMode ? "public" : "private"}"
        ${quickMode ? `data-quick-v3-upgraded="1"` : ""}
      >
        <header class="pl-header">
          <button id="lobbyV5Leave" type="button" aria-label="Quitter le salon">
            <img src="/back-arrow.png" alt="">
          </button>

          ${quickMode
            ? `<div class="pl-title-mode">
                <h1>Partie Classique Rapide</h1>
              </div>`
            : roomModeToggleMarkup(state, user)}

          <button id="copyCode" class="pl-header-code" type="button" aria-label="Copier le code du salon">
            <small>Code salon</small>
            <strong>${escapeHtml(state.code)}</strong>
            <img src="/lobby-copy.png" alt="">
          </button>
        </header>

        <section class="pl-settings">
          <h2>
            <img src="/settings.png" alt="">
            <span>Paramètres de la partie</span>
            ${!quickMode && user?.isHost
              ? `<button id="lobbySettingsShortcut" class="pl-settings-edit" type="button" aria-label="Modifier les paramètres"><span>Modifier</span><b aria-hidden="true">›</b></button>`
              : ""}
          </h2>

          <div class="pl-setting-grid">
            ${settingCard({label:"Manches",value:state.rounds,icon:"/lightning.png"})}
            ${settingCard({label:"Catégories",value:state.categoryCount || 6,icon:"/lobby-categories.png"})}
            ${settingCard({label:"Temps",value:state.duration+"s",icon:"/lobby-clock.png"})}
            ${settingCard({label:"Difficulté",value:difficulty.label,icon:difficulty.icon,difficulty:true})}
          </div>
        </section>

        <section class="pl-players">
          <h2>Joueurs <span>${state.players.length}/${LOBBY_MAX_PLAYERS}</span></h2>
          <div class="pl-grid">${cards}${emptySlots}</div>
        </section>

        <div class="pl-actions">
          <div class="pl-social">
            <button id="inviteFriendsBtn" class="pl-invite" type="button">
              <img src="/friends.png" alt="">
              <span>Inviter des amis</span>
            </button>

            <button id="plShare" class="pl-share" type="button" aria-label="Partager le code du salon">
              ${privateLobbyShareIcon()}
              <span>Partager</span>
            </button>
          </div>

          <div class="pl-launch">
            <button
              id="plReady"
              class="${!quickMode && user?.lobbyReady ? "selected" : ""}"
              type="button"
              aria-pressed="${!quickMode && !!user?.lobbyReady}"
            >${!quickMode && user?.lobbyReady ? "Annuler" : "✓ Prêt"}</button>

            ${quickMode
              ? ""
              : user?.isHost
                ? `<button id="startBtn" type="button" ${allReady ? "" : "disabled"}>▶ Lancer la partie</button>`
                : `<span class="pl-wait">L’hôte lancera la partie.</span>`}
          </div>

          ${!quickMode && user?.isHost && state.mode === "private"
            ? `<button class="pl-test" data-add-bot="0" type="button" ${state.players.length >= LOBBY_MAX_PLAYERS ? "disabled" : ""}>Ajouter un bot de test</button>`
            : ""}
        </div>

        ${playerProfileModal(state)}
        ${lobbySettingsOverlay(state,user)}
        ${lobbyInviteOverlay(state)}
      </main>`;
  }

  /* ---------- Recherche publique Classique (voir public-search-v1.js) ---------- */

  // Dernier état du groupe de matchmaking (quick:ready-state) : début de la
  // recherche et fin du compte à rebours, en heure serveur.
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

    if (state.mode === "quick" && window.PtitBacPublicSearch) {
      return renderClassicPublicSearch(state, user);
    }

    const categoryCount = Number(
      state.categoryCount || state.categories?.length || 6
    );

    setScreen(privateMarkup(state, user));

    const privateV4 = state.mode === "private" && !!window.PtitBacPrivateLobby;

    document.getElementById("plShare")?.addEventListener("click", async () => {
      try {
        if (navigator.share) await navigator.share({title:"P’tit Bac", text:"Rejoins mon salon P’tit Bac avec le code "+state.code});
        else document.getElementById("copyCode")?.click();
      } catch (err) { if (err.name !== "AbortError") toast("Partage indisponible. Copie le code du salon."); }
    });
    if (state.mode !== "quick") {
      document.getElementById("plReady")?.addEventListener("click", event => {
        const button = event.currentTarget;
        button.disabled = true;
        socket.timeout(8000).emit("lobby:setReady", {code:state.code,playerId:session.playerId,ready:!user?.lobbyReady}, (err,res) => {
          button.disabled = false;
          if (err || !res?.ok) toast(res?.error || "Connexion interrompue. Réessaie.");
        });
      });
    }
    document.getElementById("plModeToggle")?.addEventListener("click", () => {
      changeRoomMode(state, user);
    });
    const leave = () => {
      lobbySettingsOpen = false;
      lobbyInviteOpen = false;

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

    document.getElementById("lobbySettingsShortcut")?.addEventListener("click", () => {
      if (state.mode === "quick") return;
      if (!user?.isHost) {
        return toast("Seul l’hôte peut modifier les paramètres.");
      }
      lobbySettingsOpen = true;
      renderLobbyV5();
    });

    const closeInlineSettings = () => {
      lobbySettingsOpen = false;
      renderLobbyV5();
    };

    document.getElementById("lobbySettingsClose")?.addEventListener("click", closeInlineSettings);
    document.getElementById("lobbySettingsApply")?.addEventListener("click", closeInlineSettings);

    document.getElementById("lobbySettingsOverlay")?.addEventListener("click", event => {
      if (event.target.id === "lobbySettingsOverlay") closeInlineSettings();
    });

    const updateInlineSetting = (setting, dir) => {
      if (state.mode === "quick" || !user?.isHost) return;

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

      document.querySelectorAll("[data-lobby-inline-step], [data-plv4-step]").forEach(button => {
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
          document.querySelectorAll("[data-lobby-inline-step], [data-plv4-step]").forEach(button => {
            button.disabled = false;
          });
          return toast(res?.error || "Impossible de modifier ce paramètre.");
        }

        if (res.state) session.state = res.state;
        // La room:state va rerendre le salon ; garder l'overlay ouvert.
      });
    };

    document.querySelectorAll("[data-lobby-inline-step]").forEach(button => {
      button.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();
        updateInlineSetting(
          button.dataset.lobbyInlineStep,
          Number(button.dataset.dir) || 1
        );
      });
    });

    if (privateV4) {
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
    }

    if (!privateV4) document.getElementById("inviteFriendsBtn")?.addEventListener("click", () => {
      lobbyInviteOpen = true;
      lobbyInviteFriends = [];
      renderLobbyV5();
      loadLobbyInviteFriends();
    });

    const closeLobbyInvite = () => {
      lobbyInviteOpen = false;
      lobbyInviteLoading = false;
      renderLobbyV5();
    };

    document.getElementById("lobbyInviteClose")?.addEventListener("click", closeLobbyInvite);

    document.getElementById("lobbyInviteOverlay")?.addEventListener("click", event => {
      if (event.target.id === "lobbyInviteOverlay") closeLobbyInvite();
    });

    document.querySelectorAll("[data-lobby-invite-friend]").forEach(button => {
      button.addEventListener("click", () => {
        const friendId = button.dataset.lobbyInviteFriend || "";
        if (!friendId) return;

        button.disabled = true;

        lobbyInviteSocket.emit(
          "friends:invite",
          lobbyInviteIdentity({
            friendId,
            roomCode: state.code
          }),
          res => {
            button.disabled = false;

            if (!res?.ok) {
              return toast(res?.error || "Invitation impossible.");
            }

            button.classList.add("sent");
            button.innerHTML = `<span>${res.delivered ? "Envoyé ✓" : "Hors ligne"}</span>`;
            toast(res.delivered ? "Invitation envoyée !" : "Ami hors ligne pour le moment.");
          }
        );
      });
    });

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

    if (user?.isHost && state.mode !== "quick") {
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
   * CLEAN-01A — Partie Rapide
   *
   * Le rendu du salon Quick n'appartient plus à ce fichier.
   * Il est désormais pris en charge par le lobby V3 commun
   * (lobby-screen-v4.js + ui-runtime-v1.js + private-lobby.css).
   *
   * Ce fichier ne conserve que les fonctions encore spécifiques
   * au déroulement Quick après le lobby :
   * - relance de la lettre ;
   * - relance des catégories ;
   * - confirmation des catégories.
   */

  const QUICK_REROLL_FALLBACK_COST = 20;
  const QUICK_DIFFICULTY_ICON = "/difficulty.png";
  let scheduled = false;

  function liveSession() {
    try {
      if (typeof session !== "undefined" && session) return session;
    } catch {}
    return null;
  }

  function stateNow() {
    return liveSession()?.state || null;
  }

  function playerIdNow() {
    return String(liveSession()?.playerId || "");
  }

  function coinBalance() {
    try {
      return typeof getCoins === "function"
        ? Number(getCoins())
        : Infinity;
    } catch {
      return Infinity;
    }
  }

  function showToast(message) {
    try {
      if (typeof toast === "function") return toast(message);
    } catch {}
  }

  function costFromState(kind) {
    const state = stateNow();
    const value =
      kind === "letter"
        ? Number(state?.letterRerollCost)
        : Number(state?.categoryRerollCost);

    return Number.isFinite(value) && value > 0
      ? value
      : QUICK_REROLL_FALLBACK_COST;
  }

  function setCoinCostMarkup(button, cost) {
    if (!button) return;

    const coin = button.querySelector("b");

    if (coin) {
      coin.innerHTML = `<img src="/coin.png" alt="">${cost}`;
      return;
    }

    button.insertAdjacentHTML(
      "beforeend",
      `<b><img src="/coin.png" alt="">${cost}</b>`
    );
  }

  function bindQuickLetterReroll(button) {
    if (
      !button ||
      button.dataset.ptbQuickRerollBound === "1"
    ) {
      return;
    }

    button.dataset.ptbQuickRerollBound = "1";

    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();

      const state = stateNow();
      const playerId = playerIdNow();
      const cost = costFromState("letter");

      if (
        !state ||
        state.mode !== "quick" ||
        String(state.letterChooserPlayerId || "") !== playerId ||
        !state.pendingLetter
      ) {
        return;
      }

      if (coinBalance() < cost) {
        return showToast(
          `Il te faut ${cost} pièces pour relancer.`
        );
      }

      if (!socket?.connected) {
        return showToast(
          "Connexion interrompue. Attends la reconnexion."
        );
      }

      const requestedVersion =
        Number(state.letterSpinVersion || 0);

      const requestedLetter =
        String(state.pendingLetter || "").slice(0, 1);

      button.disabled = true;

      const confirm =
        document.getElementById("pbw1Confirm");

      if (confirm) confirm.disabled = true;

      socket.emit(
        "game:rerollLetter",
        {
          code: state.code,
          playerId
        }
      );

      setTimeout(() => {
        const current = stateNow();

        const stillSameLetter =
          current?.phase === "letter_selection" &&
          current?.mode === "quick" &&
          String(current?.letterChooserPlayerId || "") ===
            playerId &&
          Number(current?.letterSpinVersion || 0) ===
            requestedVersion &&
          String(current?.pendingLetter || "").slice(0, 1) ===
            requestedLetter;

        if (
          socket?.connected &&
          button.isConnected &&
          stillSameLetter
        ) {
          button.disabled = coinBalance() < cost;

          if (confirm?.isConnected) {
            confirm.disabled = false;
          }

          showToast(
            "La relance de la lettre n’a pas été confirmée. Réessaie."
          );
        }
      }, 8000);
    });
  }

  function ensureQuickLetterReroll() {
    const state = stateNow();
    const playerId = playerIdNow();

    if (
      !state ||
      state.mode !== "quick" ||
      String(state.letterChooserPlayerId || "") !== playerId ||
      !state.pendingLetter ||
      !document.querySelector(".pbw1-screen")
    ) {
      return;
    }

    const actions =
      document.querySelector(".pbw1-screen .pbw1-actions");

    if (!actions) return;

    const cost = costFromState("letter");
    let button =
      document.getElementById("pbw1Reroll");

    if (!button) {
      button = document.createElement("button");
      button.className =
        "pbw1-reroll ptb-quick-reroll-restored";
      button.id = "pbw1Reroll";
      button.type = "button";
      button.innerHTML = `
        <span>↻ Relancer</span>
        <b><img src="/coin.png" alt="">${cost}</b>
      `;

      const confirm =
        document.getElementById("pbw1Confirm");

      actions.insertBefore(
        button,
        confirm || actions.firstChild
      );
    }

    setCoinCostMarkup(button, cost);
    button.disabled = coinBalance() < cost;
    bindQuickLetterReroll(button);
  }

  function bindQuickCategoryControls(
    reroll,
    confirm
  ) {
    if (
      reroll &&
      reroll.dataset.ptbQuickCreated === "1" &&
      reroll.dataset.ptbQuickRerollBound !== "1"
    ) {
      reroll.dataset.ptbQuickRerollBound = "1";

      reroll.addEventListener("click", event => {
        event.preventDefault();
        event.stopPropagation();

        const current = stateNow();
        const cost = costFromState("category");

        if (
          !current ||
          current.mode !== "quick" ||
          String(current.categoryChooserPlayerId || "") !==
            playerIdNow()
        ) {
          return;
        }

        if (coinBalance() < cost) {
          return showToast(
            `Il te faut ${cost} pièces pour relancer le tirage.`
          );
        }

        if (!socket?.connected) {
          return showToast(
            "Connexion interrompue. Attends la reconnexion."
          );
        }

        const originalCategories =
          JSON.stringify(
            Array.isArray(current.categories)
              ? current.categories
              : []
          );

        reroll.disabled = true;
        reroll.classList.add("is-loading");

        if (confirm) confirm.disabled = true;

        socket.emit(
          "game:rerollCategories",
          {
            code: current.code,
            playerId: playerIdNow()
          }
        );

        setTimeout(() => {
          const latest = stateNow();

          const stillSameDraw =
            latest?.phase === "category_selection" &&
            latest?.mode === "quick" &&
            String(latest?.categoryChooserPlayerId || "") ===
              playerIdNow() &&
            JSON.stringify(
              Array.isArray(latest?.categories)
                ? latest.categories
                : []
            ) === originalCategories;

          if (
            socket?.connected &&
            reroll.isConnected &&
            stillSameDraw
          ) {
            reroll.disabled = coinBalance() < cost;
            reroll.classList.remove("is-loading");

            if (confirm?.isConnected) {
              confirm.disabled = false;
            }

            showToast(
              "La relance des catégories n’a pas été confirmée. Réessaie."
            );
          }
        }, 8000);
      });
    }

    if (
      confirm &&
      confirm.dataset.ptbQuickConfirmBound !== "1"
    ) {
      confirm.dataset.ptbQuickConfirmBound = "1";

      confirm.addEventListener(
        "click",
        event => {
          if (
            confirm.dataset.ptbQuickCreated !== "1"
          ) {
            return;
          }

          event.preventDefault();
          event.stopPropagation();

          const current = stateNow();

          if (
            !current ||
            current.mode !== "quick" ||
            String(
              current.categoryChooserPlayerId || ""
            ) !== playerIdNow()
          ) {
            return;
          }

          if (!socket?.connected) {
            return showToast(
              "Connexion interrompue. Attends la reconnexion."
            );
          }

          confirm.disabled = true;

          if (reroll) reroll.disabled = true;

          socket.emit(
            "game:confirmCategories",
            {
              code: current.code,
              playerId: playerIdNow()
            }
          );

          setTimeout(() => {
            const latest = stateNow();

            const stillChoosing =
              latest?.phase === "category_selection" &&
              latest?.mode === "quick" &&
              String(
                latest?.categoryChooserPlayerId || ""
              ) === playerIdNow();

            if (
              socket?.connected &&
              confirm.isConnected &&
              stillChoosing
            ) {
              confirm.disabled = false;

              if (reroll?.isConnected) {
                reroll.disabled =
                  coinBalance() <
                  costFromState("category");

                reroll.classList.remove("is-loading");
              }

              showToast(
                "Le passage à la lettre n’a pas été confirmé. Réessaie."
              );
            }
          }, 8000);
        },
        true
      );
    }
  }

  function ensureQuickCategoryReroll() {
    const state = stateNow();
    const playerId = playerIdNow();
    const root = document.querySelector(".cat-v2");

    if (
      !root ||
      !state ||
      state.mode !== "quick" ||
      String(state.categoryChooserPlayerId || "") !==
        playerId
    ) {
      return;
    }

    const cost = costFromState("category");

    let actions =
      root.querySelector(".cat-v2-actions");

    let reroll =
      document.getElementById("rerollCategoriesBtn");

    let confirm =
      document.getElementById("confirmCategoriesBtn");

    if (!actions) {
      const wait =
        root.querySelector(".cat-v2-wait");

      actions = document.createElement("section");
      actions.className =
        "category-pick-actions cat-v2-actions ptb-quick-actions-restored";

      actions.innerHTML = `
        <button
          class="category-reroll-btn cat-v2-reroll"
          id="rerollCategoriesBtn"
          type="button"
          data-ptb-quick-created="1"
        >
          <span class="cat-v2-reroll-title">
            <b class="cat-v2-reroll-icon">↻</b>
            Relancer le tirage
          </span>
          <span class="cat-v2-coin-pill cat-v2-cost">
            <img src="/coin.png" alt="">
            <strong>${cost}</strong>
          </span>
          <small>
            Obtenez de nouvelles catégories aléatoires.
          </small>
        </button>

        <button
          class="btn btn-primary category-confirm-btn cat-v2-confirm"
          id="confirmCategoriesBtn"
          type="button"
          data-ptb-quick-created="1"
        >
          Continuer vers la lettre <span>→</span>
        </button>
      `;

      if (wait) {
        wait.replaceWith(actions);
      } else {
        root.appendChild(actions);
      }

      reroll =
        document.getElementById(
          "rerollCategoriesBtn"
        );

      confirm =
        document.getElementById(
          "confirmCategoriesBtn"
        );

      if (confirm) {
        confirm.dataset.ptbQuickCreated = "1";
      }
    }

    if (reroll) {
      const costStrong =
        reroll.querySelector(
          ".cat-v2-cost strong"
        );

      if (costStrong) {
        costStrong.textContent = String(cost);
      }

      reroll.disabled = coinBalance() < cost;
    }

    bindQuickCategoryControls(
      reroll,
      confirm
    );
  }

  function syncQuickModeClass() {
    let quick = false;

    try {
      quick = stateNow()?.mode === "quick";
    } catch {}

    document.documentElement.classList.toggle("ptb-quick-game", quick);
  }

  function enhance() {
    scheduled = false;
    syncQuickModeClass();
    ensureQuickLetterReroll();
    ensureQuickCategoryReroll();
  }

  /*
   * Nom conservé volontairement pendant Clean-01A :
   * les tests d'architecture existants vérifient encore ce point
   * d'entrée. Il ne redessine plus le lobby ; il programme uniquement
   * les fonctions Quick encore nécessaires après le salon.
   */
  function scheduleEnhance() {
    if (scheduled) return;

    scheduled = true;
    requestAnimationFrame(enhance);
  }

  function start() {
    document.addEventListener(
      "ptitbac:screen-rendered",
      scheduleEnhance
    );

    document.addEventListener(
      "ptitbac:dom-updated",
      scheduleEnhance
    );

    try {
      socket?.on?.("room:state", scheduleEnhance);

      socket?.on?.(
        "wallet:update",
        scheduleEnhance
      );
    } catch {}

    scheduleEnhance();
  }

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      start,
      { once:true }
    );
  } else {
    start();
  }
})();

/* ==== category-selection-v2.js ==== */
(() => {
  "use strict";

  let categoryExitMenuOpen = false;
  let pendingCategoryReroll = null;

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
      <div class="cat-v2-exit-backdrop" id="categoryExitBackdrop">
        <section class="cat-v2-exit-modal" role="dialog" aria-modal="true" aria-labelledby="categoryExitTitle">
          <h2 id="categoryExitTitle">Voulez-vous quitter la partie ?</h2>

          <div class="cat-v2-exit-actions">
            <button id="categoryExitNo" class="cat-v2-exit-no" type="button">
              Non
            </button>

            ${me()?.isHost && Number(session.state?.roundIndex ?? -1) < 0 && session.state?.mode !== "quick" ? `<button id="categoryExitLobby" class="cat-v2-exit-lobby" type="button">
              Revenir au salon
            </button>` : ""}

            <button id="categoryExitHome" class="cat-v2-exit-home" type="button">
              Revenir à l’accueil
            </button>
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
      <main class="screen catv3 ${reveal ? "is-reveal" : ""}" style="--rows:${rows}" data-count="${categories.length}">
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
      const buttons = document.querySelectorAll(".cat-v2-exit-actions button");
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
      const buttons = document.querySelectorAll(".cat-v2-exit-actions button");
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
        confirmBtn.onclick = () => {
          if (!socket.connected) {
            return toast("Connexion interrompue. Attends la reconnexion.");
          }

          // Petite animation de validation (les cartes s'illuminent).
          document.querySelector("main.catv3")?.classList.add("is-confirming");
          confirmBtn.disabled = true;
          if (rerollBtn) rerollBtn.disabled = true;

          socket.emit(
            "game:confirmCategories",
            {
              code: state.code,
              playerId: session.playerId
            }
          );

          setTimeout(() => {
            const current = session.state;
            const stillChoosingCategories =
              current?.phase === "category_selection" &&
              String(current?.categoryChooserPlayerId || "") ===
                String(session.playerId || "");

            if (
              socket.connected &&
              confirmBtn.isConnected &&
              stillChoosingCategories
            ) {
              confirmBtn.disabled = false;
              document.querySelector("main.catv3")?.classList.remove("is-confirming");
              if (rerollBtn?.isConnected) {
                rerollBtn.disabled = getCoins() < categoryRerollCost;
                rerollBtn.classList.remove("is-loading");
              }
              toast("Le passage à la lettre n’a pas été confirmé. Réessaie.");
            }
          }, 8000);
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

/* ==== salon privé : habillage ==== */
(() => {
  "use strict";

  let privateLobbyVisualScheduled = false;

  function privateLobbyVisualSchedule() {
    if (privateLobbyVisualScheduled) return;
    privateLobbyVisualScheduled = true;

    requestAnimationFrame(() => {
      privateLobbyVisualScheduled = false;
      privateLobbyVisualSync();
    });
  }

  function privateLobbyTagFallbackName(tagId, tag) {
    if (tag?.name) return String(tag.name);

    return String(tagId || "")
      .replace(/^tag[_-]?/i, "")
      .replace(/[_-]+/g, " ")
      .replace(/\b\w/g, char => char.toUpperCase())
      .trim();
  }

  function privateLobbyApplyTag(target, tagId, tag) {
    if (!target) return;

    const asset = String(tag?.asset || "").trim();
    const label = privateLobbyTagFallbackName(tagId, tag);

    /* Aucun PNG : on garde le tag texte actuel. */
    if (!asset) {
      if (target.dataset.privateTagAsset) {
        target.classList.remove("private-tag-image");
        delete target.dataset.privateTagAsset;

        const strong = document.createElement("strong");
        strong.textContent = label;
        target.replaceChildren(strong);
      }
      return;
    }

    if (
      target.dataset.privateTagAsset === asset &&
      target.querySelector(":scope > img")
    ) {
      return;
    }

    const img = document.createElement("img");
    img.src = asset;
    img.alt = label;
    img.draggable = false;

    /* Si l'image ne charge pas, retour automatique au texte. */
    img.addEventListener(
      "error",
      () => {
        if (!target.isConnected) return;

        target.classList.remove("private-tag-image");
        delete target.dataset.privateTagAsset;

        const strong = document.createElement("strong");
        strong.textContent = label;
        target.replaceChildren(strong);
      },
      { once:true }
    );

    target.classList.add("private-tag-image");
    target.dataset.privateTagAsset = asset;
    target.replaceChildren(img);
  }

  function privateLobbyMoveHostCrown(root) {
    root
      .querySelectorAll(".pl-player-v2.is-host")
      .forEach(card => {
        const head = card.querySelector(".pl-player-head");
        const crown = card.querySelector(".pl-host-crown-inline");

        if (!head || !crown) return;

        if (crown.parentElement !== head) {
          head.appendChild(crown);
        }
      });
  }

  function privateLobbySyncTags(root) {
    let catalog = {};
    let players = [];

    try {
      catalog = window.PtitBacInventory?.tags || {};
      players = Array.isArray(session?.state?.players)
        ? session.state.players
        : [];
    } catch {}

    const myId = (() => {
      try {
        return String(session?.playerId || "");
      } catch {
        return "";
      }
    })();

    root
      .querySelectorAll(".pl-player-v2[data-lobby-player-profile]")
      .forEach(card => {
        const playerId =
          String(card.dataset.lobbyPlayerProfile || "");

        const player =
          players.find(
            item => String(item?.id || "") === playerId
          ) || null;

        let tagId = String(player?.tagId || "").trim();

        if (!tagId && playerId === myId) {
          try {
            tagId = String(
              window.PtitBacInventory?.state?.()?.equipped?.tag || ""
            ).trim();
          } catch {}
        }

        if (!tagId) return;

        const target = card.querySelector(
          ".pl-player-title-row .pl-player-title"
        );

        privateLobbyApplyTag(
          target,
          tagId,
          catalog?.[tagId] || null
        );
      });

    /* Même rendu dans la fenêtre profil si elle est ouverte. */
    const modalTarget = root.querySelector(
      ".pl-profile-v2-title-row .pl-player-title"
    );

    if (modalTarget) {
      try {
        const modalName =
          root.querySelector(".pl-profile-v2-name-row > strong")
            ?.textContent
            ?.trim() || "";

        const player = players.find(
          item => String(item?.name || "").trim() === modalName
        );

        let tagId = String(player?.tagId || "").trim();

        if (
          !tagId &&
          String(player?.id || "") === myId
        ) {
          tagId = String(
            window.PtitBacInventory?.state?.()?.equipped?.tag || ""
          ).trim();
        }

        if (tagId) {
          privateLobbyApplyTag(
            modalTarget,
            tagId,
            catalog?.[tagId] || null
          );
        }
      } catch {}
    }
  }

  function privateLobbyVisualSync() {
    const root = document.querySelector(
      'main.lobby-v5.pl-private[data-mode="private"]:not(.pl-public-mode)'
    );

    if (!root) return;

    privateLobbyMoveHostCrown(root);
    privateLobbySyncTags(root);
  }

  function privateLobbyVisualStart() {
    privateLobbyVisualSchedule();

    document.addEventListener(
      "ptitbac:screen-rendered",
      privateLobbyVisualSchedule
    );

    document.addEventListener(
      "ptitbac:dom-updated",
      privateLobbyVisualSchedule
    );

    try {
      socket?.on?.("room:state", privateLobbyVisualSchedule);
    } catch {}

  }

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      privateLobbyVisualStart,
      { once:true }
    );
  } else {
    privateLobbyVisualStart();
  }
})();

/* ==== salon rapide : compte à rebours ==== */
(() => {
  "use strict";

  const QUICK_COUNTDOWN_DURATION_MS = 3200;

  let quickCountdownTimer = null;
  let quickCountdownAudio = null;
  let quickCountdownDeadline = 0;
  let quickCountdownLastValue = "";

  function quickCountdownNow() {
    try {
      return typeof serverNowMs === "function"
        ? serverNowMs()
        : Date.now();
    } catch {
      return Date.now();
    }
  }

  function clearQuickLobbyCountdown() {
    clearInterval(quickCountdownTimer);
    quickCountdownTimer = null;
    quickCountdownDeadline = 0;
    quickCountdownLastValue = "";

    if (quickCountdownAudio) {
      try {
        quickCountdownAudio.pause();
        quickCountdownAudio.currentTime = 0;
      } catch {}
      quickCountdownAudio = null;
    }

    document.getElementById("lobbyStartCountdown")?.remove();
  }

  function ensureQuickLobbyCountdownOverlay() {
    let overlay =
      document.getElementById("lobbyStartCountdown");

    if (overlay) return overlay;

    overlay = document.createElement("div");
    overlay.id = "lobbyStartCountdown";
    overlay.className = "lobby-start-countdown";
    overlay.setAttribute("role", "status");
    overlay.setAttribute("aria-live", "assertive");

    /* Markup strictement identique au compte à rebours du salon privé. */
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

  function startQuickLobbyCountdown(deadline) {
    const safeDeadline = Number(deadline || 0);
    if (!safeDeadline) return;

    if (
      quickCountdownDeadline === safeDeadline &&
      document.getElementById("lobbyStartCountdown")
    ) {
      return;
    }

    clearQuickLobbyCountdown();
    quickCountdownDeadline = safeDeadline;

    const overlay = ensureQuickLobbyCountdownOverlay();
    const number =
      overlay.querySelector("#lobbyCountdownNumber");
    const card =
      overlay.querySelector(".lobby-start-countdown-card");
    const ring =
      overlay.querySelector(".lobby-countdown-ring");

    /* Même son que dans le salon privé. */
    try {
      quickCountdownAudio =
        new Audio("/ptitbac-countdown-neon.mp3");
      quickCountdownAudio.preload = "auto";
      quickCountdownAudio.volume = 0.78;
      quickCountdownAudio.currentTime = 0;

      const playPromise = quickCountdownAudio.play();
      if (playPromise?.catch) {
        playPromise.catch(() => {});
      }
    } catch {}

    const update = () => {
      const remaining =
        quickCountdownDeadline - quickCountdownNow();

      let nextValue = "3";

      if (remaining > 2200) nextValue = "3";
      else if (remaining > 1200) nextValue = "2";
      else if (remaining > 250) nextValue = "1";
      else nextValue = "!";

      if (
        number &&
        nextValue !== quickCountdownLastValue
      ) {
        number.textContent = nextValue;
        quickCountdownLastValue = nextValue;

        ring?.classList.remove("pulse");
        void ring?.offsetWidth;
        ring?.classList.add("pulse");
      }

      if (nextValue === "!") {
        card?.classList.add("is-go");
      }

      if (remaining < -350) {
        clearQuickLobbyCountdown();
      }
    };

    update();
    quickCountdownTimer = setInterval(update, 70);
  }

  function handleQuickReadyCountdown(payload = {}) {
    let state = null;

    try {
      state = session?.state || null;
    } catch {}

    if (
      !state ||
      state.mode !== "quick" ||
      state.phase !== "lobby"
    ) {
      clearQuickLobbyCountdown();
      return;
    }

    // La recherche publique V1 affiche son propre compte à rebours.
    if (window.PtitBacPublicSearch) {
      clearQuickLobbyCountdown();
      return;
    }

    if (
      payload.starting === true &&
      Number(payload.deadline || 0) > 0
    ) {
      startQuickLobbyCountdown(payload.deadline);
      return;
    }

    /* Un joueur annule "Prêt", quitte, ou le lancement est annulé. */
    clearQuickLobbyCountdown();
  }

  function startQuickCountdownRuntime() {
    try {
      socket?.on?.(
        "quick:ready-state",
        handleQuickReadyCountdown
      );

      socket?.on?.("quick:error", () => {
        clearQuickLobbyCountdown();
      });

      socket?.on?.("room:state", state => {
        if (
          state?.mode !== "quick" ||
          state?.phase !== "lobby"
        ) {
          clearQuickLobbyCountdown();
        }
      });
    } catch {}
  }

  if (document.readyState === "loading") {
    document.addEventListener(
      "DOMContentLoaded",
      startQuickCountdownRuntime,
      { once:true }
    );
  } else {
    startQuickCountdownRuntime();
  }
})();
